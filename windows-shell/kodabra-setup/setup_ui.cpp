#include "setup_core.h"
#include "resource_ids.h"

#include <windows.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <shellapi.h>
#include <objidl.h>

#include <algorithm>
#include <cmath>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace kodabra_setup;

namespace {

constexpr wchar_t kWndClass[] = L"KodabraReaderFluentSetup";

constexpr UINT WM_APP_PROGRESS = WM_APP + 10;
constexpr UINT WM_APP_DONE     = WM_APP + 11;
constexpr UINT_PTR kAnimTimerId = 1;
constexpr UINT kMenuBrowserBase = 5000;

struct Palette {
  Gdiplus::Color bg;
  Gdiplus::Color card;
  Gdiplus::Color card_border;
  Gdiplus::Color soft;
  Gdiplus::Color fg;
  Gdiplus::Color mut;
  Gdiplus::Color acc;
  Gdiplus::Color acc_hover;
  Gdiplus::Color acc_soft;
  Gdiplus::Color danger;
  Gdiplus::Color danger_hover;
  Gdiplus::Color ok_fg;
  Gdiplus::Color ok_bg;
  Gdiplus::Color track;
  COLORREF dwm_caption;
  COLORREF dwm_border;
};

Palette MakePalette(bool dark) {
  if (dark) {
    return {
      Gdiplus::Color(255, 28, 28, 31),
      Gdiplus::Color(255, 39, 39, 44),
      Gdiplus::Color(255, 58, 58, 66),
      Gdiplus::Color(255, 48, 48, 55),
      Gdiplus::Color(255, 243, 244, 246),
      Gdiplus::Color(255, 161, 161, 170),
      Gdiplus::Color(255, 10, 132, 255),
      Gdiplus::Color(255, 46, 150, 255),
      Gdiplus::Color(44, 10, 132, 255),
      Gdiplus::Color(255, 224, 62, 74),
      Gdiplus::Color(255, 238, 82, 94),
      Gdiplus::Color(255, 74, 222, 128),
      Gdiplus::Color(34, 74, 222, 128),
      Gdiplus::Color(255, 56, 56, 64),
      RGB(28, 28, 31),
      RGB(58, 58, 66),
    };
  }
  return {
    Gdiplus::Color(255, 245, 246, 248),
    Gdiplus::Color(255, 255, 255, 255),
    Gdiplus::Color(255, 226, 230, 236),
    Gdiplus::Color(255, 238, 241, 245),
    Gdiplus::Color(255, 24, 24, 27),
    Gdiplus::Color(255, 100, 105, 114),
    Gdiplus::Color(255, 0, 122, 255),
    Gdiplus::Color(255, 0, 108, 228),
    Gdiplus::Color(26, 0, 122, 255),
    Gdiplus::Color(255, 209, 43, 58),
    Gdiplus::Color(255, 190, 32, 46),
    Gdiplus::Color(255, 21, 128, 61),
    Gdiplus::Color(24, 22, 163, 74),
    Gdiplus::Color(255, 226, 230, 236),
    RGB(245, 246, 248),
    RGB(220, 224, 230),
  };
}

enum class HitId { None, BrowserSwitch, DropdownItem, PrimaryBtn, SecondaryBtn };
enum class Phase { Ready, Running, Finished };

struct AppState {
  HWND hwnd = nullptr;
  UINT dpi = 96;
  bool dark = false;
  bool uninstall_mode = false;
  bool was_installed = false;
  std::wstring installed_browser;
  std::wstring ext_id_arg;
  std::wstring browser_arg;

  std::vector<BrowserInfo> browsers;
  size_t selected_browser = 0;

  bool dropdown_open = false;
  int dropdown_hover = -1;
  RECT rc_dropdown{};
  std::vector<RECT> rc_dropdown_items;

  Phase phase = Phase::Ready;
  bool op_ok = false;
  int target_pct = 0;
  float anim_pct = 0.0f;
  std::wstring status_msg;

  HitId hover = HitId::None;
  HitId pressed = HitId::None;
  bool tracking_mouse = false;

  RECT rc_browser_btn{};
  RECT rc_primary{};
  RECT rc_secondary{};

  std::unique_ptr<Gdiplus::Bitmap> logo_bmp;
  std::mutex ui_mu;
};

int Sc(const AppState& st, float px) {
  return static_cast<int>(std::lround(px * (static_cast<float>(st.dpi) / 96.0f)));
}

bool PtInRc(const RECT& r, int x, int y) {
  return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
}

void AddRoundRect(Gdiplus::GraphicsPath& path, float x, float y, float w, float h, float r) {
  float d = r * 2.0f;
  if (d > w) d = w;
  if (d > h) d = h;
  path.AddArc(x, y, d, d, 180.0f, 90.0f);
  path.AddArc(x + w - d, y, d, d, 270.0f, 90.0f);
  path.AddArc(x + w - d, y + h - d, d, d, 0.0f, 90.0f);
  path.AddArc(x, y + h - d, d, d, 90.0f, 90.0f);
  path.CloseFigure();
}

void FillRoundRect(Gdiplus::Graphics& g, float x, float y, float w, float h, float r, const Gdiplus::Color& fill) {
  Gdiplus::GraphicsPath p;
  AddRoundRect(p, x, y, w, h, r);
  Gdiplus::SolidBrush br(fill);
  g.FillPath(&br, &p);
}

void DrawRoundRect(Gdiplus::Graphics& g, float x, float y, float w, float h, float r,
                   const Gdiplus::Color& fill, const Gdiplus::Color& stroke, float sw = 1.0f) {
  Gdiplus::GraphicsPath p;
  AddRoundRect(p, x, y, w, h, r);
  Gdiplus::SolidBrush br(fill);
  Gdiplus::Pen pen(stroke, sw);
  g.FillPath(&br, &p);
  g.DrawPath(&pen, &p);
}

std::unique_ptr<Gdiplus::Bitmap> LoadEmbeddedPngBitmap(int res_id) {
  HMODULE mod = GetModuleHandleW(nullptr);
  HRSRC hres = FindResourceW(mod, MAKEINTRESOURCEW(res_id), MAKEINTRESOURCEW(10));
  if (!hres) return nullptr;
  DWORD sz = SizeofResource(mod, hres);
  HGLOBAL hglob = LoadResource(mod, hres);
  if (!hglob || sz == 0) return nullptr;
  const void* data = LockResource(hglob);
  if (!data) return nullptr;

  HGLOBAL copy = GlobalAlloc(GMEM_MOVEABLE, sz);
  if (!copy) return nullptr;
  void* dst = GlobalLock(copy);
  if (!dst) {
    GlobalFree(copy);
    return nullptr;
  }
  memcpy(dst, data, sz);
  GlobalUnlock(copy);

  IStream* stm = nullptr;
  if (FAILED(CreateStreamOnHGlobal(copy, TRUE, &stm)) || !stm) {
    GlobalFree(copy);
    return nullptr;
  }
  auto bmp = std::make_unique<Gdiplus::Bitmap>(stm);
  stm->Release();
  if (bmp->GetLastStatus() != Gdiplus::Ok) return nullptr;
  return bmp;
}

void ApplyDwmTheme(HWND hwnd, const Palette& pal, bool dark) {
  BOOL dark_val = dark ? TRUE : FALSE;
  DwmSetWindowAttribute(hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark_val, sizeof(dark_val));
  DWORD corner = 2; /* DWMWCP_ROUND */
  DwmSetWindowAttribute(hwnd, 33 /* DWMWA_WINDOW_CORNER_PREFERENCE */, &corner, sizeof(corner));
  COLORREF cap = pal.dwm_caption;
  DwmSetWindowAttribute(hwnd, 35 /* DWMWA_CAPTION_COLOR */, &cap, sizeof(cap));
  COLORREF brd = pal.dwm_border;
  DwmSetWindowAttribute(hwnd, 34 /* DWMWA_BORDER_COLOR */, &brd, sizeof(brd));
}

void DrawTextBox(Gdiplus::Graphics& g, const std::wstring& txt, const Gdiplus::Font& font,
                 const Gdiplus::Color& color, float x, float y, float w, float h,
                 Gdiplus::StringAlignment align = Gdiplus::StringAlignmentNear,
                 Gdiplus::StringAlignment valign = Gdiplus::StringAlignmentNear) {
  Gdiplus::SolidBrush br(color);
  Gdiplus::StringFormat fmt;
  fmt.SetAlignment(align);
  fmt.SetLineAlignment(valign);
  fmt.SetTrimming(Gdiplus::StringTrimmingEllipsisCharacter);
  Gdiplus::RectF rc(x, y, w, h);
  g.DrawString(txt.c_str(), static_cast<int>(txt.size()), &font, rc, &fmt, &br);
}

void PaintUI(HWND hwnd, AppState& st) {
  PAINTSTRUCT ps;
  HDC hdc = BeginPaint(hwnd, &ps);
  RECT cr;
  GetClientRect(hwnd, &cr);
  int W = cr.right - cr.left;
  int H = cr.bottom - cr.top;
  if (W <= 0 || H <= 0) {
    EndPaint(hwnd, &ps);
    return;
  }

  HDC mem_dc = CreateCompatibleDC(hdc);
  HBITMAP mem_bmp = CreateCompatibleBitmap(hdc, W, H);
  HGDIOBJ old_bmp = SelectObject(mem_dc, mem_bmp);

  Palette pal = MakePalette(st.dark);
  Gdiplus::Graphics g(mem_dc);
  g.SetSmoothingMode(Gdiplus::SmoothingModeHighQuality);
  g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBicubic);
  g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);

  Gdiplus::SolidBrush bg_br(pal.bg);
  g.FillRectangle(&bg_br, 0, 0, W, H);

  Gdiplus::FontFamily ff_cand(L"Segoe UI");
  const Gdiplus::FontFamily* ff = ff_cand.IsAvailable() ? &ff_cand : Gdiplus::FontFamily::GenericSansSerif();
  Gdiplus::Font f_title(ff, 16.5f, Gdiplus::FontStyleBold, Gdiplus::UnitPoint);
  Gdiplus::Font f_sub(ff, 9.5f, Gdiplus::FontStyleRegular, Gdiplus::UnitPoint);
  Gdiplus::Font f_bold(ff, 10.0f, Gdiplus::FontStyleBold, Gdiplus::UnitPoint);
  Gdiplus::Font f_body(ff, 9.5f, Gdiplus::FontStyleRegular, Gdiplus::UnitPoint);
  Gdiplus::Font f_small(ff, 8.5f, Gdiplus::FontStyleRegular, Gdiplus::UnitPoint);

  float pad = static_cast<float>(Sc(st, 24));
  float content_w = static_cast<float>(W) - pad * 2.0f;

  // Header: Logo + Title + Version pill
  float logo_sz = static_cast<float>(Sc(st, 42));
  if (st.logo_bmp) {
    g.DrawImage(st.logo_bmp.get(), pad, static_cast<float>(Sc(st, 16)), logo_sz, logo_sz);
  }
  float tx = pad + logo_sz + Sc(st, 14);
  DrawTextBox(g, L"Kodabra Reader", f_title, pal.fg, tx, static_cast<float>(Sc(st, 14)),
              content_w - logo_sz - Sc(st, 90), static_cast<float>(Sc(st, 28)));
  std::wstring sub_txt = st.uninstall_mode ? L"Remove Windows Companion" : L"Windows Companion Setup";
  DrawTextBox(g, sub_txt, f_sub, pal.mut, tx, static_cast<float>(Sc(st, 41)),
              content_w - logo_sz - Sc(st, 90), static_cast<float>(Sc(st, 20)));

  // Version pill top-right
  float ver_w = static_cast<float>(Sc(st, 56));
  float ver_h = static_cast<float>(Sc(st, 22));
  DrawRoundRect(g, W - pad - ver_w, static_cast<float>(Sc(st, 20)), ver_w, ver_h, ver_h / 2.0f,
                pal.soft, pal.card_border);
  DrawTextBox(g, L"v1.0.0", f_small, pal.mut, W - pad - ver_w, static_cast<float>(Sc(st, 20)), ver_w, ver_h,
              Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);

  // Main Card
  float card_y = static_cast<float>(Sc(st, 74));
  float card_h = static_cast<float>(H) - card_y - static_cast<float>(Sc(st, 72));
  float rad = static_cast<float>(Sc(st, 12));
  DrawRoundRect(g, pad, card_y, content_w, card_h, rad, pal.card, pal.card_border);

  st.rc_browser_btn = {};
  float cx = pad + Sc(st, 18);
  float cw = content_w - Sc(st, 36);

  if (st.phase == Phase::Ready) {
    if (st.uninstall_mode) {
      DrawTextBox(g, L"Uninstall Kodabra Reader Companion?", f_bold, pal.fg,
                  cx, card_y + Sc(st, 20), cw, static_cast<float>(Sc(st, 24)));
      DrawTextBox(g,
                  L"This will remove file associations, custom format icons, the Windows Explorer thumbnail provider, and browser launcher settings.\n\nYour browser extension and saved library inside Kodabra Reader will not be affected.",
                  f_body, pal.mut, cx, card_y + Sc(st, 52), cw, static_cast<float>(Sc(st, 96)));
    } else {
      // Browser detection row
      float row_h = static_cast<float>(Sc(st, 54));
      DrawRoundRect(g, cx, card_y + Sc(st, 16), cw, row_h, static_cast<float>(Sc(st, 9)),
                    pal.soft, pal.card_border);

      std::wstring b_name = L"Chromium Browser";
      std::wstring b_tag  = L"Auto-detect";
      if (!st.browsers.empty() && st.selected_browser < st.browsers.size()) {
        const auto& bi = st.browsers[st.selected_browser];
        b_name = bi.name;
        b_tag  = bi.has_extension ? L"Extension detected" : L"Browser detected";
      }

      DrawTextBox(g, L"Target browser", f_small, pal.mut,
                  cx + Sc(st, 12), card_y + Sc(st, 22), cw * 0.55f, static_cast<float>(Sc(st, 16)));
      DrawTextBox(g, b_name + L"  \u00B7  " + b_tag, f_bold, pal.fg,
                  cx + Sc(st, 12), card_y + Sc(st, 39), cw * 0.72f, static_cast<float>(Sc(st, 22)));

      if (st.browsers.size() > 1) {
        float sw_w = static_cast<float>(Sc(st, 88));
        float sw_h = static_cast<float>(Sc(st, 30));
        float sw_x = cx + cw - sw_w - Sc(st, 10);
        float sw_y = card_y + Sc(st, 16) + (row_h - sw_h) / 2.0f;
        Gdiplus::Color sw_fill = (st.dropdown_open || st.hover == HitId::BrowserSwitch) ? pal.acc_soft : pal.card;
        Gdiplus::Color sw_brd  = st.dropdown_open ? pal.acc : pal.card_border;
        DrawRoundRect(g, sw_x, sw_y, sw_w, sw_h, static_cast<float>(Sc(st, 7)), sw_fill, sw_brd);
        DrawTextBox(g, L"Switch", f_small, pal.fg, sw_x + Sc(st, 10), sw_y,
                    sw_w - Sc(st, 26), sw_h, Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);

        // Crisp vector chevron on right side of Switch pill
        float ch_cx = sw_x + sw_w - Sc(st, 16);
        float ch_cy = sw_y + sw_h * 0.5f;
        float ch_dx = static_cast<float>(Sc(st, 3.6f));
        float ch_dy = static_cast<float>(Sc(st, 2.2f)) * (st.dropdown_open ? -1.0f : 1.0f);
        Gdiplus::PointF chev[3] = {
          Gdiplus::PointF(ch_cx - ch_dx, ch_cy - ch_dy),
          Gdiplus::PointF(ch_cx,         ch_cy + ch_dy),
          Gdiplus::PointF(ch_cx + ch_dx, ch_cy - ch_dy),
        };
        Gdiplus::Pen chev_pen(pal.mut, static_cast<float>(Sc(st, 1.5f)));
        chev_pen.SetStartCap(Gdiplus::LineCapRound);
        chev_pen.SetEndCap(Gdiplus::LineCapRound);
        chev_pen.SetLineJoin(Gdiplus::LineJoinRound);
        g.DrawLines(&chev_pen, chev, 3);

        st.rc_browser_btn = {
          static_cast<LONG>(cx), static_cast<LONG>(card_y + Sc(st, 16)),
          static_cast<LONG>(cx + cw), static_cast<LONG>(card_y + Sc(st, 16) + row_h)
        };
      }

      // Feature summary lines inside card with vector bullet dots
      float fy = card_y + Sc(st, 84);
      const wchar_t* kItems[] = {
        L"Extension badges in Details view + large document SVG icons",
        L"Live page-1 & cover thumbnails for PDF, EPUB, and CBZ",
        L"Direct file opening into your browser with Native Messaging",
        L"Clean uninstall via Extension Settings or Windows Apps",
      };
      Gdiplus::SolidBrush dot_br(pal.acc);
      float dot_sz = static_cast<float>(Sc(st, 5));
      for (const wchar_t* line : kItems) {
        g.FillEllipse(&dot_br, cx + Sc(st, 5), fy + Sc(st, 8.0f), dot_sz, dot_sz);
        DrawTextBox(g, line, f_body, pal.fg, cx + Sc(st, 19), fy, cw - Sc(st, 22),
                    static_cast<float>(Sc(st, 22)));
        fy += static_cast<float>(Sc(st, 26));
      }

      if (st.was_installed) {
        float pill_w = cw;
        float pill_h = static_cast<float>(Sc(st, 28));
        float pill_y = card_y + card_h - pill_h - Sc(st, 14);
        FillRoundRect(g, cx, pill_y, pill_w, pill_h, static_cast<float>(Sc(st, 7)), pal.ok_bg);
        std::wstring msg = L"Currently installed" +
            (st.installed_browser.empty() ? L"" : (L" for " + st.installed_browser));
        DrawTextBox(g, msg, f_small, pal.ok_fg, cx + Sc(st, 10), pill_y, pill_w - Sc(st, 20), pill_h,
                    Gdiplus::StringAlignmentNear, Gdiplus::StringAlignmentCenter);
      }
    }
  } else {
    // Running or Finished progress view
    std::wstring heading = st.phase == Phase::Running
        ? (st.uninstall_mode ? L"Uninstalling Kodabra Reader\u2026" : L"Installing Kodabra Reader\u2026")
        : (st.op_ok
            ? (st.uninstall_mode ? L"Uninstalled cleanly" : L"Setup complete")
            : L"Setup encountered an error");
    Gdiplus::Color hcol = (st.phase == Phase::Finished && !st.op_ok) ? pal.danger : pal.fg;

    DrawTextBox(g, heading, f_title, hcol, cx, card_y + Sc(st, 28), cw, static_cast<float>(Sc(st, 30)));
    std::wstring sub;
    {
      std::lock_guard<std::mutex> lk(st.ui_mu);
      sub = st.status_msg;
    }
    DrawTextBox(g, sub, f_body, pal.mut, cx, card_y + Sc(st, 62), cw, static_cast<float>(Sc(st, 42)));

    float bar_y = card_y + Sc(st, 120);
    float bar_h = static_cast<float>(Sc(st, 10));
    FillRoundRect(g, cx, bar_y, cw, bar_h, bar_h / 2.0f, pal.track);
    float frac = std::clamp(st.anim_pct / 100.0f, 0.0f, 1.0f);
    if (frac > 0.01f) {
      Gdiplus::Color bar_col = (st.phase == Phase::Finished && !st.op_ok)
          ? pal.danger
          : (st.phase == Phase::Finished ? pal.ok_fg : pal.acc);
      FillRoundRect(g, cx, bar_y, std::max(bar_h, cw * frac), bar_h, bar_h / 2.0f, bar_col);
    }

    if (st.phase == Phase::Finished && st.op_ok && !st.uninstall_mode) {
      DrawTextBox(g,
                  L"Tip: Reload Kodabra Reader once in your browser's extensions page so the Companion status refreshes automatically.",
                  f_small, pal.mut, cx, card_y + Sc(st, 146), cw, static_cast<float>(Sc(st, 36)));
    }
  }

  // Bottom action buttons
  float btn_h = static_cast<float>(Sc(st, 34));
  float btn_y = static_cast<float>(H) - btn_h - Sc(st, 18);
  float btn_r = static_cast<float>(Sc(st, 8));

  float pri_w = static_cast<float>(Sc(st, 120));
  float pri_x = static_cast<float>(W) - pad - pri_w;
  float sec_w = static_cast<float>(Sc(st, 106));
  float sec_x = pri_x - sec_w - Sc(st, 10);

  std::wstring pri_lbl = L"Install";
  bool pri_enabled = (st.phase != Phase::Running);
  bool pri_danger = st.uninstall_mode && st.phase == Phase::Ready;
  if (st.phase == Phase::Running) {
    pri_lbl = st.uninstall_mode ? L"Removing\u2026" : L"Installing\u2026";
  } else if (st.phase == Phase::Finished) {
    pri_lbl = L"Done";
  } else if (st.uninstall_mode) {
    pri_lbl = L"Uninstall";
  } else if (st.was_installed) {
    pri_lbl = L"Reinstall";
  }

  Gdiplus::Color pri_bg = !pri_enabled
      ? pal.track
      : (pri_danger
          ? (st.hover == HitId::PrimaryBtn ? pal.danger_hover : pal.danger)
          : (st.hover == HitId::PrimaryBtn ? pal.acc_hover : pal.acc));
  Gdiplus::Color pri_fg = pri_enabled ? Gdiplus::Color(255, 255, 255, 255) : pal.mut;
  FillRoundRect(g, pri_x, btn_y, pri_w, btn_h, btn_r, pri_bg);
  DrawTextBox(g, pri_lbl, f_bold, pri_fg, pri_x, btn_y, pri_w, btn_h,
              Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);
  st.rc_primary = {
    static_cast<LONG>(pri_x), static_cast<LONG>(btn_y),
    static_cast<LONG>(pri_x + pri_w), static_cast<LONG>(btn_y + btn_h)
  };

  st.rc_secondary = {};
  if (st.phase == Phase::Ready) {
    bool show_uninstall_sec = !st.uninstall_mode && st.was_installed;
    std::wstring sec_lbl = show_uninstall_sec ? L"Uninstall" : L"Cancel";
    Gdiplus::Color sec_fg = show_uninstall_sec ? pal.danger : pal.fg;
    Gdiplus::Color sec_bg = (st.hover == HitId::SecondaryBtn) ? pal.soft : pal.card;
    DrawRoundRect(g, sec_x, btn_y, sec_w, btn_h, btn_r, sec_bg, pal.card_border);
    DrawTextBox(g, sec_lbl, f_bold, sec_fg, sec_x, btn_y, sec_w, btn_h,
                Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);
    st.rc_secondary = {
      static_cast<LONG>(sec_x), static_cast<LONG>(btn_y),
      static_cast<LONG>(sec_x + sec_w), static_cast<LONG>(btn_y + btn_h)
    };
  }

  // Modern elevated Fluent browser dropdown popover
  st.rc_dropdown = {};
  st.rc_dropdown_items.clear();
  if (st.dropdown_open && st.phase == Phase::Ready && !st.uninstall_mode && st.browsers.size() > 1) {
    float item_h = static_cast<float>(Sc(st, 36));
    float d_pad  = static_cast<float>(Sc(st, 6));
    float dd_w   = cw;
    float dd_h   = d_pad * 2.0f + item_h * static_cast<float>(st.browsers.size());
    float dd_x   = cx;
    float dd_y   = card_y + Sc(st, 16) + Sc(st, 54) + Sc(st, 6);
    float dd_r   = static_cast<float>(Sc(st, 10));

    FillRoundRect(g, dd_x + Sc(st, 2), dd_y + Sc(st, 4), dd_w, dd_h, dd_r, Gdiplus::Color(44, 0, 0, 0));
    FillRoundRect(g, dd_x + Sc(st, 1), dd_y + Sc(st, 2), dd_w, dd_h, dd_r, Gdiplus::Color(28, 0, 0, 0));

    Gdiplus::Color dd_bg = st.dark ? Gdiplus::Color(255, 44, 44, 50) : pal.card;
    DrawRoundRect(g, dd_x, dd_y, dd_w, dd_h, dd_r, dd_bg, pal.card_border, 1.2f);
    st.rc_dropdown = {
      static_cast<LONG>(dd_x), static_cast<LONG>(dd_y),
      static_cast<LONG>(dd_x + dd_w), static_cast<LONG>(dd_y + dd_h)
    };

    for (size_t i = 0; i < st.browsers.size(); ++i) {
      float iy = dd_y + d_pad + item_h * static_cast<float>(i);
      float ix = dd_x + d_pad;
      float iw = dd_w - d_pad * 2.0f;
      bool sel = (i == st.selected_browser);
      bool hov = (static_cast<int>(i) == st.dropdown_hover);
      if (hov || sel) {
        Gdiplus::Color rfill = hov ? pal.soft : pal.acc_soft;
        FillRoundRect(g, ix, iy + Sc(st, 1), iw, item_h - Sc(st, 2), static_cast<float>(Sc(st, 7)), rfill);
      }

      if (sel) {
        Gdiplus::Color chk_col = pal.acc;
        Gdiplus::Pen chk_pen(chk_col, static_cast<float>(Sc(st, 1.8f)));
        chk_pen.SetStartCap(Gdiplus::LineCapRound);
        chk_pen.SetEndCap(Gdiplus::LineCapRound);
        chk_pen.SetLineJoin(Gdiplus::LineJoinRound);
        float mx = ix + Sc(st, 12);
        float my = iy + item_h * 0.5f;
        Gdiplus::PointF pts[3] = {
          Gdiplus::PointF(mx,              my),
          Gdiplus::PointF(mx + Sc(st, 3.2f), my + Sc(st, 3.2f)),
          Gdiplus::PointF(mx + Sc(st, 9.0f), my - Sc(st, 3.5f)),
        };
        g.DrawLines(&chk_pen, pts, 3);
      }

      const auto& bi = st.browsers[i];
      DrawTextBox(g, bi.name, sel ? f_bold : f_body, pal.fg,
                  ix + Sc(st, 28), iy, iw - Sc(st, 148), item_h,
                  Gdiplus::StringAlignmentNear, Gdiplus::StringAlignmentCenter);

      if (bi.has_extension) {
        float bw = static_cast<float>(Sc(st, 118));
        float bh = static_cast<float>(Sc(st, 22));
        float bx = ix + iw - bw - Sc(st, 8);
        float by = iy + (item_h - bh) / 2.0f;
        FillRoundRect(g, bx, by, bw, bh, bh / 2.0f, pal.ok_bg);
        DrawTextBox(g, L"Extension detected", f_small, pal.ok_fg, bx, by, bw, bh,
                    Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);
      }

      st.rc_dropdown_items.push_back({
        static_cast<LONG>(ix), static_cast<LONG>(iy),
        static_cast<LONG>(ix + iw), static_cast<LONG>(iy + item_h)
      });
    }
  }

  BitBlt(hdc, 0, 0, W, H, mem_dc, 0, 0, SRCCOPY);
  SelectObject(mem_dc, old_bmp);
  DeleteObject(mem_bmp);
  DeleteDC(mem_dc);
  EndPaint(hwnd, &ps);
}

void StartOperation(HWND hwnd, AppState* st, bool do_uninstall) {
  st->phase = Phase::Running;
  st->target_pct = 5;
  st->anim_pct = 5.0f;
  {
    std::lock_guard<std::mutex> lk(st->ui_mu);
    st->status_msg = do_uninstall ? L"Starting uninstall\u2026" : L"Starting installation\u2026";
  }
  SetTimer(hwnd, kAnimTimerId, 16, nullptr);
  InvalidateRect(hwnd, nullptr, FALSE);

  BrowserInfo chosen;
  bool has_chosen = false;
  if (!st->browsers.empty() && st->selected_browser < st->browsers.size()) {
    chosen = st->browsers[st->selected_browser];
    has_chosen = true;
  }
  std::wstring ext_ov = st->ext_id_arg;

  std::thread([hwnd, st, do_uninstall, chosen, has_chosen, ext_ov]() {
    auto cb = [hwnd, st](int pct, const std::wstring& msg) {
      {
        std::lock_guard<std::mutex> lk(st->ui_mu);
        st->status_msg = msg;
      }
      PostMessageW(hwnd, WM_APP_PROGRESS, static_cast<WPARAM>(pct), 0);
    };
    OperationResult res = do_uninstall
        ? UninstallCompanion(cb)
        : InstallCompanion(has_chosen ? &chosen : nullptr, ext_ov, cb);
    {
      std::lock_guard<std::mutex> lk(st->ui_mu);
      st->status_msg = res.message;
    }
    PostMessageW(hwnd, WM_APP_DONE, res.ok ? 1 : 0, do_uninstall ? 1 : 0);
  }).detach();
}

LRESULT CALLBACK SetupWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  auto* st = reinterpret_cast<AppState*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  switch (msg) {
    case WM_CREATE: {
      auto* cs = reinterpret_cast<CREATESTRUCTW*>(lParam);
      st = reinterpret_cast<AppState*>(cs->lpCreateParams);
      SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(st));
      st->hwnd = hwnd;
      st->dpi = GetDpiForWindow(hwnd);
      ApplyDwmTheme(hwnd, MakePalette(st->dark), st->dark);
      return 0;
    }
    case WM_SETTINGCHANGE: {
      if (st) {
        st->dark = IsWindowsDarkMode();
        ApplyDwmTheme(hwnd, MakePalette(st->dark), st->dark);
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_PAINT:
      if (st) PaintUI(hwnd, *st);
      return 0;
    case WM_MOUSEMOVE: {
      if (!st) break;
      if (!st->tracking_mouse) {
        TRACKMOUSEEVENT tme{ sizeof(tme), TME_LEAVE, hwnd, 0 };
        TrackMouseEvent(&tme);
        st->tracking_mouse = true;
      }
      int x = static_cast<short>(LOWORD(lParam));
      int y = static_cast<short>(HIWORD(lParam));
      HitId next = HitId::None;
      int next_dd_hover = -1;

      if (st->dropdown_open) {
        for (size_t i = 0; i < st->rc_dropdown_items.size(); ++i) {
          if (PtInRc(st->rc_dropdown_items[i], x, y)) {
            next = HitId::DropdownItem;
            next_dd_hover = static_cast<int>(i);
            break;
          }
        }
        if (next == HitId::None && PtInRc(st->rc_browser_btn, x, y)) {
          next = HitId::BrowserSwitch;
        }
      } else {
        if (PtInRc(st->rc_primary, x, y)) next = HitId::PrimaryBtn;
        else if (PtInRc(st->rc_secondary, x, y)) next = HitId::SecondaryBtn;
        else if (PtInRc(st->rc_browser_btn, x, y)) next = HitId::BrowserSwitch;
      }

      if (next != st->hover || next_dd_hover != st->dropdown_hover) {
        st->hover = next;
        st->dropdown_hover = next_dd_hover;
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      SetCursor(LoadCursorW(nullptr, next == HitId::None ? IDC_ARROW : IDC_HAND));
      return 0;
    }
    case WM_MOUSELEAVE: {
      if (st) {
        st->tracking_mouse = false;
        if (st->hover != HitId::None || st->dropdown_hover != -1) {
          st->hover = HitId::None;
          st->dropdown_hover = -1;
          InvalidateRect(hwnd, nullptr, FALSE);
        }
      }
      return 0;
    }
    case WM_LBUTTONDOWN: {
      if (!st) break;
      int x = static_cast<short>(LOWORD(lParam));
      int y = static_cast<short>(HIWORD(lParam));
      st->pressed = HitId::None;
      if (st->dropdown_open) {
        for (size_t i = 0; i < st->rc_dropdown_items.size(); ++i) {
          if (PtInRc(st->rc_dropdown_items[i], x, y)) {
            st->pressed = HitId::DropdownItem;
            st->dropdown_hover = static_cast<int>(i);
            return 0;
          }
        }
        if (PtInRc(st->rc_browser_btn, x, y)) {
          st->pressed = HitId::BrowserSwitch;
          return 0;
        }
        if (!PtInRc(st->rc_dropdown, x, y)) {
          st->dropdown_open = false;
          st->dropdown_hover = -1;
          InvalidateRect(hwnd, nullptr, FALSE);
        }
        return 0;
      }
      if (PtInRc(st->rc_primary, x, y)) st->pressed = HitId::PrimaryBtn;
      else if (PtInRc(st->rc_secondary, x, y)) st->pressed = HitId::SecondaryBtn;
      else if (PtInRc(st->rc_browser_btn, x, y)) st->pressed = HitId::BrowserSwitch;
      return 0;
    }
    case WM_LBUTTONUP: {
      if (!st) break;
      int x = static_cast<short>(LOWORD(lParam));
      int y = static_cast<short>(HIWORD(lParam));
      HitId hit = HitId::None;
      int clicked_dd = -1;

      if (st->dropdown_open) {
        for (size_t i = 0; i < st->rc_dropdown_items.size(); ++i) {
          if (PtInRc(st->rc_dropdown_items[i], x, y)) {
            hit = HitId::DropdownItem;
            clicked_dd = static_cast<int>(i);
            break;
          }
        }
        if (hit == HitId::None && PtInRc(st->rc_browser_btn, x, y)) {
          hit = HitId::BrowserSwitch;
        }
      } else {
        if (PtInRc(st->rc_primary, x, y)) hit = HitId::PrimaryBtn;
        else if (PtInRc(st->rc_secondary, x, y)) hit = HitId::SecondaryBtn;
        else if (PtInRc(st->rc_browser_btn, x, y)) hit = HitId::BrowserSwitch;
      }

      if (hit != HitId::None && hit == st->pressed) {
        if (hit == HitId::DropdownItem && clicked_dd >= 0 &&
            static_cast<size_t>(clicked_dd) < st->browsers.size()) {
          st->selected_browser = static_cast<size_t>(clicked_dd);
          st->dropdown_open = false;
          st->dropdown_hover = -1;
          InvalidateRect(hwnd, nullptr, FALSE);
        } else if (hit == HitId::BrowserSwitch && st->phase == Phase::Ready && st->browsers.size() > 1) {
          st->dropdown_open = !st->dropdown_open;
          st->dropdown_hover = -1;
          InvalidateRect(hwnd, nullptr, FALSE);
        } else if (hit == HitId::PrimaryBtn) {
          st->dropdown_open = false;
          if (st->phase == Phase::Ready) {
            StartOperation(hwnd, st, st->uninstall_mode);
          } else if (st->phase == Phase::Finished) {
            DestroyWindow(hwnd);
          }
        } else if (hit == HitId::SecondaryBtn && st->phase == Phase::Ready) {
          st->dropdown_open = false;
          if (!st->uninstall_mode && st->was_installed) {
            st->uninstall_mode = true;
            InvalidateRect(hwnd, nullptr, FALSE);
          } else {
            DestroyWindow(hwnd);
          }
        }
      }
      st->pressed = HitId::None;
      return 0;
    }
    case WM_KEYDOWN: {
      if (!st) break;
      if (wParam == VK_ESCAPE) {
        if (st->dropdown_open) {
          st->dropdown_open = false;
          st->dropdown_hover = -1;
          InvalidateRect(hwnd, nullptr, FALSE);
        } else if (st->phase != Phase::Running) {
          DestroyWindow(hwnd);
        }
      } else if (wParam == VK_RETURN && !st->dropdown_open) {
        if (st->phase == Phase::Ready) StartOperation(hwnd, st, st->uninstall_mode);
        else if (st->phase == Phase::Finished) DestroyWindow(hwnd);
      }
      return 0;
    }
    case WM_APP_PROGRESS: {
      if (st) {
        st->target_pct = static_cast<int>(wParam);
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    }
    case WM_APP_DONE: {
      if (st) {
        st->phase = Phase::Finished;
        st->op_ok = (wParam != 0);
        st->target_pct = 100;
        st->uninstall_mode = (lParam != 0);
        st->was_installed = IsCompanionInstalled();
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    }
    case WM_TIMER: {
      if (st && wParam == kAnimTimerId) {
        float diff = static_cast<float>(st->target_pct) - st->anim_pct;
        if (std::fabs(diff) < 0.4f) {
          st->anim_pct = static_cast<float>(st->target_pct);
          if (st->phase == Phase::Finished) KillTimer(hwnd, kAnimTimerId);
        } else {
          st->anim_pct += diff * 0.22f;
        }
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    }
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

}  // namespace

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, PWSTR, int nCmdShow) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  bool flag_install = false;
  bool flag_uninstall = false;
  bool flag_silent = false;
  std::wstring ext_id_arg;
  std::wstring browser_arg;

  if (argv) {
    for (int i = 1; i < argc; ++i) {
      std::wstring a = argv[i];
      if (a == L"--install" || a == L"/install") flag_install = true;
      else if (a == L"--uninstall" || a == L"/uninstall") flag_uninstall = true;
      else if (a == L"--silent" || a == L"/silent" || a == L"/S" || a == L"--quiet") flag_silent = true;
      else if ((a == L"--ext-id" || a == L"-ext-id") && i + 1 < argc) ext_id_arg = argv[++i];
      else if ((a == L"--browser" || a == L"-browser") && i + 1 < argc) browser_arg = argv[++i];
    }
    LocalFree(argv);
  }

  if (flag_silent) {
    if (flag_uninstall) {
      OperationResult r = UninstallCompanion(nullptr);
      return r.ok ? 0 : 1;
    }
    (void)flag_install;
    auto browsers = DetectInstalledBrowsers(ext_id_arg, browser_arg);
    const BrowserInfo* chosen = browsers.empty() ? nullptr : &browsers[0];
    OperationResult r = InstallCompanion(chosen, ext_id_arg, nullptr);
    return r.ok ? 0 : 1;
  }

  Gdiplus::GdiplusStartupInput gp_in;
  ULONG_PTR gp_token = 0;
  Gdiplus::GdiplusStartup(&gp_token, &gp_in, nullptr);

  AppState st;
  st.dark = IsWindowsDarkMode();
  st.uninstall_mode = flag_uninstall;
  st.was_installed = IsCompanionInstalled();
  st.installed_browser = ReadInstalledBrowserName();
  st.ext_id_arg = ext_id_arg;
  st.browser_arg = browser_arg;
  st.browsers = DetectInstalledBrowsers(ext_id_arg, browser_arg);
  st.logo_bmp = LoadEmbeddedPngBitmap(IDR_ICON128_PNG);

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.hInstance = hInst;
  wc.lpfnWndProc = SetupWndProc;
  wc.lpszClassName = kWndClass;
  wc.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(IDI_APP_ICON));
  wc.hIconSm = LoadIconW(hInst, MAKEINTRESOURCEW(IDI_APP_ICON));
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  RegisterClassExW(&wc);

  UINT sys_dpi = GetDpiForSystem();
  float scale = static_cast<float>(sys_dpi) / 96.0f;
  int req_cw = static_cast<int>(std::lround(520.0f * scale));
  int req_ch = static_cast<int>(std::lround(405.0f * scale));
  DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
  RECT wr{ 0, 0, req_cw, req_ch };
  AdjustWindowRectExForDpi(&wr, style, FALSE, 0, sys_dpi);
  int win_w = wr.right - wr.left;
  int win_h = wr.bottom - wr.top;

  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int pos_x = work.left + ((work.right - work.left) - win_w) / 2;
  int pos_y = work.top + ((work.bottom - work.top) - win_h) / 2;

  HWND hwnd = CreateWindowExW(
      0, kWndClass, L"Kodabra Reader Setup", style,
      pos_x, pos_y, win_w, win_h, nullptr, nullptr, hInst, &st);

  if (hwnd) {
    ShowWindow(hwnd, nCmdShow);
    UpdateWindow(hwnd);
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
  }

  st.logo_bmp.reset();
  Gdiplus::GdiplusShutdown(gp_token);
  return 0;
}
