#![windows_subsystem = "windows"]

mod clipboard;
use std::env;
use std::ffi::c_void;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/* ---------------- URL & Path Helpers ---------------- */

fn push_pct_encoded(out: &mut String, byte: u8) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    out.push('%');
    out.push(HEX[(byte >> 4) as usize] as char);
    out.push(HEX[(byte & 0x0f) as usize] as char);
}

pub fn path_to_file_url(path: &str) -> String {
    let mut trimmed = path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.to_ascii_lowercase().starts_with("file://") {
        return trimmed.to_string();
    }

    let unc_storage;
    if let Some(unc) = trimmed.strip_prefix(r"\\?\UNC\") {
        unc_storage = format!(r"\\{}", unc);
        trimmed = &unc_storage;
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        trimmed = rest;
    }

    let normalized = trimmed.replace('\\', "/");
    let mut out = String::with_capacity(normalized.len() + 16);

    let rest = if let Some(unc) = normalized.strip_prefix("//") {
        out.push_str("file://");
        unc
    } else if normalized.len() >= 2
        && normalized.as_bytes()[0].is_ascii_alphabetic()
        && normalized.as_bytes()[1] == b':'
    {
        out.push_str("file:///");
        out.push(normalized.as_bytes()[0].to_ascii_uppercase() as char);
        out.push(':');
        &normalized[2..]
    } else if normalized.starts_with('/') {
        out.push_str("file://");
        normalized.as_str()
    } else {
        out.push_str("file:///");
        normalized.as_str()
    };

    for b in rest.as_bytes() {
        let ch = *b;
        let safe = ch.is_ascii_alphanumeric()
            || matches!(
                ch,
                b'/' | b'-'
                    | b'_'
                    | b'.'
                    | b'~'
                    | b'!'
                    | b'$'
                    | b'&'
                    | b'\''
                    | b'('
                    | b')'
                    | b'*'
                    | b'+'
                    | b','
                    | b';'
                    | b'='
                    | b':'
                    | b'@'
            );
        if safe {
            out.push(ch as char);
        } else {
            push_pct_encoded(&mut out, ch);
        }
    }
    out
}

pub fn encode_query_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        let ch = *b;
        let safe = ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(ch as char);
        } else {
            push_pct_encoded(&mut out, ch);
        }
    }
    out
}

pub fn encode_path_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        let ch = *b;
        let safe = ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(ch as char);
        } else {
            push_pct_encoded(&mut out, ch);
        }
    }
    out
}

fn percent_decode_bytes(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)? as u8;
            let lo = (bytes[i + 2] as char).to_digit(16)? as u8;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    Some(out)
}

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn is_markdown_path(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "md" | "markdown" | "mdown" | "mkd" | "mkdn")
}

fn content_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "epub" => "application/epub+zip",
        "cbz" | "zip" => "application/zip",
        "cbr" => "application/vnd.comicbook-rar",
        "cb7" => "application/x-7z-compressed",
        "mobi" | "prc" | "azw" => "application/x-mobipocket-ebook",
        "fb2" => "application/xml; charset=utf-8",
        "md" | "markdown" | "mdown" | "mkd" | "mkdn" => "text/markdown; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" | "jpe" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/* ---------------- Config & Registration Discovery ---------------- */

#[derive(Default, Clone)]
struct Config {
    browser_name: Option<String>,
    browser_path: Option<String>,
    extension_id: Option<String>,
    msix_http_progid: Option<String>,
    msix_aumid: Option<String>,
}

fn reader_theme_path() -> Option<PathBuf> {
    env::var_os("LOCALAPPDATA").map(|local| PathBuf::from(local).join("KodabraReader").join("reader-theme"))
}

fn valid_reader_theme(theme: &str) -> bool {
    matches!(theme, "light" | "sepia" | "parchment" | "dark" | "black")
}

fn read_reader_theme() -> String {
    reader_theme_path()
        .and_then(|path| fs::read_to_string(path).ok())
        .filter(|theme| valid_reader_theme(theme))
        .unwrap_or_else(|| "light".to_string())
}

fn save_reader_theme(req_json: &str) -> bool {
    let Some(theme) = extract_json_string_field(req_json, "theme") else {
        return false;
    };
    let Some(path) = reader_theme_path().filter(|_| valid_reader_theme(&theme)) else {
        return false;
    };
    let staging = path.with_extension(format!("{}.tmp", std::process::id()));
    let saved = fs::write(&staging, theme).and_then(|()| fs::rename(&staging, &path)).is_ok();
    if !saved {
        let _ = fs::remove_file(&staging);
    }
    saved
}

fn read_config() -> Config {
    let mut cfg = Config::default();
    let Ok(local) = env::var("LOCALAPPDATA") else {
        return cfg;
    };
    let path = Path::new(&local).join("KodabraReader").join("config.ini");
    let Ok(text) = fs::read_to_string(path) else {
        return cfg;
    };
    for line in text.trim_start_matches('\u{FEFF}').lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}').to_ascii_lowercase();
            let val = v.trim().trim_matches('"').to_string();
            if val.is_empty() {
                continue;
            }
            match key.as_str() {
                "browser_name" => cfg.browser_name = Some(val),
                "browser_path" => cfg.browser_path = Some(val),
                "dia_path" => {
                    if cfg.browser_path.is_none() {
                        cfg.browser_path = Some(val);
                    }
                }
                "extension_id" => cfg.extension_id = Some(val),
                "msix_http_progid" => cfg.msix_http_progid = Some(val),
                "dia_http_progid" => {
                    if cfg.msix_http_progid.is_none() {
                        cfg.msix_http_progid = Some(val);
                    }
                }
                "msix_aumid" => cfg.msix_aumid = Some(val),
                "dia_aumid" => {
                    if cfg.msix_aumid.is_none() {
                        cfg.msix_aumid = Some(val);
                    }
                }
                _ => {}
            }
        }
    }
    cfg
}

fn resolve_browser_exe(cfg_path: Option<&str>) -> Option<PathBuf> {
    if let Some(p) = cfg_path {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }

    let mut candidates = Vec::new();
    if let Ok(local) = env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&local).join("Microsoft").join("WindowsApps").join("Dia.exe"));
        candidates.push(PathBuf::from(&local).join("Programs").join("Dia").join("Application").join("dia.exe"));
        candidates.push(PathBuf::from(&local).join("Dia").join("Application").join("dia.exe"));
        candidates.push(PathBuf::from(&local).join("Google").join("Chrome").join("Application").join("chrome.exe"));
        candidates.push(PathBuf::from(&local).join("Microsoft").join("Edge").join("Application").join("msedge.exe"));
        candidates.push(PathBuf::from(&local).join("BraveSoftware").join("Brave-Browser").join("Application").join("brave.exe"));
        candidates.push(PathBuf::from(&local).join("Vivaldi").join("Application").join("vivaldi.exe"));
        candidates.push(PathBuf::from(&local).join("Programs").join("Opera").join("opera.exe"));
        candidates.push(PathBuf::from(&local).join("Programs").join("Opera GX").join("opera.exe"));
    }
    if let Ok(pf) = env::var("ProgramFiles") {
        candidates.push(PathBuf::from(&pf).join("Dia").join("Application").join("dia.exe"));
        candidates.push(PathBuf::from(&pf).join("Google").join("Chrome").join("Application").join("chrome.exe"));
        candidates.push(PathBuf::from(&pf).join("Microsoft").join("Edge").join("Application").join("msedge.exe"));
        candidates.push(PathBuf::from(&pf).join("BraveSoftware").join("Brave-Browser").join("Application").join("brave.exe"));
    }
    if let Ok(pf86) = env::var("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(&pf86).join("Google").join("Chrome").join("Application").join("chrome.exe"));
        candidates.push(PathBuf::from(&pf86).join("Microsoft").join("Edge").join("Application").join("msedge.exe"));
        candidates.push(PathBuf::from(&pf86).join("BraveSoftware").join("Brave-Browser").join("Application").join("brave.exe"));
    }

    candidates.into_iter().find(|p| p.is_file())
}

/* ---------------- Win32 FFI for Registry + MSIX Protocol Activation ---------------- */

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn from_wide_buf(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

const CLSID_APPLICATION_ACTIVATION_MANAGER: Guid = Guid {
    data1: 0x45BA127D,
    data2: 0x10A8,
    data3: 0x46EA,
    data4: [0x8A, 0xB7, 0x56, 0xEA, 0x90, 0x78, 0x94, 0x3C],
};
const IID_IAPPLICATION_ACTIVATION_MANAGER: Guid = Guid {
    data1: 0x2E941141,
    data2: 0x7F97,
    data3: 0x4756,
    data4: [0xBA, 0x1D, 0x9D, 0xEC, 0xDE, 0x89, 0x4A, 0x3D],
};
const IID_ISHELL_ITEM: Guid = Guid {
    data1: 0x43826D1E,
    data2: 0xE718,
    data3: 0x42EE,
    data4: [0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE],
};
const IID_ISHELL_ITEM_ARRAY: Guid = Guid {
    data1: 0xB63EA76D,
    data2: 0x1F85,
    data3: 0x456F,
    data4: [0xA1, 0x9C, 0x48, 0x15, 0x9E, 0xFA, 0x85, 0x8B],
};

#[repr(C)]
struct ShellExecuteInfoW {
    cb_size: u32,
    f_mask: u32,
    hwnd: *mut c_void,
    lp_verb: *const u16,
    lp_file: *const u16,
    lp_parameters: *const u16,
    lp_directory: *const u16,
    n_show: i32,
    h_inst_app: *mut c_void,
    lp_id_list: *mut c_void,
    lp_class: *const u16,
    hkey_class: *mut c_void,
    dw_hot_key: u32,
    h_icon_or_monitor: *mut c_void,
    h_process: *mut c_void,
}

#[repr(C)]
struct IUnknownVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
struct IApplicationActivationManagerVtbl {
    unknown: IUnknownVtbl,
    activate_application: unsafe extern "system" fn(*mut c_void, *const u16, *const u16, u32, *mut u32) -> i32,
    activate_for_file: unsafe extern "system" fn(*mut c_void, *const u16, *mut c_void, *const u16, *mut u32) -> i32,
    activate_for_protocol: unsafe extern "system" fn(*mut c_void, *const u16, *mut c_void, *mut u32) -> i32,
}

#[repr(C)]
struct ComObject {
    vtbl: *const IUnknownVtbl,
}

#[repr(C)]
struct ActivationManagerObject {
    vtbl: *const IApplicationActivationManagerVtbl,
}

const HKEY_CURRENT_USER: *mut c_void = (0x8000_0001u32 as i32) as isize as *mut c_void;
const KEY_READ: u32 = 0x0002_0019;
const REG_SZ: u32 = 1;
const REG_EXPAND_SZ: u32 = 2;

const SEE_MASK_CLASSNAME: u32 = 0x0000_0001;
const SEE_MASK_NOASYNC: u32 = 0x0000_0100;
const SEE_MASK_FLAG_NO_UI: u32 = 0x0000_0400;
const SW_SHOWNORMAL: i32 = 1;

const COINIT_APARTMENTTHREADED: u32 = 0x2;
const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
const CLSCTX_ALL: u32 = 0x17;
const RPC_E_CHANGED_MODE: i32 = 0x8001_0106u32 as i32;

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteExW(p_exec_info: *mut ShellExecuteInfoW) -> i32;
    fn SHCreateItemFromParsingName(
        psz_path: *const u16,
        pbc: *mut c_void,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> i32;
    fn SHCreateShellItemArrayFromShellItem(
        psi: *mut c_void,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> i32;
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(
        rclsid: *const Guid,
        p_unk_outer: *mut c_void,
        dw_cls_context: u32,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> i32;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegOpenKeyExW(
        h_key: *mut c_void,
        lp_sub_key: *const u16,
        ul_options: u32,
        sam_desired: u32,
        phk_result: *mut *mut c_void,
    ) -> i32;
    fn RegEnumKeyExW(
        h_key: *mut c_void,
        dw_index: u32,
        lp_name: *mut u16,
        lpcch_name: *mut u32,
        lp_reserved: *mut u32,
        lp_class: *mut u16,
        lpcch_class: *mut u32,
        lpft_last_write_time: *mut c_void,
    ) -> i32;
    fn RegQueryValueExW(
        h_key: *mut c_void,
        lp_value_name: *const u16,
        lp_reserved: *mut u32,
        lp_type: *mut u32,
        lp_data: *mut u8,
        lpcb_data: *mut u32,
    ) -> i32;
    fn RegCloseKey(h_key: *mut c_void) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn CloseHandle(h_object: *mut c_void) -> i32;
    fn GetCurrentProcessId() -> u32;
}

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(
        hwnd: *mut c_void,
        lp_text: *const u16,
        lp_caption: *const u16,
        u_type: u32,
    ) -> i32;
}

fn show_warning_dialog(title: &str, msg: &str) {
    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONWARNING: u32 = 0x0000_0030;
    let w_title = to_wide(title);
    let w_msg = to_wide(msg);
    unsafe {
        MessageBoxW(
            null_mut(),
            w_msg.as_ptr(),
            w_title.as_ptr(),
            MB_OK | MB_ICONWARNING,
        );
    }
}

fn reg_read_hkcu_sz(subkey: &str, value_name: &str) -> Option<String> {
    let w_sub = to_wide(subkey);
    let w_val = to_wide(value_name);
    let mut hkey: *mut c_void = null_mut();
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, w_sub.as_ptr(), 0, KEY_READ, &mut hkey) };
    if status != 0 || hkey.is_null() {
        return None;
    }

    let mut reg_type: u32 = 0;
    let mut byte_len: u32 = 0;
    let q1 = unsafe {
        RegQueryValueExW(
            hkey,
            w_val.as_ptr(),
            null_mut(),
            &mut reg_type,
            null_mut(),
            &mut byte_len,
        )
    };
    if q1 != 0 || byte_len == 0 || (reg_type != REG_SZ && reg_type != REG_EXPAND_SZ) {
        unsafe { RegCloseKey(hkey) };
        return None;
    }

    let word_len = (byte_len as usize + 1) / 2 + 1;
    let mut buf = vec![0u16; word_len];
    let mut actual_bytes = (buf.len() * 2) as u32;
    let q2 = unsafe {
        RegQueryValueExW(
            hkey,
            w_val.as_ptr(),
            null_mut(),
            &mut reg_type,
            buf.as_mut_ptr() as *mut u8,
            &mut actual_bytes,
        )
    };
    unsafe { RegCloseKey(hkey) };
    if q2 != 0 {
        return None;
    }
    let val = from_wide_buf(&buf);
    if val.is_empty() { None } else { Some(val) }
}

fn discover_dia_registration() -> (Option<String>, Option<String>) {
    let base = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    let w_base = to_wide(base);
    let mut h_base: *mut c_void = null_mut();
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, w_base.as_ptr(), 0, KEY_READ, &mut h_base) };
    if status != 0 || h_base.is_null() {
        return (None, None);
    }

    let mut found_progid = None;
    let mut found_aumid = None;
    let mut idx = 0u32;
    loop {
        let mut name_buf = vec![0u16; 512];
        let mut name_len = name_buf.len() as u32;
        let er = unsafe {
            RegEnumKeyExW(
                h_base,
                idx,
                name_buf.as_mut_ptr(),
                &mut name_len,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            )
        };
        if er != 0 {
            break;
        }
        idx += 1;
        let sub_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
        if !sub_name.starts_with("TheBrowserCompany.Dia_") {
            continue;
        }
        let url_assoc = format!(r"{}\{}\Dia\Capabilities\URLAssociations", base, sub_name);
        if let Some(progid) = reg_read_hkcu_sz(&url_assoc, "http") {
            let open_key = format!(r"Software\Classes\{}\Shell\open", progid);
            let aumid = reg_read_hkcu_sz(&open_key, "AppUserModelID");
            found_progid = Some(progid);
            found_aumid = aumid;
            break;
        }
    }

    unsafe { RegCloseKey(h_base) };
    (found_progid, found_aumid)
}

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn init_sta() -> Self {
        let hr = unsafe { CoInitializeEx(null_mut(), COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
        let should_uninit = hr == 0 || hr == 1; // S_OK or S_FALSE
        let _ = RPC_E_CHANGED_MODE;
        Self { should_uninit }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

fn activate_via_shell_execute_class(url: &str, progid: &str) -> bool {
    let _com = ComGuard::init_sta();
    let w_verb = to_wide("open");
    let w_file = to_wide(url);
    let w_class = to_wide(progid);

    let mut sei = ShellExecuteInfoW {
        cb_size: std::mem::size_of::<ShellExecuteInfoW>() as u32,
        f_mask: SEE_MASK_CLASSNAME | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        hwnd: null_mut(),
        lp_verb: w_verb.as_ptr(),
        lp_file: w_file.as_ptr(),
        lp_parameters: null(),
        lp_directory: null(),
        n_show: SW_SHOWNORMAL,
        h_inst_app: null_mut(),
        lp_id_list: null_mut(),
        lp_class: w_class.as_ptr(),
        hkey_class: null_mut(),
        dw_hot_key: 0,
        h_icon_or_monitor: null_mut(),
        h_process: null_mut(),
    };

    let ok = unsafe { ShellExecuteExW(&mut sei) } != 0;
    if !sei.h_process.is_null() {
        unsafe { CloseHandle(sei.h_process) };
    }
    ok
}

fn activate_via_app_activation_manager(url: &str, aumid: &str) -> bool {
    let _com = ComGuard::init_sta();
    let w_url = to_wide(url);
    let w_aumid = to_wide(aumid);

    let mut item: *mut c_void = null_mut();
    let hr_item = unsafe { SHCreateItemFromParsingName(w_url.as_ptr(), null_mut(), &IID_ISHELL_ITEM, &mut item) };
    if hr_item < 0 || item.is_null() {
        return false;
    }

    let mut item_array: *mut c_void = null_mut();
    let hr_arr = unsafe { SHCreateShellItemArrayFromShellItem(item, &IID_ISHELL_ITEM_ARRAY, &mut item_array) };
    unsafe {
        let obj = item as *mut ComObject;
        ((*(*obj).vtbl).release)(item);
    }
    if hr_arr < 0 || item_array.is_null() {
        return false;
    }

    let mut mgr_raw: *mut c_void = null_mut();
    let hr_cocreate = unsafe {
        CoCreateInstance(
            &CLSID_APPLICATION_ACTIVATION_MANAGER,
            null_mut(),
            CLSCTX_ALL,
            &IID_IAPPLICATION_ACTIVATION_MANAGER,
            &mut mgr_raw,
        )
    };
    if hr_cocreate < 0 || mgr_raw.is_null() {
        unsafe {
            let arr_obj = item_array as *mut ComObject;
            ((*(*arr_obj).vtbl).release)(item_array);
        }
        return false;
    }

    let mut pid: u32 = 0;
    let hr_act = unsafe {
        let mgr = mgr_raw as *mut ActivationManagerObject;
        ((*(*mgr).vtbl).activate_for_protocol)(mgr_raw, w_aumid.as_ptr(), item_array, &mut pid)
    };

    unsafe {
        let mgr = mgr_raw as *mut ActivationManagerObject;
        ((*(*mgr).vtbl).unknown.release)(mgr_raw);
        let arr_obj = item_array as *mut ComObject;
        ((*(*arr_obj).vtbl).release)(item_array);
    }

    hr_act >= 0
}

fn activate_url_in_dia_or_browser(url: &str, cfg: &Config) -> &'static str {
    let has_msix = cfg.msix_http_progid.is_some() || cfg.msix_aumid.is_some();
    let looks_msix_path = cfg
        .browser_path
        .as_deref()
        .map(|p| {
            let low = p.to_ascii_lowercase();
            low.contains("\\windowsapps\\") || low.ends_with("\\dia.exe") || low.ends_with("\\arc.exe")
        })
        .unwrap_or(false);

    if has_msix || cfg.browser_path.is_none() || looks_msix_path {
        let (reg_progid, reg_aumid) = if has_msix {
            (None, None)
        } else {
            discover_dia_registration()
        };
        let progid = cfg.msix_http_progid.as_deref().or(reg_progid.as_deref());
        let aumid = cfg.msix_aumid.as_deref().or(reg_aumid.as_deref());

        if let Some(pid) = progid {
            if activate_via_shell_execute_class(url, pid) {
                return "ShellExecuteExW";
            }
        }

        if let Some(id) = aumid {
            if activate_via_app_activation_manager(url, id) {
                return "ApplicationActivationManager";
            }
        }
    }

    if let Some(browser) = resolve_browser_exe(cfg.browser_path.as_deref()) {
        if Command::new(browser).arg(url).spawn().is_ok() {
            return "CommandLine";
        }
    }

    "none"
}

/* ---------------- Ephemeral Loopback Handoff Server ---------------- */

struct TargetFile {
    abs_path: PathBuf,
    canon_dir: Option<PathBuf>,
    file_name: String,
    file_url: String,
    is_markdown: bool,
    served: AtomicBool,
}

struct ServerState {
    token: String,
    port: u16,
    ext_id: String,
    browser_name: String,
    targets: Vec<TargetFile>,
    open_hits: AtomicUsize,
    file_hits: AtomicUsize,
    dir_hits: AtomicUsize,
    active_transfers: AtomicUsize,
    missing_notified: AtomicBool,
    started_at: Instant,
    last_activity_ms: AtomicU64,
}

impl ServerState {
    fn touch(&self) {
        let ms = self.started_at.elapsed().as_millis() as u64;
        self.last_activity_ms.store(ms, Ordering::Relaxed);
    }

    fn all_targets_served(&self) -> bool {
        if self.targets.is_empty() {
            return self.open_hits.load(Ordering::Relaxed) >= 1;
        }
        self.targets.iter().all(|t| t.served.load(Ordering::Relaxed))
    }

    fn has_markdown_target(&self) -> bool {
        self.targets.iter().any(|t| t.is_markdown)
    }
}

fn generate_token() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let pid = unsafe { GetCurrentProcessId() } as u128;
    let stack_addr = (&now as *const u128) as usize as u128;
    let mut x: u128 = now ^ (pid << 64) ^ (stack_addr << 17) ^ 0x9E37_79B9_7F4A_7C15_F39C_C060_5CED_C83F;
    x ^= x >> 33;
    x = x.wrapping_mul(0xFF51_AFD7_ED55_8CCD_0000_0000_0000_0001);
    x ^= x >> 33;
    format!("{:032x}", x)
}

fn write_cors_headers(out: &mut String, origin: Option<&str>) {
    if let Some(orig) = origin.map(str::trim).filter(|o| !o.is_empty()) {
        out.push_str(&format!("Access-Control-Allow-Origin: {}\r\n", orig));
        out.push_str("Access-Control-Allow-Credentials: true\r\n");
        out.push_str("Vary: Origin\r\n");
    } else {
        out.push_str("Access-Control-Allow-Origin: *\r\n");
    }
    out.push_str("Access-Control-Allow-Private-Network: true\r\n");
    out.push_str("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
    out.push_str("Access-Control-Expose-Headers: X-Kodabra-File-Url, X-Kodabra-Dir-Url, Content-Disposition\r\n");
}

fn finish_stream(stream: &mut TcpStream) {
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
    let mut drain = [0u8; 512];
    loop {
        match stream.read(&mut drain) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
    }
}

fn send_simple_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    origin: Option<&str>,
    extra_headers: &str,
    head_only: bool,
) {
    let mut hdr = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        status,
        content_type,
        body.len()
    );
    write_cors_headers(&mut hdr, origin);
    if !extra_headers.is_empty() {
        hdr.push_str(extra_headers);
    }
    hdr.push_str("\r\n");
    let _ = stream.write_all(hdr.as_bytes());
    if !head_only && !body.is_empty() {
        let _ = stream.write_all(body);
    }
    finish_stream(stream);
}

fn stream_disk_file(
    stream: &mut TcpStream,
    path: &Path,
    content_type: &str,
    origin: Option<&str>,
    extra_headers: &str,
    head_only: bool,
) -> bool {
    let Ok(mut f) = File::open(path) else {
        send_simple_response(stream, "404 Not Found", "text/plain; charset=utf-8", b"Not found", origin, "", head_only);
        return false;
    };
    let Ok(meta) = f.metadata() else {
        send_simple_response(stream, "404 Not Found", "text/plain; charset=utf-8", b"Not found", origin, "", head_only);
        return false;
    };
    if !meta.is_file() {
        send_simple_response(stream, "403 Forbidden", "text/plain; charset=utf-8", b"Forbidden", origin, "", head_only);
        return false;
    }

    let len = meta.len();
    let mut hdr = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        content_type, len
    );
    write_cors_headers(&mut hdr, origin);
    if !extra_headers.is_empty() {
        hdr.push_str(extra_headers);
    }
    hdr.push_str("\r\n");
    if stream.write_all(hdr.as_bytes()).is_err() {
        return false;
    }

    if !head_only {
        let mut buf = [0u8; 65536];
        loop {
            match f.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if stream.write_all(&buf[..n]).is_err() {
                        return false;
                    }
                }
                Err(_) => return false,
            }
        }
    }
    let flushed = stream.flush().is_ok();
    finish_stream(stream);
    flushed
}

fn js_string_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('<', "\\u003C")
        .replace('>', "\\u003E")
        .replace('&', "\\u0026")
}

fn render_open_html(
    viewer_target: &str,
    probe_url: &str,
    status_missing_url: &str,
    display_name: &str,
    browser_name: &str,
) -> Vec<u8> {
    let target_json = js_string_escape(viewer_target);
    let probe_json = js_string_escape(probe_url);
    let missing_json = js_string_escape(status_missing_url);
    let browser_label = if browser_name.trim().is_empty() {
        "your browser"
    } else {
        browser_name.trim()
    };
    let ext_page_url = if browser_label.to_ascii_lowercase().contains("edge") {
        "edge://extensions"
    } else {
        "chrome://extensions"
    };
    let ext_url_json = js_string_escape(ext_page_url);
    let esc_name = html_escape(display_name);
    let esc_href = html_escape(viewer_target);
    let esc_browser = html_escape(browser_label);
    let esc_ext_url = html_escape(ext_page_url);
    let loading_css = include_str!("../../../viewer/loading-scene.css");
    let theme = read_reader_theme();
    let scheme = if matches!(theme.as_str(), "dark" | "black") { "dark" } else { "light" };
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="only {scheme}" />
  <title>Opening {esc_name} in Kodabra Reader…</title>
  <style>
    :root {{ color-scheme: only {scheme}; }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }}
    .card {{ width:min(100%,460px); }}
    [hidden] {{ display:none !important; }}
    #state-missing {{
      padding:24px;border-radius:16px;
      background:Canvas;color:CanvasText;
      box-shadow:0 12px 36px #121c3033;
    }}
    body:has(#state-missing:not([hidden])) {{ background:Canvas;color:CanvasText; }}
    .opening-link {{ margin:20px 0 0;font-size:13px;color:var(--loading-subtle); }}
    h1 {{ margin: 0 0 8px; font-size: 16px; font-weight: 600; }}
    p {{ margin: 0 0 10px; opacity: 0.82; word-break: break-word; }}
    ol {{ margin: 10px 0 16px; padding-left: 20px; opacity: 0.85; }}
    li {{ margin: 4px 0; }}
    a {{ color: LinkText; }}
    code {{
      padding: 1px 6px; border-radius: 5px; font-size: 12.5px;
      background: color-mix(in srgb, CanvasText 10%, transparent);
    }}
    .warn-pill {{
      display: inline-block; margin-bottom: 10px; padding: 2px 9px; border-radius: 999px;
      font-size: 11.5px; font-weight: 600;
      color: #b45309; background: color-mix(in srgb, #f59e0b 16%, transparent);
    }}
    @media (prefers-color-scheme: dark) {{
      .warn-pill {{ color: #fbbf24; background: color-mix(in srgb, #f59e0b 20%, transparent); }}
    }}
    .actions {{ display: flex; gap: 8px; flex-wrap: wrap; }}
    button {{
      appearance: none; border-radius: 8px; padding: 7px 14px; font: inherit; font-weight: 600;
      cursor: pointer; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
      background: color-mix(in srgb, CanvasText 7%, Canvas); color: CanvasText;
    }}
    button.primary {{
      border-color: transparent; background: #007aff; color: #fff;
    }}
    button:hover {{ filter: brightness(1.06); }}
  </style>
  <style>{loading_css}</style>
</head>
<body class="loading-scene" data-theme="{theme}">
  <div class="card">
    <div id="state-opening" class="loading-stage">
      <div class="loading-book" aria-hidden="true">
        <span class="loading-leaf loading-leaf-left"></span>
        <span class="loading-leaf loading-leaf-right"></span>
        <span class="loading-page"></span>
      </div>
      <h1 class="loading-name">{esc_name}</h1>
      <p class="loading-status" role="status">Opening in Kodabra Reader…</p>
      <a class="opening-link" id="open-link" href="{esc_href}">Open reader</a>
    </div>
    <div id="state-missing" hidden>
      <span class="warn-pill">Extension unavailable</span>
      <h1>Kodabra Reader extension is not installed</h1>
      <p>The Kodabra Reader browser extension appears to be uninstalled or disabled in {esc_browser}.</p>
      <ol>
        <li>Reinstall or enable <strong>Kodabra Reader</strong> in <code>{esc_ext_url}</code>.</li>
        <li>Or run <strong>Kodabra Reader Setup</strong> to connect another browser, or uninstall the app from <strong>Windows Settings → Apps</strong>.</li>
      </ol>
      <div class="actions">
        <button id="btn-retry" class="primary" type="button">Retry</button>
        <button id="btn-copy-ext" type="button">Copy {esc_ext_url}</button>
      </div>
    </div>
  </div>
  <script>
    var targetUrl = "{target_json}";
    var probeUrl = "{probe_json}";
    var missingBeaconUrl = "{missing_json}";
    var extPageUrl = "{ext_url_json}";
    var openingEl = document.getElementById("state-opening");
    var missingEl = document.getElementById("state-missing");
    var retryBtn = document.getElementById("btn-retry");
    var copyBtn = document.getElementById("btn-copy-ext");
    var titlePrefix = "Kodabra Reader — Extension not installed";

    function showMissing() {{
      openingEl.hidden = true;
      missingEl.hidden = false;
      document.title = titlePrefix;
      try {{
        fetch(missingBeaconUrl, {{ mode: "no-cors", keepalive: true }}).catch(function () {{}});
      }} catch (e) {{}}
    }}

    function runProbe() {{
      openingEl.hidden = false;
      missingEl.hidden = true;
      var settled = false;
      var img = new Image();
      var timer = setTimeout(function () {{
        if (settled) return;
        settled = true;
        showMissing();
      }}, 1200);
      img.onload = function () {{
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.location.replace(targetUrl);
      }};
      img.onerror = function () {{
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        showMissing();
      }};
      img.src = probeUrl + "?t=" + Date.now();
    }}

    if (retryBtn) {{
      retryBtn.addEventListener("click", runProbe);
    }}
    if (copyBtn) {{
      copyBtn.addEventListener("click", function () {{
        if (navigator.clipboard && navigator.clipboard.writeText) {{
          navigator.clipboard.writeText(extPageUrl).then(function () {{
            copyBtn.textContent = "Copied!";
            setTimeout(function () {{ copyBtn.textContent = "Copy " + extPageUrl; }}, 1500);
          }}).catch(function () {{}});
        }}
      }});
    }}
    setTimeout(runProbe, 45);
  </script>
</body>
</html>
"#
    )
    .into_bytes()
}

fn resolve_dir_asset(canon_dir: &Path, raw_rel_path: &str) -> Option<PathBuf> {
    let decoded_bytes = percent_decode_bytes(raw_rel_path)?;
    let decoded = String::from_utf8(decoded_bytes).ok()?;
    let rel_norm = decoded.replace('\\', "/");
    let mut joined = canon_dir.to_path_buf();
    let mut has_component = false;
    for seg in rel_norm.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return None;
        }
        has_component = true;
        joined.push(seg);
    }
    if !has_component {
        return None;
    }
    let canon_target = fs::canonicalize(&joined).ok()?;
    if !canon_target.starts_with(canon_dir) || !canon_target.is_file() {
        return None;
    }
    Some(canon_target)
}

fn handle_client(mut stream: TcpStream, state: Arc<ServerState>) {
    // Winsock inherits non-blocking mode from a non-blocking listener; switch to blocking I/O here.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));

    let mut reader = match stream.try_clone() {
        Ok(s) => BufReader::new(s),
        Err(_) => return,
    };

    let mut req_line = String::new();
    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
        return;
    }
    let mut parts = req_line.trim_end_matches(&['\r', '\n'][..]).split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let head_only = method.eq_ignore_ascii_case("HEAD");

    let mut origin: Option<String> = None;
    let mut req_headers: Option<String> = None;
    loop {
        let mut hline = String::new();
        if reader.read_line(&mut hline).unwrap_or(0) == 0 {
            break;
        }
        let trimmed = hline.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if kl == "origin" {
                origin = Some(val);
            } else if kl == "access-control-request-headers" {
                req_headers = Some(val);
            }
        }
    }

    let path_only = raw_target.split('?').next().unwrap_or("/");
    let segs: Vec<&str> = path_only.trim_start_matches('/').split('/').collect();

    if method.eq_ignore_ascii_case("OPTIONS") {
        let tok_ok = segs.len() >= 2 && segs[1] == state.token;
        if !tok_ok {
            send_simple_response(&mut stream, "403 Forbidden", "text/plain", b"Forbidden", origin.as_deref(), "", false);
            return;
        }
        let mut extra = String::new();
        if let Some(rh) = req_headers.as_deref().filter(|s| !s.is_empty()) {
            extra.push_str(&format!("Access-Control-Allow-Headers: {}\r\n", rh));
        } else {
            extra.push_str("Access-Control-Allow-Headers: *\r\n");
        }
        extra.push_str("Access-Control-Max-Age: 60\r\n");
        send_simple_response(&mut stream, "204 No Content", "text/plain", b"", origin.as_deref(), &extra, false);
        return;
    }

    if !method.eq_ignore_ascii_case("GET") && !head_only {
        send_simple_response(&mut stream, "405 Method Not Allowed", "text/plain", b"Method Not Allowed", origin.as_deref(), "", head_only);
        return;
    }

    if segs.len() < 2 || segs[1] != state.token {
        send_simple_response(&mut stream, "403 Forbidden", "text/plain", b"Forbidden", origin.as_deref(), "", head_only);
        return;
    }

    state.touch();

    match segs[0] {
        "kodabra-open" => {
            if state.ext_id.is_empty() {
                send_simple_response(
                    &mut stream,
                    "500 Internal Server Error",
                    "text/plain; charset=utf-8",
                    b"Kodabra Reader extension_id is not configured.",
                    origin.as_deref(),
                    "",
                    head_only,
                );
                return;
            }
            let probe_url = format!("chrome-extension://{}/icons/formats/pdf.png", state.ext_id);
            let status_missing_url = format!("http://127.0.0.1:{}/kodabra-status/{}/missing", state.port, state.token);
            if segs.get(2).copied() == Some("home") {
                state.open_hits.fetch_add(1, Ordering::Relaxed);
                let target = format!("chrome-extension://{}/viewer/viewer.html", state.ext_id);
                let body = render_open_html(
                    &target,
                    &probe_url,
                    &status_missing_url,
                    "Kodabra Reader",
                    &state.browser_name,
                );
                send_simple_response(&mut stream, "200 OK", "text/html; charset=utf-8", &body, origin.as_deref(), "", head_only);
                return;
            }
            let Some(idx) = segs.get(2).and_then(|s| s.parse::<usize>().ok()) else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };
            let Some(t) = state.targets.get(idx) else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };

            state.open_hits.fetch_add(1, Ordering::Relaxed);
            let http_file_url = format!(
                "http://127.0.0.1:{}/kodabra-file/{}/{}/{}",
                state.port,
                state.token,
                idx,
                encode_path_segment(&t.file_name)
            );
            let target = format!(
                "chrome-extension://{}/viewer/viewer.html?file={}&src={}",
                state.ext_id,
                encode_query_component(&http_file_url),
                encode_query_component(&t.file_url)
            );
            let body = render_open_html(
                &target,
                &probe_url,
                &status_missing_url,
                &t.file_name,
                &state.browser_name,
            );
            send_simple_response(&mut stream, "200 OK", "text/html; charset=utf-8", &body, origin.as_deref(), "", head_only);
        }
        "kodabra-status" => {
            if segs.get(2).copied() == Some("missing") {
                state.missing_notified.store(true, Ordering::Relaxed);
                send_simple_response(&mut stream, "204 No Content", "text/plain", b"", origin.as_deref(), "", head_only);
            } else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
            }
        }
        "kodabra-file" => {
            let Some(idx) = segs.get(2).and_then(|s| s.parse::<usize>().ok()) else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };
            let Some(t) = state.targets.get(idx) else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };

            state.active_transfers.fetch_add(1, Ordering::Relaxed);
            let mut extra = format!(
                "X-Kodabra-File-Url: {}\r\nContent-Disposition: inline; filename*=UTF-8''{}\r\n",
                t.file_url,
                encode_path_segment(&t.file_name)
            );
            if t.is_markdown && t.canon_dir.is_some() {
                extra.push_str(&format!(
                    "X-Kodabra-Dir-Url: http://127.0.0.1:{}/kodabra-dir/{}/{}/\r\n",
                    state.port, state.token, idx
                ));
            }
            let ctype = content_type_for_path(&t.abs_path);
            let ok = stream_disk_file(&mut stream, &t.abs_path, ctype, origin.as_deref(), &extra, head_only);
            state.touch();
            if ok && !head_only {
                t.served.store(true, Ordering::Relaxed);
                state.file_hits.fetch_add(1, Ordering::Relaxed);
            }
            state.active_transfers.fetch_sub(1, Ordering::Relaxed);
        }
        "kodabra-dir" => {
            let Some(idx) = segs.get(2).and_then(|s| s.parse::<usize>().ok()) else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };
            let Some(t) = state.targets.get(idx) else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };
            if !t.is_markdown {
                send_simple_response(&mut stream, "403 Forbidden", "text/plain", b"Forbidden", origin.as_deref(), "", head_only);
                return;
            }
            let Some(ref canon_dir) = t.canon_dir else {
                send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
                return;
            };
            let rel = if segs.len() > 3 { segs[3..].join("/") } else { String::new() };
            let Some(asset_path) = resolve_dir_asset(canon_dir, &rel) else {
                send_simple_response(&mut stream, "403 Forbidden", "text/plain", b"Forbidden", origin.as_deref(), "", head_only);
                return;
            };

            state.active_transfers.fetch_add(1, Ordering::Relaxed);
            let ctype = content_type_for_path(&asset_path);
            let ok = stream_disk_file(&mut stream, &asset_path, ctype, origin.as_deref(), "", head_only);
            state.touch();
            if ok && !head_only {
                state.dir_hits.fetch_add(1, Ordering::Relaxed);
            }
            state.active_transfers.fetch_sub(1, Ordering::Relaxed);
        }
        _ => {
            send_simple_response(&mut stream, "404 Not Found", "text/plain", b"Not Found", origin.as_deref(), "", head_only);
        }
    }
}

fn spawn_loopback_server(
    ext_id: String,
    browser_name: String,
    raw_paths: &[String],
) -> Option<(TcpListener, Arc<ServerState>)> {
    let listener = TcpListener::bind("127.0.0.1:0").ok()?;
    let port = listener.local_addr().ok()?.port();
    let _ = listener.set_nonblocking(true);

    let mut targets = Vec::with_capacity(raw_paths.len());
    for raw in raw_paths {
        let abs = Path::new(raw);
        let full_pb = if abs.is_relative() {
            env::current_dir().map(|c| c.join(abs)).unwrap_or_else(|_| abs.to_path_buf())
        } else {
            abs.to_path_buf()
        };
        let canon = fs::canonicalize(&full_pb).unwrap_or_else(|_| full_pb.clone());
        let file_name = canon
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("document")
            .to_string();
        let file_url = path_to_file_url(&canon.to_string_lossy());
        let is_md = is_markdown_path(&canon);
        let canon_dir = if is_md {
            canon.parent().and_then(|p| fs::canonicalize(p).ok())
        } else {
            None
        };
        targets.push(TargetFile {
            abs_path: canon,
            canon_dir,
            file_name,
            file_url,
            is_markdown: is_md,
            served: AtomicBool::new(false),
        });
    }

    let state = Arc::new(ServerState {
        token: generate_token(),
        port,
        ext_id,
        browser_name,
        targets,
        open_hits: AtomicUsize::new(0),
        file_hits: AtomicUsize::new(0),
        dir_hits: AtomicUsize::new(0),
        active_transfers: AtomicUsize::new(0),
        missing_notified: AtomicBool::new(false),
        started_at: Instant::now(),
        last_activity_ms: AtomicU64::new(0),
    });

    Some((listener, state))
}

fn accept_pending(listener: &TcpListener, state: &Arc<ServerState>) {
    loop {
        match listener.accept() {
            Ok((stream, _addr)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_nodelay(true);
                let st = Arc::clone(state);
                thread::spawn(move || handle_client(stream, st));
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(_) => break,
        }
    }
}

/* ---------------- Native Messaging Host (install status & uninstall) ---------------- */

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn spawn_detached_uninstall() -> Result<(), String> {
    let local = env::var("LOCALAPPDATA").map_err(|_| "LOCALAPPDATA not set".to_string())?;
    let setup_exe = Path::new(&local)
        .join("KodabraReader")
        .join("kodabra-setup.exe");
    if !setup_exe.is_file() {
        return Err("kodabra-setup.exe not found".to_string());
    }
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    Command::new(&setup_exe)
        .args(["--uninstall", "--silent"])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Could not start uninstaller: {}", e))?;
    Ok(())
}

fn parse_json_string_at(s: &str, start_quote: usize) -> Option<(String, usize)> {
    let bytes = s.as_bytes();
    if *bytes.get(start_quote)? != b'"' {
        return None;
    }
    let mut out = String::new();
    let mut i = start_quote + 1;
    while i < bytes.len() {
        let ch = bytes[i];
        if ch == b'"' {
            return Some((out, i + 1));
        }
        if ch == b'\\' {
            i += 1;
            let esc = *bytes.get(i)?;
            match esc {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'/' => out.push('/'),
                b'b' => out.push('\x08'),
                b'f' => out.push('\x0c'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'u' => {
                    let hex = s.get(i + 1..i + 5)?;
                    if let Ok(code) = u32::from_str_radix(hex, 16) {
                        if let Some(c) = char::from_u32(code) {
                            out.push(c);
                        }
                    }
                    i += 4;
                }
                other => out.push(other as char),
            }
            i += 1;
        } else {
            let ch_str = s.get(i..)?.chars().next()?;
            out.push(ch_str);
            i += ch_str.len_utf8();
        }
    }
    None
}

fn extract_json_string_field(json: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let mut idx = 0usize;
    while let Some(pos) = json[idx..].find(&needle) {
        let abs = idx + pos;
        let mut p = abs + needle.len();
        let bytes = json.as_bytes();
        while p < bytes.len() && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p < bytes.len() && bytes[p] == b':' {
            p += 1;
            while p < bytes.len() && bytes[p].is_ascii_whitespace() {
                p += 1;
            }
            if p < bytes.len() && bytes[p] == b'"' {
                return parse_json_string_at(json, p).map(|(val, _)| val);
            }
        }
        idx = abs + needle.len();
    }
    None
}

fn file_url_or_path_to_path(input: &str) -> Option<PathBuf> {
    let trimmed = input.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("file://") {
        let mut rest = &trimmed[7..];
        let mut unc = false;
        if rest.starts_with('/') {
            rest = &rest[1..];
        } else {
            unc = true;
        }
        let decoded = percent_decode_bytes(rest)?;
        let decoded_str = String::from_utf8(decoded).ok()?;
        let win_str = decoded_str.replace('/', "\\");
        let full = if unc { format!("\\\\{}", win_str) } else { win_str };
        return Some(PathBuf::from(full));
    }
    Some(PathBuf::from(trimmed))
}

fn is_allowed_image_asset(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "jpe" | "gif" | "webp" | "svg" | "avif" | "bmp" | "ico"
    )
}

fn resolve_local_rel_asset(canon_dir: &Path, raw_rel: &str) -> Option<PathBuf> {
    if let Some(p) = resolve_dir_asset(canon_dir, raw_rel) {
        return Some(p);
    }
    // Also handle unescaped relative paths with literal '%' safely
    let rel_norm = raw_rel.trim().replace('\\', "/");
    let mut joined = canon_dir.to_path_buf();
    let mut has_component = false;
    for seg in rel_norm.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return None;
        }
        has_component = true;
        joined.push(seg);
    }
    if !has_component {
        return None;
    }
    let canon_target = fs::canonicalize(&joined).ok()?;
    if !canon_target.starts_with(canon_dir) || !canon_target.is_file() {
        return None;
    }
    Some(canon_target)
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((data.len() + 2) / 3) * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(n & 0x3F) as usize] as char);
        i += 3;
    }
    let rem = data.len() - i;
    if rem == 1 {
        let n = (data[i] as u32) << 16;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push('=');
    }
    out
}

fn handle_read_asset(req_json: &str) -> Result<(String, String), String> {
    let md_raw = extract_json_string_field(req_json, "mdFile")
        .ok_or_else(|| "Missing mdFile".to_string())?;
    let rel_raw = extract_json_string_field(req_json, "relPath")
        .ok_or_else(|| "Missing relPath".to_string())?;
    let md_path = file_url_or_path_to_path(&md_raw)
        .ok_or_else(|| "Invalid mdFile".to_string())?;
    let parent = md_path
        .parent()
        .ok_or_else(|| "Markdown file has no parent folder".to_string())?;
    let canon_dir = fs::canonicalize(parent)
        .map_err(|_| "Markdown folder not accessible".to_string())?;
    let rel_no_frag = rel_raw.split('#').next().unwrap_or(&rel_raw);
    let rel_clean = rel_no_frag.split('?').next().unwrap_or(rel_no_frag);
    let asset = resolve_local_rel_asset(&canon_dir, rel_clean)
        .ok_or_else(|| "Asset outside folder or not found".to_string())?;
    if !is_allowed_image_asset(&asset) {
        return Err("Only image assets may be read".to_string());
    }
    let meta = fs::metadata(&asset).map_err(|_| "Could not stat asset".to_string())?;
    if meta.len() > 16 * 1024 * 1024 {
        return Err("Image asset too large".to_string());
    }
    let bytes = fs::read(&asset).map_err(|_| "Could not read asset".to_string())?;
    let mime = content_type_for_path(&asset).to_string();
    Ok((mime, base64_encode(&bytes)))
}

fn detect_supported_doc_format(filename: &str) -> Option<&'static str> {
    let clean = filename.trim().to_ascii_lowercase();
    if clean.is_empty() {
        return None;
    }
    if clean.ends_with(".fb2.zip") {
        return Some("fb2");
    }
    let ext = Path::new(&clean).extension()?.to_str()?;
    match ext {
        "pdf" => Some("pdf"),
        "epub" => Some("epub"),
        "mobi" | "prc" | "azw" => Some("mobi"),
        "fb2" | "fbz" => Some("fb2"),
        "cbz" => Some("cbz"),
        "cbr" | "cb7" => Some("cbr"),
        "md" | "markdown" | "mdown" | "mkd" | "mkdn" => Some("md"),
        "txt" => Some("txt"),
        _ => None,
    }
}

fn handle_list_dir(req_json: &str) -> Result<String, String> {
    let dir_raw = extract_json_string_field(req_json, "dir")
        .ok_or_else(|| "Missing dir".to_string())?;
    let dir_path = file_url_or_path_to_path(&dir_raw)
        .ok_or_else(|| "Invalid folder path".to_string())?;
    if !dir_path.exists() {
        return Err("Folder does not exist".to_string());
    }
    if !dir_path.is_dir() {
        return Err("Path is not a folder".to_string());
    }
    let rd = fs::read_dir(&dir_path)
        .map_err(|_| "Could not read folder".to_string())?;
    let dir_url_raw = path_to_file_url(&dir_path.to_string_lossy());
    let dir_url = dir_url_raw.trim_end_matches('/');

    let mut out = String::with_capacity(1024);
    out.push_str(r#"{"ok":true,"dirUrl":""#);
    out.push_str(&json_escape(dir_url));
    out.push_str(r#"","entries":["#);

    let mut first = true;
    for item in rd.flatten() {
        if out.len() > 900 * 1024 {
            break;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        let meta = match fs::metadata(item.path()) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let file_url = path_to_file_url(&item.path().to_string_lossy());
        if meta.is_dir() {
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str(&format!(
                r#"{{"name":"{}","kind":"directory","fileUrl":"{}"}}"#,
                json_escape(&name),
                json_escape(file_url.trim_end_matches('/'))
            ));
        } else if meta.is_file() {
            let Some(fmt) = detect_supported_doc_format(&name) else {
                continue;
            };
            let size = meta.len();
            let last_modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str(&format!(
                r#"{{"name":"{}","kind":"file","format":"{}","size":{},"lastModified":{},"fileUrl":"{}"}}"#,
                json_escape(&name),
                fmt,
                size,
                last_modified,
                json_escape(&file_url)
            ));
        }
    }
    out.push_str("]}");
    Ok(out)
}

fn handle_native_message<F: FnOnce() -> Result<(), String>>(req_json: &str, cfg: &Config, uninstall_fn: F) -> String {
    let cmd = extract_json_string_field(req_json, "cmd").unwrap_or_else(|| "status".to_string());
    match cmd.as_str() {
        "copy_drawing" => {
            let copied = extract_json_string_field(req_json, "emf").is_some_and(|hex| clipboard::copy(&hex));
            format!(r#"{{"copied":{}}}"#, copied)
        }
        "set_reader_theme" if save_reader_theme(req_json) => r#"{"ok":true,"themeSaved":true}"#.to_string(),
        "set_reader_theme" => r#"{"ok":false,"themeSaved":false}"#.to_string(),
        "uninstall" => match uninstall_fn() {
            Ok(()) => r#"{"ok":true,"uninstalling":true}"#.to_string(),
            Err(e) => format!(r#"{{"ok":false,"error":"{}"}}"#, json_escape(&e)),
        },
        "list_dir" => match handle_list_dir(req_json) {
            Ok(json) => json,
            Err(e) => format!(r#"{{"ok":false,"error":"{}"}}"#, json_escape(&e)),
        },
        "read_asset" => match handle_read_asset(req_json) {
            Ok((mime, b64)) => format!(
                r#"{{"ok":true,"mime":"{}","base64":"{}"}}"#,
                json_escape(&mime),
                b64
            ),
            Err(e) => format!(r#"{{"ok":false,"error":"{}"}}"#, json_escape(&e)),
        },
        _ => {
            let browser = json_escape(cfg.browser_name.as_deref().unwrap_or(""));
            let ext_id = json_escape(cfg.extension_id.as_deref().unwrap_or(""));
            format!(
                r#"{{"ok":true,"installed":true,"version":"1.0.0","browser":"{}","extensionId":"{}"}}"#,
                browser, ext_id
            )
        }
    }
}

fn process_native_stream<R: Read, W: Write, F: FnMut() -> Result<(), String>>(
    reader: &mut R,
    writer: &mut W,
    cfg: &Config,
    mut uninstall_fn: F,
) {
    loop {
        let mut len_buf = [0u8; 4];
        if reader.read_exact(&mut len_buf).is_err() {
            break;
        }
        let len = u32::from_le_bytes(len_buf) as usize;
        if len == 0 || len > 1024 * 1024 {
            break;
        }
        let mut msg_buf = vec![0u8; len];
        if reader.read_exact(&mut msg_buf).is_err() {
            break;
        }
        let req = String::from_utf8_lossy(&msg_buf);
        let resp = handle_native_message(&req, cfg, || uninstall_fn());
        let resp_bytes = resp.as_bytes();
        let out_len = (resp_bytes.len() as u32).to_le_bytes();
        if writer.write_all(&out_len).is_err()
            || writer.write_all(resp_bytes).is_err()
            || writer.flush().is_err()
        {
            break;
        }
    }
}

fn run_native_messaging_host() {
    let cfg = read_config();
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut r = stdin.lock();
    let mut w = stdout.lock();
    process_native_stream(&mut r, &mut w, &cfg, spawn_detached_uninstall);
}

// Warm the shared shell thumbnail cache off the browser handoff path. Home
// can then display the preview even when it only asks for cached images.
fn warm_recent_thumbnails(paths: Vec<PathBuf>) {
    use std::os::windows::ffi::OsStrExt;
    #[repr(C)]
    struct Size { cx: i32, cy: i32 }
    #[repr(C)]
    struct ImageFactoryVtbl {
        unknown: IUnknownVtbl,
        get_image: unsafe extern "system" fn(*mut c_void, Size, u32, *mut *mut c_void) -> i32,
    }
    #[link(name = "gdi32")]
    extern "system" {
        fn DeleteObject(obj: *mut c_void) -> i32;
    }
    const IID_IMAGE_FACTORY: Guid = Guid {
        data1: 0xbcc18b79, data2: 0xba16, data3: 0x442f,
        data4: [0x80, 0xc4, 0x8a, 0x59, 0xc3, 0x0c, 0x46, 0x3b],
    };
    const SIIGBF_THUMBNAILONLY: u32 = 0x8;
    let _com = ComGuard::init_sta();
    if !_com.should_uninit { return; }
    for path in paths {
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        if !matches!(ext.as_str(), "pdf" | "epub" | "mobi" | "prc" | "azw" |
            "fb2" | "fbz" | "cbz" | "cbr" | "cb7") { continue; }
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut factory = null_mut();
        unsafe {
            if SHCreateItemFromParsingName(wide.as_ptr(), null_mut(), &IID_IMAGE_FACTORY, &mut factory) < 0
                || factory.is_null() { continue; }
            let methods = &**(factory as *const *const ImageFactoryVtbl);
            let mut bitmap = null_mut();
            (methods.get_image)(factory, Size { cx: 48, cy: 48 }, SIIGBF_THUMBNAILONLY, &mut bitmap);
            if !bitmap.is_null() { DeleteObject(bitmap); }
            (methods.unknown.release)(factory);
        }
    }
}

fn main() {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    if raw_args.iter().any(|a| a == "--native-host")
        || raw_args
            .first()
            .map(|a| a.starts_with("chrome-extension://") || a.starts_with("extension://"))
            .unwrap_or(false)
    {
        run_native_messaging_host();
        return;
    }

    let mut verify_open = false;
    let mut file_args = Vec::new();
    for arg in raw_args {
        if arg == "--verify-open" {
            verify_open = true;
        } else if !arg.trim().is_empty() {
            file_args.push(arg);
        }
    }

    let cfg = read_config();
    let ext_id = cfg.extension_id.clone().unwrap_or_default();
    let browser_name = cfg.browser_name.clone().unwrap_or_default();

    if ext_id.is_empty() && !verify_open {
        show_warning_dialog(
            "Kodabra Reader",
            "The Kodabra Reader browser extension is not installed or configured.\n\nInstall the Kodabra Reader extension in your browser, then run Kodabra Reader Setup to reconnect it, or uninstall Kodabra Reader from Windows Settings \u{2192} Apps.",
        );
        return;
    }

    let Some((listener, state)) = spawn_loopback_server(ext_id, browser_name, &file_args) else {
        return;
    };

    let launch_urls: Vec<String> = if state.targets.is_empty() {
        vec![format!("http://127.0.0.1:{}/kodabra-open/{}/home", state.port, state.token)]
    } else {
        (0..state.targets.len())
            .map(|i| {
                format!(
                    "http://127.0.0.1:{}/kodabra-open/{}/{}?src={}",
                    state.port,
                    state.token,
                    i,
                    encode_query_component(&state.targets[i].file_url)
                )
            })
            .collect()
    };

    let mut method_used = "none";
    for url in &launch_urls {
        method_used = activate_url_in_dia_or_browser(url, &cfg);
        if launch_urls.len() > 1 {
            thread::sleep(Duration::from_millis(180));
        }
    }

    if method_used == "none" && !verify_open {
        show_warning_dialog(
            "Kodabra Reader",
            "Could not launch your configured browser for Kodabra Reader.\n\nMake sure the browser is installed, or run Kodabra Reader Setup to choose another browser.",
        );
        return;
    }

    if !verify_open && !state.targets.is_empty() {
        let paths = state.targets.iter().take(16).map(|target| target.abs_path.clone()).collect();
        let _ = thread::Builder::new().name("recent-covers".into()).spawn(move || warm_recent_thumbnails(paths));
    }

    if verify_open {
        let deadline = Duration::from_secs(15);
        while state.started_at.elapsed() < deadline {
            accept_pending(&listener, &state);
            let active = state.active_transfers.load(Ordering::Relaxed);
            if active == 0 && state.open_hits.load(Ordering::Relaxed) >= 1 && state.all_targets_served() {
                thread::sleep(Duration::from_millis(300));
                accept_pending(&listener, &state);
                println!(
                    "VERIFY_OK port={} open_hits={} file_hits={} dir_hits={} method={}",
                    state.port,
                    state.open_hits.load(Ordering::Relaxed),
                    state.file_hits.load(Ordering::Relaxed),
                    state.dir_hits.load(Ordering::Relaxed),
                    method_used
                );
                std::process::exit(0);
            }
            thread::sleep(Duration::from_millis(40));
        }
        println!(
            "VERIFY_TIMEOUT port={} open_hits={} file_hits={} dir_hits={} method={}",
            state.port,
            state.open_hits.load(Ordering::Relaxed),
            state.file_hits.load(Ordering::Relaxed),
            state.dir_hits.load(Ordering::Relaxed),
            method_used
        );
        std::process::exit(1);
    }

    let initial_timeout = Duration::from_secs(30);
    let hard_cap = Duration::from_secs(45);
    let idle_grace = if state.has_markdown_target() {
        Duration::from_millis(10000)
    } else {
        Duration::from_millis(4000)
    };

    loop {
        accept_pending(&listener, &state);
        let elapsed = state.started_at.elapsed();
        let active = state.active_transfers.load(Ordering::Relaxed);

        if active == 0 {
            if state.missing_notified.load(Ordering::Relaxed) {
                let last_ms = state.last_activity_ms.load(Ordering::Relaxed);
                let idle = Duration::from_millis((elapsed.as_millis() as u64).saturating_sub(last_ms));
                if idle >= Duration::from_millis(1500) {
                    break;
                }
            } else if state.all_targets_served() {
                let last_ms = state.last_activity_ms.load(Ordering::Relaxed);
                let idle = Duration::from_millis((elapsed.as_millis() as u64).saturating_sub(last_ms));
                if idle >= idle_grace {
                    break;
                }
            } else if elapsed >= initial_timeout {
                break;
            }
        }
        if elapsed >= hard_cap && active == 0 {
            break;
        }
        thread::sleep(Duration::from_millis(35));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_drive_and_unc_paths_to_file_urls() {
        assert_eq!(
            path_to_file_url(r"e:\Books\My Book #1\chapter 1.epub"),
            "file:///E:/Books/My%20Book%20%231/chapter%201.epub"
        );
        assert_eq!(
            path_to_file_url(r"\\fileserver\shared docs\readme.md"),
            "file://fileserver/shared%20docs/readme.md"
        );
        assert_eq!(
            path_to_file_url(r"C:\Temp\café [2026].pdf"),
            "file:///C:/Temp/caf%C3%A9%20%5B2026%5D.pdf"
        );
    }

    fn http_roundtrip(port: u16, req: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut resp = Vec::new();
        s.read_to_end(&mut resp).unwrap();
        String::from_utf8_lossy(&resp).into_owned()
    }

    #[test]
    fn loopback_server_serves_open_file_cors_and_safe_dir_assets() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp_dir = env::temp_dir().join(format!("kodabra_test_{}", unique));
        fs::create_dir_all(tmp_dir.join("img")).unwrap();
        let md_path = tmp_dir.join("note #1.md");
        let img_path = tmp_dir.join("img").join("pic.png");
        fs::write(&md_path, b"# Hello Kodabra\n![alt](img/pic.png)\n").unwrap();
        fs::write(&img_path, b"\x89PNG\r\n\x1a\nFAKEPNG").unwrap();

        let args = vec![md_path.to_string_lossy().to_string()];
        let (listener, state) = spawn_loopback_server("ext123".to_string(), "Dia".to_string(), &args).unwrap();
        let port = state.port;
        let tok = state.token.clone();

        let srv_state = Arc::clone(&state);
        let done = Arc::new(AtomicBool::new(false));
        let srv_done = Arc::clone(&done);
        let handle = thread::spawn(move || {
            while !srv_done.load(Ordering::Relaxed) {
                accept_pending(&listener, &srv_state);
                thread::sleep(Duration::from_millis(10));
            }
        });

        let open_resp = http_roundtrip(
            port,
            &format!(
                "GET /kodabra-open/{}/0?src=file%3A%2F%2F%2FC%3A%2Fnote.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                tok, port
            ),
        );
        assert!(open_resp.starts_with("HTTP/1.1 200 OK"), "open_resp={}", open_resp);
        assert!(open_resp.contains("chrome-extension://ext123/viewer/viewer.html?file="));

        let opt_resp = http_roundtrip(
            port,
            &format!(
                "OPTIONS /kodabra-file/{}/0/note%20%231.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: chrome-extension://ext123\r\nAccess-Control-Request-Private-Network: true\r\n\r\n",
                tok, port
            ),
        );
        assert!(opt_resp.starts_with("HTTP/1.1 204 No Content"), "opt_resp={}", opt_resp);
        assert!(opt_resp.contains("Access-Control-Allow-Origin: chrome-extension://ext123"));
        assert!(opt_resp.contains("Access-Control-Allow-Credentials: true"));
        assert!(opt_resp.contains("Access-Control-Allow-Private-Network: true"));

        let file_resp = http_roundtrip(
            port,
            &format!(
                "GET /kodabra-file/{}/0/note%20%231.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: chrome-extension://ext123\r\n\r\n",
                tok, port
            ),
        );
        assert!(file_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(file_resp.contains("X-Kodabra-File-Url: file:///"));
        assert!(file_resp.contains(&format!("X-Kodabra-Dir-Url: http://127.0.0.1:{}/kodabra-dir/{}/0/", port, tok)));
        assert!(file_resp.contains("# Hello Kodabra"));

        let dir_ok = http_roundtrip(
            port,
            &format!("GET /kodabra-dir/{}/0/img/pic.png HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", tok, port),
        );
        assert!(dir_ok.starts_with("HTTP/1.1 200 OK"));
        assert!(dir_ok.contains("FAKEPNG"));

        let traversal = http_roundtrip(
            port,
            &format!("GET /kodabra-dir/{}/0/../Windows/win.ini HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", tok, port),
        );
        assert!(traversal.starts_with("HTTP/1.1 403 Forbidden"));

        let bad_tok = http_roundtrip(
            port,
            &format!("GET /kodabra-file/wrongtoken/0/note.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", port),
        );
        assert!(bad_tok.starts_with("HTTP/1.1 403 Forbidden"));

        done.store(true, Ordering::Relaxed);
        let _ = handle.join();
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn loopback_server_streams_large_multi_megabyte_file_completely() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp_dir = env::temp_dir().join(format!("kodabra_large_{}", unique));
        fs::create_dir_all(&tmp_dir).unwrap();
        let big_path = tmp_dir.join("big_book.epub");
        let size = 4 * 1024 * 1024;
        let payload: Vec<u8> = (0..size).map(|i| ((i * 31 + (i >> 8)) & 0xFF) as u8).collect();
        fs::write(&big_path, &payload).unwrap();

        let args = vec![big_path.to_string_lossy().to_string()];
        let (listener, state) = spawn_loopback_server("ext123".to_string(), "Dia".to_string(), &args).unwrap();
        let port = state.port;
        let tok = state.token.clone();

        let srv_state = Arc::clone(&state);
        let done = Arc::new(AtomicBool::new(false));
        let srv_done = Arc::clone(&done);
        let handle = thread::spawn(move || {
            while !srv_done.load(Ordering::Relaxed) {
                accept_pending(&listener, &srv_state);
                thread::sleep(Duration::from_millis(5));
            }
        });

        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let req = format!(
            "GET /kodabra-file/{}/0/big_book.epub HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: chrome-extension://ext123\r\n\r\n",
            tok, port
        );
        s.write_all(req.as_bytes()).unwrap();
        let mut raw = Vec::with_capacity(size + 512);
        s.read_to_end(&mut raw).unwrap();

        let sep = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("missing header separator");
        let hdr = String::from_utf8_lossy(&raw[..sep]);
        let body = &raw[sep + 4..];
        assert!(hdr.starts_with("HTTP/1.1 200 OK"), "hdr={}", hdr);
        assert!(hdr.contains(&format!("Content-Length: {}", size)), "hdr={}", hdr);
        assert_eq!(body.len(), payload.len());
        assert_eq!(body, payload.as_slice());

        done.store(true, Ordering::Relaxed);
        let _ = handle.join();
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn native_messaging_status_roundtrip() {
        let cfg = Config {
            browser_name: Some("Dia".to_string()),
            browser_path: Some(r"C:\Example\Dia.exe".to_string()),
            extension_id: Some("abcdefghijklmnopabcdefghijklmnop".to_string()),
            msix_http_progid: Some("AppX123".to_string()),
            msix_aumid: None,
        };
        let req = br#"{"cmd":"status"}"#;
        let mut framed_in = Vec::new();
        framed_in.extend_from_slice(&(req.len() as u32).to_le_bytes());
        framed_in.extend_from_slice(req);

        let mut framed_out = Vec::new();
        let mut r = std::io::Cursor::new(&framed_in);
        process_native_stream(&mut r, &mut framed_out, &cfg, || Ok(()));

        assert!(framed_out.len() > 4);
        let out_len = u32::from_le_bytes(framed_out[..4].try_into().unwrap()) as usize;
        assert_eq!(out_len + 4, framed_out.len());
        let json = std::str::from_utf8(&framed_out[4..]).unwrap();
        assert!(json.contains(r#""ok":true"#), "json={}", json);
        assert!(json.contains(r#""installed":true"#), "json={}", json);
        assert!(json.contains(r#""browser":"Dia""#), "json={}", json);
        assert!(json.contains(r#""extensionId":"abcdefghijklmnopabcdefghijklmnop""#), "json={}", json);
    }

    #[test]
    fn native_messaging_read_asset_roundtrip() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp_dir = env::temp_dir().join(format!("kodabra_nm_asset_{}", unique));
        fs::create_dir_all(tmp_dir.join("docs/brand")).unwrap();
        let md_path = tmp_dir.join("README.md");
        let svg_path = tmp_dir.join("docs/brand/lumo-logo.svg");
        let txt_path = tmp_dir.join("secret.txt");
        fs::write(&md_path, b"# Test").unwrap();
        fs::write(&svg_path, b"<svg><circle r=\"5\"/></svg>").unwrap();
        fs::write(&txt_path, b"secret").unwrap();

        let md_url = path_to_file_url(&md_path.to_string_lossy());
        let cfg = Config::default();

        let ok_req = format!(
            r#"{{"cmd":"read_asset","mdFile":"{}","relPath":"docs/brand/lumo-logo.svg"}}"#,
            json_escape(&md_url)
        );
        let ok_resp = handle_native_message(&ok_req, &cfg, || Ok(()));
        assert!(ok_resp.contains(r#""ok":true"#), "ok_resp={}", ok_resp);
        assert!(ok_resp.contains(r#""mime":"image/svg+xml""#), "ok_resp={}", ok_resp);
        assert!(ok_resp.contains(r#""base64":"PHN2Zz48Y2lyY2xlIHI9IjUiLz48L3N2Zz4=""#), "ok_resp={}", ok_resp);

        let trav_req = format!(
            r#"{{"cmd":"read_asset","mdFile":"{}","relPath":"../Windows/win.ini"}}"#,
            json_escape(&md_url)
        );
        let trav_resp = handle_native_message(&trav_req, &cfg, || Ok(()));
        assert!(trav_resp.contains(r#""ok":false"#), "trav_resp={}", trav_resp);

        let nonimg_req = format!(
            r#"{{"cmd":"read_asset","mdFile":"{}","relPath":"secret.txt"}}"#,
            json_escape(&md_url)
        );
        let nonimg_resp = handle_native_message(&nonimg_req, &cfg, || Ok(()));
        assert!(nonimg_resp.contains(r#""ok":false"#), "nonimg_resp={}", nonimg_resp);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_handle_list_dir_filters_and_encodes() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp_dir = env::temp_dir().join(format!("kodabra_list_dir_{}", unique));
        fs::create_dir_all(tmp_dir.join("Sub Folder")).unwrap();
        fs::create_dir_all(tmp_dir.join(".hidden_dir")).unwrap();
        fs::write(tmp_dir.join("book #1.epub"), b"EPUB").unwrap();
        fs::write(tmp_dir.join("novel.fb2.zip"), b"FB2ZIP").unwrap();
        fs::write(tmp_dir.join(".hidden.md"), b"# hidden").unwrap();
        fs::write(tmp_dir.join("cover.jpg"), b"JPEG").unwrap();

        let dir_url = path_to_file_url(&tmp_dir.to_string_lossy());
        let cfg = Config::default();
        let req = format!(
            r#"{{"cmd":"list_dir","dir":"{}"}}"#,
            json_escape(&dir_url)
        );
        let resp = handle_native_message(&req, &cfg, || Ok(()));
        assert!(resp.contains(r#""ok":true"#), "resp={}", resp);
        assert!(resp.contains(r#""entries":["#), "resp={}", resp);
        assert!(resp.contains(r#""name":"Sub Folder","kind":"directory""#), "resp={}", resp);
        assert!(resp.contains(r#""name":"book #1.epub","kind":"file","format":"epub""#), "resp={}", resp);
        assert!(resp.contains(r#""name":"novel.fb2.zip","kind":"file","format":"fb2""#), "resp={}", resp);
        assert!(resp.contains("book%20%231.epub"), "resp={}", resp);
        assert!(!resp.contains(".hidden_dir"), "resp={}", resp);
        assert!(!resp.contains(".hidden.md"), "resp={}", resp);
        assert!(!resp.contains("cover.jpg"), "resp={}", resp);

        let missing_req = format!(
            r#"{{"cmd":"list_dir","dir":"{}"}}"#,
            json_escape(&tmp_dir.join("does_not_exist").to_string_lossy())
        );
        let missing_resp = handle_native_message(&missing_req, &cfg, || Ok(()));
        assert!(missing_resp.contains(r#""ok":false"#), "missing_resp={}", missing_resp);
        assert!(missing_resp.contains("Folder does not exist"), "missing_resp={}", missing_resp);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn open_html_and_missing_status_endpoint_work() {
        let html_bytes = render_open_html(
            "chrome-extension://ext123/viewer/viewer.html",
            "chrome-extension://ext123/icons/formats/pdf.png",
            "http://127.0.0.1:4567/kodabra-status/tok99/missing",
            "Kodabra Reader",
            "Dia",
        );
        let html = String::from_utf8(html_bytes).unwrap();
        assert!(html.contains("name=\"color-scheme\" content=\"only "));
        assert!(html.contains("chrome-extension://ext123/icons/formats/pdf.png"));
        assert!(html.contains("Kodabra Reader extension is not installed"));
        assert!(html.contains("uninstalled or disabled in Dia"));
        assert!(html.contains("http://127.0.0.1:4567/kodabra-status/tok99/missing"));

        let (listener, state) = spawn_loopback_server("ext123".to_string(), "Dia".to_string(), &[]).unwrap();
        let port = state.port;
        let tok = state.token.clone();

        let srv_state = Arc::clone(&state);
        let done = Arc::new(AtomicBool::new(false));
        let srv_done = Arc::clone(&done);
        let handle = thread::spawn(move || {
            while !srv_done.load(Ordering::Relaxed) {
                accept_pending(&listener, &srv_state);
                thread::sleep(Duration::from_millis(10));
            }
        });

        let bad_resp = http_roundtrip(
            port,
            &format!("GET /kodabra-status/wrongtoken/missing HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", port),
        );
        assert!(bad_resp.starts_with("HTTP/1.1 403 Forbidden"), "bad_resp={}", bad_resp);
        assert!(!state.missing_notified.load(Ordering::Relaxed));

        let ok_resp = http_roundtrip(
            port,
            &format!("GET /kodabra-status/{}/missing HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", tok, port),
        );
        assert!(ok_resp.starts_with("HTTP/1.1 204 No Content"), "ok_resp={}", ok_resp);
        assert!(state.missing_notified.load(Ordering::Relaxed));

        done.store(true, Ordering::Relaxed);
        let _ = handle.join();
    }
}
