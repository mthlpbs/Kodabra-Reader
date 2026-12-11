#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace kodabra_setup {

struct BrowserInfo {
  std::wstring name;
  std::wstring exe_path;
  std::wstring extension_id;
  std::wstring msix_http_progid;
  std::wstring msix_aumid;
  bool has_extension = false;
  bool is_msix = false;
};

struct IcoFrameInfo {
  uint16_t width = 0;
  uint16_t height = 0;
  uint32_t data_size = 0;
};

struct OperationResult {
  bool ok = false;
  std::wstring message;
};

using ProgressFn = std::function<void(int percent, const std::wstring& status)>;

// Detects installed Chromium browsers (Dia, Arc, Edge, Chrome, Brave, Vivaldi, Opera, Chromium)
// and identifies which ones currently have Kodabra Reader installed.
std::vector<BrowserInfo> DetectInstalledBrowsers(const std::wstring& ext_id_hint = L"",
                                                 const std::wstring& browser_hint = L"");

// Returns true if Kodabra Reader companion is currently installed under %LOCALAPPDATA%\KodabraReader.
bool IsCompanionInstalled();

// Reads the browser_name stored in existing config.ini (empty if not installed).
std::wstring ReadInstalledBrowserName();

// Reads AppsUseLightTheme from HKCU Personalize; returns true if Windows is currently in dark mode.
bool IsWindowsDarkMode();

// Installs Kodabra Reader companion binaries, hybrid icons, HKCU associations,
// Native Messaging host, COM thumbnail provider, and Windows Apps uninstall entry.
OperationResult InstallCompanion(const BrowserInfo* chosen_browser,
                                 const std::wstring& ext_id_override,
                                 const ProgressFn& on_progress);

// Uninstalls Kodabra Reader companion cleanly from HKCU Registry and %LOCALAPPDATA%\KodabraReader.
OperationResult UninstallCompanion(const ProgressFn& on_progress);

// Parses an .ico file on disk and returns its embedded frame sizes (used in build verification tests).
std::vector<IcoFrameInfo> InspectIcoFile(const std::wstring& ico_path);

// Returns true if PowerToys File Explorer settings.json has PDF thumbnails enabled.
bool IsPowerToysPdfThumbEnabled(const std::string& settings_json);

// Returns the Start Menu Programs shortcut path (<Programs>\Kodabra Reader.lnk).
std::wstring GetStartMenuShortcutPath();

// Creates a Windows Shell .lnk shortcut file via IShellLinkW + IPersistFile.
bool CreateWindowsShortcut(const std::wstring& lnk_path,
                           const std::wstring& target_exe,
                           const std::wstring& work_dir,
                           const std::wstring& icon_path,
                           const std::wstring& description);

}  // namespace kodabra_setup
