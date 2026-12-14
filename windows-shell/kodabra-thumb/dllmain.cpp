#include "thumb_render.h"

#include <windows.h>
#include <propsys.h>
#include <shlwapi.h>
#include <thumbcache.h>

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <mutex>
#include <new>
#include <string>

namespace {

// {8A4F2C1E-7B3D-4E9A-9C61-5D2E8F4A1B30}
const GUID CLSID_KodabraThumb = {
    0x8A4F2C1E,
    0x7B3D,
    0x4E9A,
    {0x9C, 0x61, 0x5D, 0x2E, 0x8F, 0x4A, 0x1B, 0x30},
};

std::atomic<ULONG> g_dll_refs{0};

std::string WideToUtf8(const wchar_t* wstr) {
  if (!wstr || !*wstr) return {};
  int need = WideCharToMultiByte(CP_UTF8, 0, wstr, -1, nullptr, 0, nullptr, nullptr);
  if (need <= 1) return {};
  std::string out(static_cast<size_t>(need - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wstr, -1, out.data(), need, nullptr, nullptr);
  return out;
}

bool QueryStreamSize(IStream* s, uint64_t& out_size) {
  if (!s) return false;
  LARGE_INTEGER zero{};
  ULARGE_INTEGER end_pos{};
  if (SUCCEEDED(s->Seek(zero, STREAM_SEEK_END, &end_pos)) && end_pos.QuadPart > 0) {
    s->Seek(zero, STREAM_SEEK_SET, nullptr);
    out_size = end_pos.QuadPart;
    return true;
  }
  s->Seek(zero, STREAM_SEEK_SET, nullptr);
  STATSTG st{};
  if (SUCCEEDED(s->Stat(&st, STATFLAG_NONAME)) && st.cbSize.QuadPart > 0) {
    out_size = st.cbSize.QuadPart;
    return true;
  }
  return false;
}

class KodabraThumbProvider final : public IInitializeWithStream,
                                   public IInitializeWithFile,
                                   public IThumbnailProvider {
 public:
  KodabraThumbProvider() { g_dll_refs.fetch_add(1, std::memory_order_relaxed); }

  ~KodabraThumbProvider() {
    if (stream_) {
      stream_->Release();
      stream_ = nullptr;
    }
    g_dll_refs.fetch_sub(1, std::memory_order_relaxed);
  }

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
    uint64_t size = 0;
    STATSTG st{};
    if (SUCCEEDED(pstream->Stat(&st, STATFLAG_DEFAULT))) {
      if (st.pwcsName) {
        std::filesystem::path p(st.pwcsName);
        ext_hint = WideToUtf8(p.extension().c_str());
        CoTaskMemFree(st.pwcsName);
      }
      size = st.cbSize.QuadPart;
    }
    if (size == 0 && !QueryStreamSize(pstream, size)) {
      return E_FAIL;
    }

    std::lock_guard<std::mutex> lock(mu_);
    if (stream_) {
      stream_->Release();
      stream_ = nullptr;
    }
    pstream->AddRef();
    stream_ = pstream;
    stream_size_ = size;
    ext_hint_ = std::move(ext_hint);
    return S_OK;
  }

  // IInitializeWithFile
  IFACEMETHODIMP Initialize(LPCWSTR pszFilePath, DWORD) override {
    if (!pszFilePath || !*pszFilePath) return E_INVALIDARG;

    IStream* file_stream = nullptr;
    HRESULT hr = SHCreateStreamOnFileEx(
        pszFilePath, STGM_READ | STGM_SHARE_DENY_WRITE, 0, FALSE, nullptr, &file_stream);
    if (FAILED(hr) || !file_stream) return FAILED(hr) ? hr : E_FAIL;

    uint64_t size = 0;
    if (!QueryStreamSize(file_stream, size) || size == 0) {
      file_stream->Release();
      return E_FAIL;
    }

    std::filesystem::path p(pszFilePath);
    std::lock_guard<std::mutex> lock(mu_);
    if (stream_) {
      stream_->Release();
      stream_ = nullptr;
    }
    stream_ = file_stream;
    stream_size_ = size;
    ext_hint_ = WideToUtf8(p.extension().c_str());
    return S_OK;
  }

  // IThumbnailProvider
  IFACEMETHODIMP GetThumbnail(UINT cx, HBITMAP* phbmp, WTS_ALPHATYPE* pdwAlpha) override {
    if (!phbmp || !pdwAlpha) return E_INVALIDARG;
    *phbmp = nullptr;
    *pdwAlpha = WTSAT_UNKNOWN;

    // A PDF stream may dispatch calls back to this apartment while rendering.
    // Reject reentrancy instead of waiting on our own stream lock.
    std::unique_lock<std::mutex> lock(mu_, std::try_to_lock);
    if (!lock || !stream_ || stream_size_ == 0) return E_FAIL;

    if (!kodabra_thumb::RenderThumbnailFromStream(stream_, stream_size_, ext_hint_, cx, phbmp)) {
      return E_FAIL;
    }
    *pdwAlpha = WTSAT_ARGB;
    return S_OK;
  }

 private:
  std::atomic<ULONG> refs_{1};
  std::mutex mu_;
  IStream* stream_ = nullptr;
  uint64_t stream_size_ = 0;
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
