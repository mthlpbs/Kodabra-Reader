#include "thumb_render.h"

#include <windows.h>
#include <propsys.h>
#include <shlwapi.h>
#include <thumbcache.h>

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <new>
#include <string>
#include <vector>

namespace {

// {8A4F2C1E-7B3D-4E9A-9C61-5D2E8F4A1B30}
const GUID CLSID_KodabraThumb = {
    0x8A4F2C1E,
    0x7B3D,
    0x4E9A,
    {0x9C, 0x61, 0x5D, 0x2E, 0x8F, 0x4A, 0x1B, 0x30},
};

constexpr size_t kMaxDocBytes = 256 * 1024 * 1024;
std::atomic<ULONG> g_dll_refs{0};

std::string WideToUtf8(const wchar_t* wstr) {
  if (!wstr || !*wstr) return {};
  int need = WideCharToMultiByte(CP_UTF8, 0, wstr, -1, nullptr, 0, nullptr, nullptr);
  if (need <= 1) return {};
  std::string out(static_cast<size_t>(need - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wstr, -1, out.data(), need, nullptr, nullptr);
  return out;
}

class KodabraThumbProvider final : public IInitializeWithStream,
                                   public IInitializeWithFile,
                                   public IThumbnailProvider {
 public:
  KodabraThumbProvider() { g_dll_refs.fetch_add(1, std::memory_order_relaxed); }

  ~KodabraThumbProvider() { g_dll_refs.fetch_sub(1, std::memory_order_relaxed); }

  // IUnknown
  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_IThumbnailProvider)) {
      *ppv = static_cast<IThumbnailProvider*>(this);
    } else if (IsEqualIID(riid, IID_IInitializeWithStream)) {
      *ppv = static_cast<IInitializeWithStream*>(this);
    } else if (IsEqualIID(riid, IID_IInitializeWithFile)) {
      *ppv = static_cast<IInitializeWithFile*>(this);
    } else {
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }

  IFACEMETHODIMP_(ULONG) AddRef() override {
    return refs_.fetch_add(1, std::memory_order_relaxed) + 1;
  }

  IFACEMETHODIMP_(ULONG) Release() override {
    ULONG next = refs_.fetch_sub(1, std::memory_order_acq_rel) - 1;
    if (next == 0) delete this;
    return next;
  }

  // IInitializeWithStream
  IFACEMETHODIMP Initialize(IStream* pstream, DWORD) override {
    if (!pstream) return E_INVALIDARG;

    std::string ext_hint;
    STATSTG st{};
    if (SUCCEEDED(pstream->Stat(&st, STATFLAG_DEFAULT))) {
      if (st.pwcsName) {
        std::filesystem::path p(st.pwcsName);
        ext_hint = WideToUtf8(p.extension().c_str());
        CoTaskMemFree(st.pwcsName);
      }
      if (st.cbSize.QuadPart > kMaxDocBytes) return E_FAIL;
    }

    std::vector<uint8_t> data;
    std::vector<uint8_t> chunk(65536);
    for (;;) {
      ULONG read = 0;
      HRESULT hr = pstream->Read(chunk.data(), static_cast<ULONG>(chunk.size()), &read);
      if (FAILED(hr)) return hr;
      if (read == 0) break;
      if (data.size() + read > kMaxDocBytes) return E_FAIL;
      data.insert(data.end(), chunk.begin(), chunk.begin() + read);
    }

    std::lock_guard<std::mutex> lock(mu_);
    bytes_ = std::move(data);
    ext_hint_ = std::move(ext_hint);
    return S_OK;
  }

  // IInitializeWithFile
  IFACEMETHODIMP Initialize(LPCWSTR pszFilePath, DWORD) override {
    if (!pszFilePath || !*pszFilePath) return E_INVALIDARG;
    std::filesystem::path p(pszFilePath);
    std::error_code ec;
    auto sz = std::filesystem::file_size(p, ec);
    if (ec || sz > kMaxDocBytes) return E_FAIL;

    std::ifstream ifs(p, std::ios::binary);
    if (!ifs) return E_FAIL;
    std::vector<uint8_t> data(static_cast<size_t>(sz));
    if (sz > 0 && !ifs.read(reinterpret_cast<char*>(data.data()), static_cast<std::streamsize>(sz))) {
      return E_FAIL;
    }

    std::lock_guard<std::mutex> lock(mu_);
    bytes_ = std::move(data);
    ext_hint_ = WideToUtf8(p.extension().c_str());
    return S_OK;
  }

  // IThumbnailProvider
  IFACEMETHODIMP GetThumbnail(UINT cx, HBITMAP* phbmp, WTS_ALPHATYPE* pdwAlpha) override {
    if (!phbmp || !pdwAlpha) return E_INVALIDARG;
    *phbmp = nullptr;
    *pdwAlpha = WTSAT_UNKNOWN;

    std::vector<uint8_t> bytes;
    std::string ext_hint;
    {
      std::lock_guard<std::mutex> lock(mu_);
      if (bytes_.empty()) return E_FAIL;
      bytes = bytes_;
      ext_hint = ext_hint_;
    }

    if (!kodabra_thumb::RenderThumbnailHBitmap(bytes.data(), bytes.size(), ext_hint, cx, phbmp)) {
      return E_FAIL;
    }
    *pdwAlpha = WTSAT_ARGB;
    return S_OK;
  }

 private:
  std::atomic<ULONG> refs_{1};
  std::mutex mu_;
  std::vector<uint8_t> bytes_;
  std::string ext_hint_;
};

class KodabraClassFactory final : public IClassFactory {
 public:
  KodabraClassFactory() { g_dll_refs.fetch_add(1, std::memory_order_relaxed); }
  ~KodabraClassFactory() { g_dll_refs.fetch_sub(1, std::memory_order_relaxed); }

  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_IClassFactory)) {
      *ppv = static_cast<IClassFactory*>(this);
      AddRef();
      return S_OK;
    }
    return E_NOINTERFACE;
  }

  IFACEMETHODIMP_(ULONG) AddRef() override {
    return refs_.fetch_add(1, std::memory_order_relaxed) + 1;
  }

  IFACEMETHODIMP_(ULONG) Release() override {
    ULONG next = refs_.fetch_sub(1, std::memory_order_acq_rel) - 1;
    if (next == 0) delete this;
    return next;
  }

  IFACEMETHODIMP CreateInstance(IUnknown* pUnkOuter, REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (pUnkOuter) return CLASS_E_NOAGGREGATION;
    auto* prov = new (std::nothrow) KodabraThumbProvider();
    if (!prov) return E_OUTOFMEMORY;
    HRESULT hr = prov->QueryInterface(riid, ppv);
    prov->Release();
    return hr;
  }

  IFACEMETHODIMP LockServer(BOOL fLock) override {
    if (fLock) g_dll_refs.fetch_add(1, std::memory_order_relaxed);
    else g_dll_refs.fetch_sub(1, std::memory_order_relaxed);
    return S_OK;
  }

 private:
  std::atomic<ULONG> refs_{1};
};

}  // namespace

BOOL APIENTRY DllMain(HMODULE hModule, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    DisableThreadLibraryCalls(hModule);
  }
  return TRUE;
}

STDAPI DllGetClassObject(REFCLSID rclsid, REFIID riid, void** ppv) {
  if (!ppv) return E_POINTER;
  *ppv = nullptr;
  if (!IsEqualCLSID(rclsid, CLSID_KodabraThumb)) return CLASS_E_CLASSNOTAVAILABLE;
  auto* factory = new (std::nothrow) KodabraClassFactory();
  if (!factory) return E_OUTOFMEMORY;
  HRESULT hr = factory->QueryInterface(riid, ppv);
  factory->Release();
  return hr;
}

STDAPI DllCanUnloadNow(void) {
  return g_dll_refs.load(std::memory_order_acquire) == 0 ? S_OK : S_FALSE;
}
