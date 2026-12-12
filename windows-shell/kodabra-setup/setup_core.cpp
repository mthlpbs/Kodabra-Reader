#include "setup_core.h"
#include "resource_ids.h"
#include "../kodabra-thumb/zip_reader.h"

#include <windows.h>
#include <emptyvc.h>
#include <knownfolders.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <shlwapi.h>

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <cwctype>
#include <filesystem>
#include <fstream>
#include <vector>

namespace fs = std::filesystem;

namespace kodabra_setup {
namespace {

constexpr wchar_t kClsidThumb[] = L"{8A4F2C1E-7B3D-4E9A-9C61-5D2E8F4A1B30}";
constexpr wchar_t kThumbGuid[]  = L"{e357fccd-a995-4576-b01f-234630154e96}";

std::string WideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  if (n <= 0) return {};
  std::string out(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), out.data(), n, nullptr, nullptr);
  return out;
}

std::wstring Utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
  if (n <= 0) return {};
  std::wstring out(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), out.data(), n);
  return out;
}

std::string ToLowerAscii(std::string s) {
  for (char& ch : s) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
  return s;
}

std::wstring ToLowerWide(std::wstring s) {
  for (wchar_t& ch : s) ch = static_cast<wchar_t>(std::towlower(ch));
  return s;
}

bool ContainsAsciiICase(const std::string& haystack, const char* needle) {
  std::string hl = ToLowerAscii(haystack);
  std::string nl = ToLowerAscii(needle);
  return hl.find(nl) != std::string::npos;
}

std::wstring GetEnvVar(const wchar_t* name) {
  DWORD len = GetEnvironmentVariableW(name, nullptr, 0);
  if (len == 0) return {};
  std::wstring buf(len, L'\0');
  DWORD got = GetEnvironmentVariableW(name, buf.data(), len);
  if (got == 0) return {};
  buf.resize(got);
  return buf;
}

std::wstring GetInstallDir() {
  std::wstring local = GetEnvVar(L"LOCALAPPDATA");
  if (local.empty()) return {};
  return (fs::path(local) / L"KodabraReader").wstring();
}

bool RegSetSz(HKEY root, const std::wstring& subkey, const wchar_t* value_name, const std::wstring& data) {
  HKEY hk = nullptr;
  LSTATUS st = RegCreateKeyExW(root, subkey.c_str(), 0, nullptr, 0, KEY_WRITE, nullptr, &hk, nullptr);
  if (st != ERROR_SUCCESS || !hk) return false;
  DWORD bytes = static_cast<DWORD>((data.size() + 1) * sizeof(wchar_t));
  st = RegSetValueExW(hk, value_name, 0, REG_SZ, reinterpret_cast<const BYTE*>(data.c_str()), bytes);
  RegCloseKey(hk);
  return st == ERROR_SUCCESS;
}

bool RegSetDword(HKEY root, const std::wstring& subkey, const wchar_t* value_name, DWORD data) {
  HKEY hk = nullptr;
  LSTATUS st = RegCreateKeyExW(root, subkey.c_str(), 0, nullptr, 0, KEY_WRITE, nullptr, &hk, nullptr);
  if (st != ERROR_SUCCESS || !hk) return false;
  st = RegSetValueExW(hk, value_name, 0, REG_DWORD, reinterpret_cast<const BYTE*>(&data), sizeof(data));
  RegCloseKey(hk);
  return st == ERROR_SUCCESS;
}

std::wstring RegReadSz(HKEY root, const std::wstring& subkey, const wchar_t* value_name) {
  HKEY hk = nullptr;
  if (RegOpenKeyExW(root, subkey.c_str(), 0, KEY_READ, &hk) != ERROR_SUCCESS || !hk) return {};
  DWORD type = 0, bytes = 0;
  if (RegQueryValueExW(hk, value_name, nullptr, &type, nullptr, &bytes) != ERROR_SUCCESS ||
      bytes == 0 || (type != REG_SZ && type != REG_EXPAND_SZ)) {
    RegCloseKey(hk);
    return {};
  }
  std::wstring out((bytes / sizeof(wchar_t)) + 2, L'\0');
  DWORD actual = static_cast<DWORD>(out.size() * sizeof(wchar_t));
  LSTATUS st = RegQueryValueExW(hk, value_name, nullptr, &type, reinterpret_cast<BYTE*>(out.data()), &actual);
  RegCloseKey(hk);
  if (st != ERROR_SUCCESS) return {};
  size_t nul = out.find(L'\0');
  if (nul != std::wstring::npos) out.resize(nul);
  return out;
}

bool RegReadDword(HKEY root, const std::wstring& subkey, const wchar_t* value_name, DWORD& val) {
  HKEY hk = nullptr;
  if (RegOpenKeyExW(root, subkey.c_str(), 0, KEY_READ, &hk) != ERROR_SUCCESS || !hk) return false;
  DWORD type = 0, bytes = sizeof(DWORD);
  LSTATUS st = RegQueryValueExW(hk, value_name, nullptr, &type, reinterpret_cast<BYTE*>(&val), &bytes);
  RegCloseKey(hk);
  return st == ERROR_SUCCESS && type == REG_DWORD;
}

bool LoadEmbeddedResource(int res_id, const uint8_t*& out_ptr, size_t& out_size) {
  HMODULE mod = GetModuleHandleW(nullptr);
  HRSRC hres = FindResourceW(mod, MAKEINTRESOURCEW(res_id), MAKEINTRESOURCEW(10));  // RT_RCDATA
  if (!hres) return false;
  DWORD sz = SizeofResource(mod, hres);
  HGLOBAL hglob = LoadResource(mod, hres);
  if (!hglob || sz == 0) return false;
  const void* ptr = LockResource(hglob);
  if (!ptr) return false;
  out_ptr = static_cast<const uint8_t*>(ptr);
  out_size = static_cast<size_t>(sz);
  return true;
}

bool WriteBytesToFile(const fs::path& dst, const uint8_t* data, size_t len) {
  FILE* fp = nullptr;
  if (_wfopen_s(&fp, dst.c_str(), L"wb") != 0 || !fp) return false;
  size_t written = fwrite(data, 1, len, fp);
  fclose(fp);
  return written == len;
}

bool WritePayloadBytesToFile(const fs::path& dst, const uint8_t* data, size_t len, bool allow_locked_rename) {
  if (WriteBytesToFile(dst, data, len)) return true;
  if (!allow_locked_rename) return false;

  fs::path old_path = dst;
  old_path += L".old";
  std::error_code ec;
  fs::remove(old_path, ec);
  if (MoveFileExW(dst.c_str(), old_path.c_str(), MOVEFILE_REPLACE_EXISTING)) {
    return WriteBytesToFile(dst, data, len);
  }
  return false;
}

std::string ReadWholeFile(const fs::path& p, size_t max_bytes = 32 * 1024 * 1024) {
  std::ifstream ifs(p, std::ios::binary);
  if (!ifs) return {};
  ifs.seekg(0, std::ios::end);
  std::streamoff sz = ifs.tellg();
  if (sz <= 0) return {};
  size_t to_read = static_cast<size_t>(std::min<std::streamoff>(sz, max_bytes));
  ifs.seekg(0, std::ios::beg);
  std::string out(to_read, '\0');
  ifs.read(out.data(), static_cast<std::streamsize>(to_read));
  out.resize(static_cast<size_t>(ifs.gcount()));
  return out;
}

bool IsExtensionId(const std::string& s) {
  if (s.size() != 32) return false;
  for (char c : s) {
    if (c < 'a' || c > 'p') return false;
  }
  return true;
}

std::string ParseJsonString(const std::string& json, size_t& pos) {
  if (pos >= json.size() || json[pos] != '"') return {};
  ++pos;
  std::string out;
  while (pos < json.size()) {
    char c = json[pos++];
    if (c == '"') return out;
    if (c == '\\' && pos < json.size()) {
      char esc = json[pos++];
      switch (esc) {
        case '"':  out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/':  out.push_back('/'); break;
        case 'b':  out.push_back('\b'); break;
        case 'f':  out.push_back('\f'); break;
        case 'n':  out.push_back('\n'); break;
        case 'r':  out.push_back('\r'); break;
        case 't':  out.push_back('\t'); break;
        default:   out.push_back(esc); break;
      }
    } else {
      out.push_back(c);
    }
  }
  return out;
}

size_t SkipJsonWhitespace(const std::string& json, size_t pos) {
  while (pos < json.size() && std::isspace(static_cast<unsigned char>(json[pos]))) ++pos;
  return pos;
}

bool IsKodabraExtensionDir(const fs::path& ext_dir) {
  std::error_code ec;
  if (!fs::is_directory(ext_dir, ec)) return false;
  fs::path mf = ext_dir / L"manifest.json";
  if (!fs::is_regular_file(mf, ec)) return false;
  std::string text = ReadWholeFile(mf, 32768);
  return ContainsAsciiICase(text, "kodabra") && ContainsAsciiICase(text, "viewer/viewer.html");
}

std::wstring FindKodabraInPrefFile(const fs::path& pref_file, const std::wstring& ext_id_hint) {
  std::string json = ReadWholeFile(pref_file);
  if (json.empty()) return {};

  std::string hint_utf8 = WideToUtf8(ext_id_hint);
  size_t idx = 0;
  // Find every 32-char [a-p] JSON object key `"id": { ... }` inside Preferences JSON
  while (idx < json.size()) {
    size_t q = json.find('"', idx);
    if (q == std::string::npos) break;
    size_t end_q = json.find('"', q + 1);
    if (end_q == std::string::npos) break;
    if (end_q - (q + 1) == 32) {
      std::string cand_id = json.substr(q + 1, 32);
      if (IsExtensionId(cand_id)) {
        size_t after = SkipJsonWhitespace(json, end_q + 1);
        if (after < json.size() && json[after] == ':') {
          size_t val_pos = SkipJsonWhitespace(json, after + 1);
          if (val_pos < json.size() && json[val_pos] == '{') {
            // Look ahead up to closing object / 16KB window for `"path": "..."`
            size_t limit = std::min(json.size(), val_pos + 16384);
            std::string slice = json.substr(val_pos, limit - val_pos);
            size_t p_key = slice.find("\"path\"");
            if (p_key != std::string::npos) {
              size_t col = SkipJsonWhitespace(slice, p_key + 6);
              if (col < slice.size() && slice[col] == ':') {
                size_t p_val = SkipJsonWhitespace(slice, col + 1);
                if (p_val < slice.size() && slice[p_val] == '"') {
                  std::string ext_path_utf8 = ParseJsonString(slice, p_val);
                  if (!ext_path_utf8.empty()) {
                    fs::path ext_dir = fs::path(Utf8ToWide(ext_path_utf8));
                    if (!hint_utf8.empty() && cand_id == hint_utf8 && IsKodabraExtensionDir(ext_dir)) {
                      return Utf8ToWide(cand_id);
                    }
                    if (IsKodabraExtensionDir(ext_dir)) {
                      return Utf8ToWide(cand_id);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    idx = end_q + 1;
  }
  return {};
}

std::wstring FindExtensionInUserDirs(const std::vector<fs::path>& user_dirs, const std::wstring& ext_id_hint) {
  std::error_code ec;
  for (const fs::path& ud : user_dirs) {
    if (!fs::is_directory(ud, ec)) continue;
    // Check root + profile subfolders (Default, Profile 1, ...)
    std::vector<fs::path> probe_dirs = { ud };
    for (const auto& entry : fs::directory_iterator(ud, ec)) {
      if (entry.is_directory(ec)) probe_dirs.push_back(entry.path());
    }
    for (const fs::path& dir : probe_dirs) {
      for (const wchar_t* fname : { L"Secure Preferences", L"Preferences" }) {
        fs::path pf = dir / fname;
        if (fs::is_regular_file(pf, ec)) {
          std::wstring found = FindKodabraInPrefFile(pf, ext_id_hint);
          if (!found.empty()) return found;
        }
      }
    }
  }
  return {};
}

void DiscoverMsixProtocol(const std::wstring& pkg_prefix, const std::wstring& app_node,
                          std::wstring& out_progid, std::wstring& out_aumid) {
  out_progid.clear();
  out_aumid.clear();
  std::wstring base = L"Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
  HKEY h_base = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, base.c_str(), 0, KEY_READ, &h_base) != ERROR_SUCCESS || !h_base) {
    return;
  }

  for (DWORD idx = 0;; ++idx) {
    wchar_t name_buf[512]{};
    DWORD name_len = 512;
    if (RegEnumKeyExW(h_base, idx, name_buf, &name_len, nullptr, nullptr, nullptr, nullptr) != ERROR_SUCCESS) break;
    std::wstring sub(name_buf, name_len);
    if (sub.rfind(pkg_prefix, 0) != 0) continue;

    std::wstring assoc = base + L"\\" + sub + L"\\" + app_node + L"\\Capabilities\\URLAssociations";
    std::wstring progid = RegReadSz(HKEY_CURRENT_USER, assoc, L"http");
    if (!progid.empty()) {
      std::wstring open_key = L"Software\\Classes\\" + progid + L"\\Shell\\open";
      out_progid = progid;
      out_aumid = RegReadSz(HKEY_CURRENT_USER, open_key, L"AppUserModelID");
      break;
    }
  }
  RegCloseKey(h_base);
}

std::vector<fs::path> CollectPackageUserDataDirs(const std::wstring& local, const std::wstring& pkg_glob_prefix,
                                                 const std::wstring& rel_sub) {
  std::vector<fs::path> dirs;
  std::error_code ec;
  fs::path pkgs = fs::path(local) / L"Packages";
  if (fs::is_directory(pkgs, ec)) {
    for (const auto& entry : fs::directory_iterator(pkgs, ec)) {
      if (!entry.is_directory(ec)) continue;
      std::wstring fname = entry.path().filename().wstring();
      if (fname.rfind(pkg_glob_prefix, 0) == 0) {
        dirs.push_back(entry.path() / rel_sub);
      }
    }
  }
  return dirs;
}

std::wstring FirstExistingFile(const std::vector<fs::path>& cands) {
  for (const auto& p : cands) {
    if (p.empty()) continue;
    DWORD attrs = GetFileAttributesW(p.c_str());
    if (attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0) {
      return p.wstring();
    }
  }
  return {};
}

std::string JsonEscapeUtf8(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"':  out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:   out.push_back(static_cast<char>(c)); break;
    }
  }
  return out;
}

void ClearMuiCacheEntries() {
  const wchar_t* kMuiKey = L"Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache";
  HKEY hk = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, kMuiKey, 0, KEY_READ | KEY_SET_VALUE, &hk) != ERROR_SUCCESS || !hk) {
    return;
  }
  std::vector<std::wstring> to_delete;
  for (DWORD i = 0;; ++i) {
    wchar_t name_buf[1024]{};
    DWORD name_len = 1024;
    LSTATUS st = RegEnumValueW(hk, i, name_buf, &name_len, nullptr, nullptr, nullptr, nullptr);
    if (st != ERROR_SUCCESS) break;
    std::wstring val_name(name_buf, name_len);
    std::wstring low = ToLowerWide(val_name);
    if (low.find(L"kodabra-open") != std::wstring::npos || low.find(L"kodabrareader") != std::wstring::npos) {
      to_delete.push_back(std::move(val_name));
    }
  }
  for (const auto& name : to_delete) {
    RegDeleteValueW(hk, name.c_str());
  }
  RegCloseKey(hk);
}

void PurgeWindowsThumbnailCache() {
  HRESULT co_hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  bool need_uninit = SUCCEEDED(co_hr);
  if (co_hr == S_OK || co_hr == S_FALSE || co_hr == RPC_E_CHANGED_MODE) {
    constexpr CLSID kClsidThumbCache = {
        0x889900c3, 0x59f3, 0x4c2f, {0xae, 0x21, 0xa4, 0x09, 0xea, 0x01, 0xe6, 0x05}};
    HKEY hk = nullptr;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE,
                      L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VolumeCaches\\Thumbnail Cache",
                      0, KEY_READ, &hk) == ERROR_SUCCESS && hk) {
      IEmptyVolumeCache2* cache = nullptr;
      if (SUCCEEDED(CoCreateInstance(kClsidThumbCache, nullptr, CLSCTX_INPROC_SERVER,
                                     IID_IEmptyVolumeCache2, reinterpret_cast<void**>(&cache))) && cache) {
        LPWSTR disp_name = nullptr;
        LPWSTR desc = nullptr;
        LPWSTR btn_text = nullptr;
        DWORD flags = EVCF_ENABLEBYDEFAULT | EVCF_OUTOFDISKSPACE;
        if (SUCCEEDED(cache->InitializeEx(hk, L"C:\\", nullptr, &disp_name, &desc, &btn_text, &flags))) {
          DWORDLONG space_used = 0;
          cache->GetSpaceUsed(&space_used, nullptr);
          cache->Purge(space_used > 0 ? space_used : static_cast<DWORDLONG>(-1), nullptr);
          DWORD pdw_flags = 0;
          cache->Deactivate(&pdw_flags);
        }
        if (disp_name) CoTaskMemFree(disp_name);
        if (desc) CoTaskMemFree(desc);
        if (btn_text) CoTaskMemFree(btn_text);
        cache->Release();
      }
      RegCloseKey(hk);
    }
  }
  if (need_uninit) CoUninitialize();
}

void NotifyShellAndRefreshIcons() {
  PurgeWindowsThumbnailCache();
  SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, nullptr, nullptr);
}

std::wstring CurrentExePath() {
  wchar_t buf[MAX_PATH * 4]{};
  DWORD n = GetModuleFileNameW(nullptr, buf, static_cast<DWORD>(std::size(buf)));
  if (n == 0 || n >= std::size(buf)) return {};
  return std::wstring(buf, n);
}

bool SamePathCaseInsensitive(const fs::path& a, const fs::path& b) {
  return ToLowerWide(a.lexically_normal().wstring()) == ToLowerWide(b.lexically_normal().wstring());
}

}  // namespace

bool IsWindowsDarkMode() {
  DWORD val = 1;
  if (RegReadDword(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                   L"AppsUseLightTheme", val)) {
    return val == 0;
  }
  return false;
}

bool IsCompanionInstalled() {
  std::wstring dir = GetInstallDir();
  if (dir.empty()) return false;
  std::error_code ec;
  bool exe_ok = fs::is_regular_file(fs::path(dir) / L"kodabra-open.exe", ec);
  std::wstring disp = RegReadSz(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KodabraReader",
                                L"DisplayName");
  return exe_ok && !disp.empty();
}

std::wstring ReadInstalledBrowserName() {
  std::wstring dir = GetInstallDir();
  if (dir.empty()) return {};
  std::string raw = ReadWholeFile(fs::path(dir) / L"config.ini", 16384);
  if (raw.empty()) return {};
  // Strip UTF-8 BOM if present
  if (raw.size() >= 3 && static_cast<unsigned char>(raw[0]) == 0xEF &&
      static_cast<unsigned char>(raw[1]) == 0xBB && static_cast<unsigned char>(raw[2]) == 0xBF) {
    raw.erase(0, 3);
  }
  size_t pos = 0;
  while (pos < raw.size()) {
    size_t eol = raw.find('\n', pos);
    if (eol == std::string::npos) eol = raw.size();
    std::string line = raw.substr(pos, eol - pos);
    pos = eol + 1;
    while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
    if (line.rfind("browser_name=", 0) == 0) {
      return Utf8ToWide(line.substr(13));
    }
  }
  return {};
}

std::vector<BrowserInfo> DetectInstalledBrowsers(const std::wstring& ext_id_hint,
                                                 const std::wstring& browser_hint) {
  std::wstring local = GetEnvVar(L"LOCALAPPDATA");
  std::wstring roam  = GetEnvVar(L"APPDATA");
  std::wstring pf    = GetEnvVar(L"ProgramFiles");
  std::wstring pf86  = GetEnvVar(L"ProgramFiles(x86)");

  struct Spec {
    const wchar_t* name;
    std::vector<fs::path> user_dirs;
    std::vector<fs::path> exe_cands;
    const wchar_t* msix_prefix;
    const wchar_t* msix_app_node;
  };

  std::vector<Spec> specs;

  auto dia_ud = CollectPackageUserDataDirs(local, L"TheBrowserCompany.Dia", L"LocalCache\\Local\\Dia\\User Data");
  dia_ud.push_back(fs::path(local) / L"Dia\\User Data");
  specs.push_back({
    L"Dia",
    dia_ud,
    {
      fs::path(local) / L"Microsoft\\WindowsApps\\Dia.exe",
      fs::path(local) / L"Programs\\Dia\\Application\\dia.exe",
      fs::path(local) / L"Dia\\Application\\dia.exe",
      fs::path(pf) / L"Dia\\Application\\dia.exe"
    },
    L"TheBrowserCompany.Dia_",
    L"Dia"
  });

  auto arc_ud = CollectPackageUserDataDirs(local, L"TheBrowserCompany.Arc", L"LocalCache\\Local\\Arc\\User Data");
  arc_ud.push_back(fs::path(local) / L"Arc\\User Data");
  specs.push_back({
    L"Arc",
    arc_ud,
    {
      fs::path(local) / L"Microsoft\\WindowsApps\\Arc.exe",
      fs::path(local) / L"Arc\\Application\\arc.exe"
    },
    L"TheBrowserCompany.Arc_",
    L"Arc"
  });

  specs.push_back({
    L"Microsoft Edge",
    { fs::path(local) / L"Microsoft\\Edge\\User Data" },
    {
      fs::path(pf86) / L"Microsoft\\Edge\\Application\\msedge.exe",
      fs::path(pf) / L"Microsoft\\Edge\\Application\\msedge.exe",
      fs::path(local) / L"Microsoft\\Edge\\Application\\msedge.exe"
    },
    L"", L""
  });

  specs.push_back({
    L"Google Chrome",
    { fs::path(local) / L"Google\\Chrome\\User Data" },
    {
      fs::path(pf) / L"Google\\Chrome\\Application\\chrome.exe",
      fs::path(pf86) / L"Google\\Chrome\\Application\\chrome.exe",
      fs::path(local) / L"Google\\Chrome\\Application\\chrome.exe"
    },
    L"", L""
  });

  specs.push_back({
    L"Brave",
    { fs::path(local) / L"BraveSoftware\\Brave-Browser\\User Data" },
    {
      fs::path(pf) / L"BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      fs::path(pf86) / L"BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      fs::path(local) / L"BraveSoftware\\Brave-Browser\\Application\\brave.exe"
    },
    L"", L""
  });

  specs.push_back({
    L"Vivaldi",
    { fs::path(local) / L"Vivaldi\\User Data" },
    {
      fs::path(local) / L"Vivaldi\\Application\\vivaldi.exe",
      fs::path(pf) / L"Vivaldi\\Application\\vivaldi.exe"
    },
    L"", L""
  });

  specs.push_back({
    L"Opera",
    { fs::path(roam) / L"Opera Software\\Opera Stable" },
    {
      fs::path(local) / L"Programs\\Opera\\opera.exe",
      fs::path(pf) / L"Opera\\opera.exe"
    },
    L"", L""
  });

  specs.push_back({
    L"Opera GX",
    { fs::path(roam) / L"Opera Software\\Opera GX Stable" },
    { fs::path(local) / L"Programs\\Opera GX\\opera.exe" },
    L"", L""
  });

  specs.push_back({
    L"Chromium",
    { fs::path(local) / L"Chromium\\User Data" },
    {
      fs::path(local) / L"Chromium\\Application\\chrome.exe",
      fs::path(pf) / L"Chromium\\Application\\chrome.exe"
    },
    L"", L""
  });

  std::vector<BrowserInfo> result;
  for (const auto& sp : specs) {
    std::wstring exe = FirstExistingFile(sp.exe_cands);
    std::wstring ext_id = FindExtensionInUserDirs(sp.user_dirs, ext_id_hint);
    if (exe.empty() && ext_id.empty()) continue;

    BrowserInfo bi;
    bi.name = sp.name;
    bi.exe_path = exe;
    bi.extension_id = ext_id;
    bi.has_extension = !ext_id.empty();
    if (sp.msix_prefix[0] != L'\0') {
      bi.is_msix = true;
      DiscoverMsixProtocol(sp.msix_prefix, sp.msix_app_node, bi.msix_http_progid, bi.msix_aumid);
    }
    result.push_back(std::move(bi));
  }

  std::wstring hint_low = ToLowerWide(browser_hint);
  std::stable_sort(result.begin(), result.end(), [&](const BrowserInfo& a, const BrowserInfo& b) {
    bool a_hint = !hint_low.empty() && ToLowerWide(a.name).find(hint_low) != std::wstring::npos;
    bool b_hint = !hint_low.empty() && ToLowerWide(b.name).find(hint_low) != std::wstring::npos;
    if (a.has_extension != b.has_extension) return a.has_extension;
    if (a_hint != b_hint) return a_hint;
    return false;
  });

  return result;
}

OperationResult InstallCompanion(const BrowserInfo* chosen_browser,
                                 const std::wstring& ext_id_override,
                                 const ProgressFn& on_progress) {
  auto report = [&](int pct, const std::wstring& msg) {
    if (on_progress) on_progress(pct, msg);
  };

  std::wstring install_dir_str = GetInstallDir();
  if (install_dir_str.empty()) {
    return { false, L"Could not resolve LOCALAPPDATA directory." };
  }

  fs::path install_dir(install_dir_str);
  fs::path icons_dir = install_dir / L"icons";
  std::error_code ec;
  fs::create_directories(icons_dir, ec);
  if (ec) {
    return { false, L"Could not create installation folder in AppData\\Local\\KodabraReader." };
  }

  report(12, L"Unpacking Kodabra Reader components\u2026");
  fs::path open_exe = install_dir / L"kodabra-open.exe";
  fs::path thumb_dll = install_dir / L"kodabra-thumb.dll";
  fs::path setup_exe = install_dir / L"kodabra-setup.exe";

  const uint8_t* zip_ptr = nullptr;
  size_t zip_len = 0;
  if (!LoadEmbeddedResource(IDR_PAYLOAD_ZIP, zip_ptr, zip_len)) {
    return { false, L"Embedded setup archive could not be loaded." };
  }

  std::vector<kodabra_zip::ZipEntry> entries;
  if (!kodabra_zip::parse_entries(zip_ptr, zip_len, entries)) {
    return { false, L"Embedded setup archive is invalid." };
  }

  auto find_and_extract = [&](const char* target_rel, const fs::path& dst, bool locked_rename) -> bool {
    std::vector<uint8_t> bytes;
    for (const auto& e : entries) {
      if (e.is_dir) continue;
      std::string norm = e.name;
      for (char& c : norm) {
        if (c == '\\') c = '/';
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
      }
      if (norm == target_rel) {
        if (!kodabra_zip::read_entry(zip_ptr, zip_len, e, 32u * 1024u * 1024u, bytes)) return false;
        return WritePayloadBytesToFile(dst, bytes.data(), bytes.size(), locked_rename);
      }
    }
    return false;
  };

  if (!find_and_extract("kodabra-open.exe", open_exe, true)) {
    return { false, L"Failed to extract kodabra-open.exe. Close running reader tabs and retry." };
  }
  if (!find_and_extract("kodabra-thumb.dll", thumb_dll, true)) {
    return { false, L"Failed to extract kodabra-thumb.dll." };
  }

  std::wstring self_exe = CurrentExePath();
  if (!self_exe.empty() && !SamePathCaseInsensitive(fs::path(self_exe), setup_exe)) {
    CopyFileW(self_exe.c_str(), setup_exe.c_str(), FALSE);
  }

  fs::remove(install_dir / L"uninstall-windows.ps1", ec);

  report(30, L"Installing format badges and file-type icons\u2026");
  const struct {
    const char* zip_rel;
    const wchar_t* filename;
  } kIconFiles[] = {
    { "icons/kodabra.ico", L"kodabra.ico" },
    { "icons/pdf.ico",     L"pdf.ico" },
    { "icons/epub.ico",    L"epub.ico" },
    { "icons/mobi.ico",    L"mobi.ico" },
    { "icons/fb2.ico",     L"fb2.ico" },
    { "icons/cbz.ico",     L"cbz.ico" },
    { "icons/cbr.ico",     L"cbr.ico" },
    { "icons/md.ico",      L"md.ico" },
    { "icons/txt.ico",     L"txt.ico" },
  };
  for (const auto& ic : kIconFiles) {
    if (!find_and_extract(ic.zip_rel, icons_dir / ic.filename, false)) {
      return { false, std::wstring(L"Failed to write icon: ") + ic.filename };
    }
  }

  report(48, L"Writing browser and Native Messaging configuration…");
  std::wstring browser_name = chosen_browser ? chosen_browser->name : L"Chromium";
  std::wstring browser_path = chosen_browser ? chosen_browser->exe_path : L"";
  std::wstring ext_id = !ext_id_override.empty()
      ? ext_id_override
      : (chosen_browser ? chosen_browser->extension_id : L"");
  std::wstring msix_progid = chosen_browser ? chosen_browser->msix_http_progid : L"";
  std::wstring msix_aumid  = chosen_browser ? chosen_browser->msix_aumid : L"";

  std::string cfg_text;
  if (!browser_name.empty()) cfg_text += "browser_name=" + WideToUtf8(browser_name) + "\n";
  if (!browser_path.empty()) cfg_text += "browser_path=" + WideToUtf8(browser_path) + "\n";
  if (!ext_id.empty())       cfg_text += "extension_id=" + WideToUtf8(ext_id) + "\n";
  if (!msix_progid.empty())  cfg_text += "msix_http_progid=" + WideToUtf8(msix_progid) + "\n";
  if (!msix_aumid.empty())   cfg_text += "msix_aumid=" + WideToUtf8(msix_aumid) + "\n";
  WriteBytesToFile(install_dir / L"config.ini", reinterpret_cast<const uint8_t*>(cfg_text.data()), cfg_text.size());

  std::string nh_json = "{\n  \"name\": \"com.kodabra.reader.companion\",\n"
                        "  \"description\": \"Kodabra Reader Windows Companion\",\n"
                        "  \"path\": \"" + JsonEscapeUtf8(WideToUtf8(open_exe.wstring())) + "\",\n"
                        "  \"type\": \"stdio\",\n"
                        "  \"allowed_origins\": [";
  if (!ext_id.empty()) {
    nh_json += "\n    \"chrome-extension://" + JsonEscapeUtf8(WideToUtf8(ext_id)) + "/\"\n  ";
  }
  nh_json += "]\n}\n";
  fs::path nh_path = install_dir / L"native-host.json";
  WriteBytesToFile(nh_path, reinterpret_cast<const uint8_t*>(nh_json.data()), nh_json.size());

  report(64, L"Registering COM thumbnail provider and file associations…");
  std::wstring app_icon = (icons_dir / L"kodabra.ico").wstring() + L",0";
  std::wstring clsid_key = std::wstring(L"Software\\Classes\\CLSID\\") + kClsidThumb;
  RegSetSz(HKEY_CURRENT_USER, clsid_key, nullptr, L"Kodabra Reader Thumbnail Provider");
  RegSetSz(HKEY_CURRENT_USER, clsid_key + L"\\InprocServer32", nullptr, thumb_dll.wstring());
  RegSetSz(HKEY_CURRENT_USER, clsid_key + L"\\InprocServer32", L"ThreadingModel", L"Both");

  std::wstring cap_key = L"Software\\KodabraReader\\Capabilities";
  RegSetSz(HKEY_CURRENT_USER, cap_key, L"ApplicationName", L"Kodabra Reader");
  RegSetSz(HKEY_CURRENT_USER, cap_key, L"ApplicationDescription",
           L"Read & edit PDFs and read EPUB, MOBI, FB2, CBZ, CBR, Markdown, and TXT in Kodabra Reader.");
  RegSetSz(HKEY_CURRENT_USER, cap_key, L"ApplicationIcon", app_icon);
  RegSetSz(HKEY_CURRENT_USER, L"Software\\RegisteredApplications", L"Kodabra Reader", cap_key);

  struct FmtSpec {
    const wchar_t* prog_id;
    const wchar_t* desc;
    const wchar_t* ico;
    bool thumb;
    std::vector<const wchar_t*> exts;
  };
  const FmtSpec kFormats[] = {
    { L"KodabraReader.pdf",  L"PDF Document",       L"pdf.ico",  true,  { L".pdf" } },
    { L"KodabraReader.epub", L"EPUB eBook",         L"epub.ico", true,  { L".epub" } },
    { L"KodabraReader.mobi", L"Mobipocket eBook",   L"mobi.ico", true,  { L".mobi", L".prc", L".azw" } },
    { L"KodabraReader.fb2",  L"FictionBook eBook",  L"fb2.ico",  true,  { L".fb2", L".fbz" } },
    { L"KodabraReader.cbz",  L"Comic Book ZIP",     L"cbz.ico",  true,  { L".cbz" } },
    { L"KodabraReader.cbr",  L"Comic Book Archive", L"cbr.ico",  true,  { L".cbr", L".cb7" } },
    { L"KodabraReader.md",   L"Markdown Document",  L"md.ico",   false, { L".md", L".markdown", L".mdown", L".mkd", L".mkdn" } },
    { L"KodabraReader.txt",  L"Text Document",      L"txt.ico",  false, { L".txt" } },
  };

  std::wstring open_cmd = L"\"" + open_exe.wstring() + L"\" \"%1\"";
  for (const auto& f : kFormats) {
    std::wstring pkey = std::wstring(L"Software\\Classes\\") + f.prog_id;
    std::wstring ico_ref = (icons_dir / f.ico).wstring() + L",0";
    RegSetSz(HKEY_CURRENT_USER, pkey, nullptr, f.desc);
    RegSetDword(HKEY_CURRENT_USER, pkey, L"Treatment", 0);
    RegSetSz(HKEY_CURRENT_USER, pkey, L"TypeOverlay", L"");
    RegSetSz(HKEY_CURRENT_USER, pkey + L"\\DefaultIcon", nullptr, ico_ref);
    RegSetSz(HKEY_CURRENT_USER, pkey + L"\\shell\\open", nullptr, L"Open with Kodabra Reader");
    RegSetSz(HKEY_CURRENT_USER, pkey + L"\\shell\\open", L"FriendlyAppName", L"Kodabra Reader");
    RegSetSz(HKEY_CURRENT_USER, pkey + L"\\shell\\open", L"Icon", app_icon);
    RegSetSz(HKEY_CURRENT_USER, pkey + L"\\shell\\open\\command", nullptr, open_cmd);
    if (f.thumb) {
      // Cutoff 2 is 48 logical pixels, the Medium Icons size in Explorer.
      RegSetDword(HKEY_CURRENT_USER, pkey, L"ThumbnailCutoff", 2);
      RegSetSz(HKEY_CURRENT_USER, pkey + L"\\ShellEx\\" + kThumbGuid, nullptr, kClsidThumb);
    }

    for (const wchar_t* ext : f.exts) {
      std::wstring ekey = std::wstring(L"Software\\Classes\\") + ext;
      if (f.thumb) {
        RegSetSz(HKEY_CURRENT_USER, ekey, L"TypeOverlay", L"");
        RegSetSz(HKEY_CURRENT_USER, ekey + L"\\ShellEx\\" + kThumbGuid, nullptr, kClsidThumb);
        std::wstring sfa_key = std::wstring(L"Software\\Classes\\SystemFileAssociations\\") + ext;
        RegSetSz(HKEY_CURRENT_USER, sfa_key, L"TypeOverlay", L"");
        RegSetSz(HKEY_CURRENT_USER, sfa_key + L"\\ShellEx\\" + kThumbGuid, nullptr, kClsidThumb);
      }
      RegSetSz(HKEY_CURRENT_USER, ekey + L"\\OpenWithProgids", f.prog_id, L"");
      RegSetSz(HKEY_CURRENT_USER, cap_key + L"\\FileAssociations", ext, f.prog_id);
    }
  }

  std::wstring apps_key = L"Software\\Classes\\Applications\\kodabra-open.exe";
  RegSetSz(HKEY_CURRENT_USER, apps_key, L"FriendlyAppName", L"Kodabra Reader");
  RegSetSz(HKEY_CURRENT_USER, apps_key + L"\\DefaultIcon", nullptr, app_icon);
  RegSetSz(HKEY_CURRENT_USER, apps_key + L"\\shell\\open", nullptr, L"Open with Kodabra Reader");
  RegSetSz(HKEY_CURRENT_USER, apps_key + L"\\shell\\open", L"FriendlyAppName", L"Kodabra Reader");
  RegSetSz(HKEY_CURRENT_USER, apps_key + L"\\shell\\open", L"Icon", app_icon);
  RegSetSz(HKEY_CURRENT_USER, apps_key + L"\\shell\\open\\command", nullptr, open_cmd);
  ClearMuiCacheEntries();

  report(82, L"Registering Native Messaging and Windows Apps uninstaller…");
  const wchar_t* kNhRegKeys[] = {
    L"Software\\Google\\Chrome\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Chromium\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Vivaldi\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Opera Software\\NativeMessagingHosts\\com.kodabra.reader.companion",
  };
  for (const wchar_t* nh_reg : kNhRegKeys) {
    RegSetSz(HKEY_CURRENT_USER, nh_reg, nullptr, nh_path.wstring());
  }

  std::wstring uninst_key = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KodabraReader";
  std::wstring uninst_gui = L"\"" + setup_exe.wstring() + L"\" --uninstall";
  std::wstring uninst_silent = L"\"" + setup_exe.wstring() + L"\" --uninstall --silent";
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"DisplayName", L"Kodabra Reader");
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"DisplayIcon", (icons_dir / L"kodabra.ico").wstring());
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"DisplayVersion", L"1.0.0");
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"Publisher", L"MHL Labs");
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"URLInfoAbout", L"https://github.com/mthlpbs/Kodabra-Reader");
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"HelpLink", L"https://github.com/mthlpbs/Kodabra-Reader");
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"InstallLocation", install_dir.wstring());
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"UninstallString", uninst_gui);
  RegSetSz(HKEY_CURRENT_USER, uninst_key, L"QuietUninstallString", uninst_silent);
  RegSetDword(HKEY_CURRENT_USER, uninst_key, L"NoModify", 1);
  RegSetDword(HKEY_CURRENT_USER, uninst_key, L"NoRepair", 1);
  RegSetDword(HKEY_CURRENT_USER, uninst_key, L"EstimatedSize", 2500);

  CreateWindowsShortcut(
      GetStartMenuShortcutPath(),
      open_exe.wstring(),
      install_dir.wstring(),
      (icons_dir / L"kodabra.ico").wstring(),
      L"Kodabra Reader");

  report(94, L"Refreshing Windows Explorer icon & thumbnail cache…");
  NotifyShellAndRefreshIcons();
  std::wstring pt_note;
  std::wstring pt_path = GetEnvVar(L"LOCALAPPDATA");
  if (!pt_path.empty()) {
    std::string pt_json = ReadWholeFile(
        fs::path(pt_path) / L"Microsoft\\PowerToys\\File Explorer\\settings.json", 1024 * 1024);
    if (IsPowerToysPdfThumbEnabled(pt_json)) {
      pt_note = L" Note: Turn off 'PDF (.pdf) thumbnails' in PowerToys \u2192 File Explorer Add-ons so it doesn't override Kodabra's PDF badge.";
    }
  }
  report(100, L"Kodabra Reader installed for " + browser_name + L"." + pt_note);
  return { true, L"Installed cleanly for " + browser_name + L"." + pt_note };
}

OperationResult UninstallCompanion(const ProgressFn& on_progress) {
  auto report = [&](int pct, const std::wstring& msg) {
    if (on_progress) on_progress(pct, msg);
  };

  report(15, L"Removing Windows file associations and icons…");
  const wchar_t* kProgIds[] = {
    L"KodabraReader.pdf", L"KodabraReader.epub", L"KodabraReader.mobi", L"KodabraReader.fb2",
    L"KodabraReader.cbz", L"KodabraReader.cbr",  L"KodabraReader.md",   L"KodabraReader.txt",
  };
  for (const wchar_t* pid : kProgIds) {
    RegDeleteTreeW(HKEY_CURRENT_USER, (std::wstring(L"Software\\Classes\\") + pid).c_str());
  }

  const wchar_t* kExts[] = {
    L".pdf", L".epub", L".mobi", L".prc", L".azw", L".fb2", L".fbz",
    L".cbz", L".cbr", L".cb7", L".md", L".markdown", L".mdown", L".mkd", L".mkdn", L".txt"
  };
  for (const wchar_t* ext : kExts) {
    std::wstring ekey = std::wstring(L"Software\\Classes\\") + ext;
    HKEY hk_ext = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, ekey.c_str(), 0, KEY_SET_VALUE, &hk_ext) == ERROR_SUCCESS && hk_ext) {
      RegDeleteValueW(hk_ext, L"TypeOverlay");
      RegCloseKey(hk_ext);
    }
    HKEY hk_ow = nullptr;
    std::wstring ow = ekey + L"\\OpenWithProgids";
    if (RegOpenKeyExW(HKEY_CURRENT_USER, ow.c_str(), 0, KEY_SET_VALUE, &hk_ow) == ERROR_SUCCESS && hk_ow) {
      for (const wchar_t* pid : kProgIds) RegDeleteValueW(hk_ow, pid);
      RegCloseKey(hk_ow);
    }
    std::wstring sh_key = ekey + L"\\ShellEx\\" + kThumbGuid;
    std::wstring val = RegReadSz(HKEY_CURRENT_USER, sh_key, nullptr);
    if (ToLowerWide(val) == ToLowerWide(kClsidThumb)) {
      RegDeleteTreeW(HKEY_CURRENT_USER, sh_key.c_str());
    }
    std::wstring sfa_key = std::wstring(L"Software\\Classes\\SystemFileAssociations\\") + ext;
    HKEY hk_sfa = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, sfa_key.c_str(), 0, KEY_SET_VALUE, &hk_sfa) == ERROR_SUCCESS && hk_sfa) {
      RegDeleteValueW(hk_sfa, L"TypeOverlay");
      RegCloseKey(hk_sfa);
    }
    std::wstring sfa_sh_key = sfa_key + L"\\ShellEx\\" + kThumbGuid;
    std::wstring sfa_val = RegReadSz(HKEY_CURRENT_USER, sfa_sh_key, nullptr);
    if (ToLowerWide(sfa_val) == ToLowerWide(kClsidThumb)) {
      RegDeleteTreeW(HKEY_CURRENT_USER, sfa_sh_key.c_str());
    }
  }

  report(45, L"Removing Native Messaging and Installed Apps registration…");
  const wchar_t* kNhRegKeys[] = {
    L"Software\\Google\\Chrome\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Chromium\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Vivaldi\\NativeMessagingHosts\\com.kodabra.reader.companion",
    L"Software\\Opera Software\\NativeMessagingHosts\\com.kodabra.reader.companion",
  };
  for (const wchar_t* nh_reg : kNhRegKeys) RegDeleteTreeW(HKEY_CURRENT_USER, nh_reg);

  RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\Classes\\Applications\\kodabra-open.exe");
  RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KodabraReader");
  RegDeleteTreeW(HKEY_CURRENT_USER, (std::wstring(L"Software\\Classes\\CLSID\\") + kClsidThumb).c_str());
  RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\KodabraReader");
  ClearMuiCacheEntries();
  HKEY hk_reg = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\RegisteredApplications", 0, KEY_SET_VALUE, &hk_reg) == ERROR_SUCCESS && hk_reg) {
    RegDeleteValueW(hk_reg, L"Kodabra Reader");
    RegCloseKey(hk_reg);
  }

  report(75, L"Refreshing Windows Explorer…");
  NotifyShellAndRefreshIcons();

  report(90, L"Cleaning up Kodabra Reader files…");
  {
    std::wstring lnk = GetStartMenuShortcutPath();
    if (!lnk.empty()) {
      std::error_code ec;
      fs::remove(fs::path(lnk), ec);
    }
  }
  std::wstring dir_str = GetInstallDir();
  if (!dir_str.empty()) {
    fs::path dir(dir_str);
    std::error_code ec;
    if (fs::exists(dir, ec)) {
      for (const auto& entry : fs::recursive_directory_iterator(dir, ec)) {
        if (entry.is_regular_file(ec)) fs::remove(entry.path(), ec);
      }
      fs::remove_all(dir, ec);
      if (fs::exists(dir, ec)) {
        for (const auto& entry : fs::recursive_directory_iterator(dir, ec)) {
          if (entry.is_regular_file(ec)) {
            MoveFileExW(entry.path().c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
          }
        }
        MoveFileExW(dir.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
      }
    }
  }

  report(100, L"Kodabra Reader has been uninstalled.");
  return { true, L"Uninstalled cleanly." };
}

std::vector<IcoFrameInfo> InspectIcoFile(const std::wstring& ico_path) {
  std::vector<IcoFrameInfo> out;
  std::ifstream ifs(fs::path(ico_path), std::ios::binary);
  if (!ifs) return out;
  uint8_t hdr[6]{};
  ifs.read(reinterpret_cast<char*>(hdr), 6);
  if (ifs.gcount() != 6) return out;
  uint16_t type = static_cast<uint16_t>(hdr[2]) | (static_cast<uint16_t>(hdr[3]) << 8);
  uint16_t count = static_cast<uint16_t>(hdr[4]) | (static_cast<uint16_t>(hdr[5]) << 8);
  if (type != 1 || count == 0 || count > 32) return out;
  for (uint16_t i = 0; i < count; ++i) {
    uint8_t entry[16]{};
    ifs.read(reinterpret_cast<char*>(entry), 16);
    if (ifs.gcount() != 16) break;
    IcoFrameInfo f;
    f.width = entry[0] == 0 ? 256 : entry[0];
    f.height = entry[1] == 0 ? 256 : entry[1];
    f.data_size = static_cast<uint32_t>(entry[8]) |
                  (static_cast<uint32_t>(entry[9]) << 8) |
                  (static_cast<uint32_t>(entry[10]) << 16) |
                  (static_cast<uint32_t>(entry[11]) << 24);
    out.push_back(f);
  }
  return out;
}

bool IsPowerToysPdfThumbEnabled(const std::string& settings_json) {
  if (settings_json.empty()) return false;
  size_t key_pos = settings_json.find("\"pdf-thumbnail-toggle-setting\"");
  if (key_pos == std::string::npos) return false;
  size_t col = SkipJsonWhitespace(settings_json, key_pos + 30);
  if (col >= settings_json.size() || settings_json[col] != ':') return false;
  size_t obj_start = SkipJsonWhitespace(settings_json, col + 1);
  if (obj_start >= settings_json.size() || settings_json[obj_start] != '{') return false;

  int depth = 0;
  bool in_str = false;
  size_t obj_end = obj_start;
  for (size_t i = obj_start; i < settings_json.size(); ++i) {
    char c = settings_json[i];
    if (in_str) {
      if (c == '\\') {
        ++i;
      } else if (c == '"') {
        in_str = false;
      }
      continue;
    }
    if (c == '"') {
      in_str = true;
    } else if (c == '{') {
      ++depth;
    } else if (c == '}') {
      --depth;
      if (depth == 0) {
        obj_end = i + 1;
        break;
      }
    }
  }
  if (obj_end <= obj_start) return false;

  std::string slice = settings_json.substr(obj_start, obj_end - obj_start);
  size_t v_pos = slice.find("\"value\"");
  if (v_pos == std::string::npos) return false;
  size_t v_col = SkipJsonWhitespace(slice, v_pos + 7);
  if (v_col >= slice.size() || slice[v_col] != ':') return false;
  size_t val_pos = SkipJsonWhitespace(slice, v_col + 1);
  if (val_pos + 4 > slice.size()) return false;
  if (slice.compare(val_pos, 4, "true") != 0) return false;
  if (val_pos + 4 < slice.size()) {
    unsigned char next = static_cast<unsigned char>(slice[val_pos + 4]);
    if (std::isalnum(next) || next == '_') return false;
  }
  return true;
}

std::wstring GetStartMenuShortcutPath() {
  PWSTR prog_dir = nullptr;
  std::wstring base;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_Programs, KF_FLAG_CREATE, nullptr, &prog_dir)) && prog_dir) {
    base.assign(prog_dir);
  }
  if (prog_dir) CoTaskMemFree(prog_dir);
  if (base.empty()) {
    std::wstring roam = GetEnvVar(L"APPDATA");
    if (roam.empty()) return {};
    base = (fs::path(roam) / L"Microsoft\\Windows\\Start Menu\\Programs").wstring();
  }
  return (fs::path(base) / L"Kodabra Reader.lnk").wstring();
}

bool CreateWindowsShortcut(const std::wstring& lnk_path,
                           const std::wstring& target_exe,
                           const std::wstring& work_dir,
                           const std::wstring& icon_path,
                           const std::wstring& description) {
  if (lnk_path.empty() || target_exe.empty()) return false;
  std::error_code ec;
  fs::path p(lnk_path);
  if (p.has_parent_path()) {
    fs::create_directories(p.parent_path(), ec);
  }

  HRESULT co_hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  bool need_uninit = SUCCEEDED(co_hr);
  if (co_hr != S_OK && co_hr != S_FALSE && co_hr != RPC_E_CHANGED_MODE) {
    return false;
  }

  bool ok = false;
  IShellLinkW* psl = nullptr;
  if (SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER,
                                 IID_IShellLinkW, reinterpret_cast<void**>(&psl))) && psl) {
    psl->SetPath(target_exe.c_str());
    if (!work_dir.empty()) psl->SetWorkingDirectory(work_dir.c_str());
    if (!icon_path.empty()) psl->SetIconLocation(icon_path.c_str(), 0);
    if (!description.empty()) psl->SetDescription(description.c_str());

    IPersistFile* ppf = nullptr;
    if (SUCCEEDED(psl->QueryInterface(IID_IPersistFile, reinterpret_cast<void**>(&ppf))) && ppf) {
      if (SUCCEEDED(ppf->Save(lnk_path.c_str(), TRUE))) {
        ok = true;
      }
      ppf->Release();
    }
    psl->Release();
  }

  if (need_uninit) CoUninitialize();
  return ok;
}

}  // namespace kodabra_setup
