#include "setup_core.h"

#include <cassert>
#include <filesystem>
#include <iostream>
#include <vector>

namespace fs = std::filesystem;

int main(int argc, char** argv) {
  std::wstring ico_dir = L"build\\icons";
  if (argc > 1) {
    std::string a(argv[1]);
    ico_dir = std::wstring(a.begin(), a.end());
  }

  const wchar_t* kFormatIcos[] = {
    L"pdf.ico", L"epub.ico", L"mobi.ico", L"fb2.ico", L"cbz.ico", L"cbr.ico", L"md.ico", L"txt.ico"
  };

  for (const wchar_t* name : kFormatIcos) {
    fs::path p = fs::path(ico_dir) / name;
    auto frames = kodabra_setup::InspectIcoFile(p.wstring());
    if (frames.size() < 7) {
      std::cerr << "FAIL: " << p.string() << " expected >= 7 ICO frames, got " << frames.size() << "\n";
      return 1;
    }
    bool has_small = false;
    bool has_large = false;
    for (const auto& f : frames) {
      if (f.width == 16 && f.height == 16 && f.data_size > 100) has_small = true;
      if (f.width == 256 && f.height == 256 && f.data_size > 500) has_large = true;
    }
    if (!has_small || !has_large) {
      std::cerr << "FAIL: " << p.string() << " missing 16x16 or 256x256 frame\n";
      return 1;
    }
  }

  auto browsers = kodabra_setup::DetectInstalledBrowsers();
  if (browsers.empty()) {
    std::cerr << "FAIL: DetectInstalledBrowsers returned empty list\n";
    return 1;
  }

  bool any_ext = false;
  for (const auto& b : browsers) {
    if (b.has_extension) any_ext = true;
  }
  if (!any_ext) {
    std::cerr << "FAIL: No detected Chromium browser reported Kodabra Reader extension\n";
    return 1;
  }

  std::cout << "kodabra-setup C++ tests passed (hybrid icons + browser detection, "
            << browsers.size() << " browser(s) detected).\n";
  return 0;
}
