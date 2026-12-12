use std::ffi::c_void;
use std::ptr::null_mut;

#[link(name = "gdi32")]
extern "system" {
    fn SetEnhMetaFileBits(size: u32, data: *const u8) -> *mut c_void;
    fn DeleteEnhMetaFile(handle: *mut c_void) -> i32;
}
#[link(name = "user32")]
extern "system" {
    fn OpenClipboard(owner: *mut c_void) -> i32;
    fn EmptyClipboard() -> i32;
    fn CloseClipboard() -> i32;
    fn SetClipboardData(format: u32, data: *mut c_void) -> *mut c_void;
    fn CreateWindowExW(
        ex: u32,
        class: *const u16,
        title: *const u16,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: *mut c_void,
        menu: *mut c_void,
        instance: *mut c_void,
        param: *mut c_void,
    ) -> *mut c_void;
    fn DestroyWindow(window: *mut c_void) -> i32;
}

pub fn copy(hex: &str) -> bool {
    if hex.len() < 216 || hex.len() % 2 != 0 || !hex.is_ascii() {
        return false;
    }
    let Ok(bytes) = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16))
        .collect::<Result<Vec<_>, _>>()
    else {
        return false;
    };
    if &bytes[40..44] != b" EMF" || bytes[48..52] != (bytes.len() as u32).to_le_bytes() {
        return false;
    }
    unsafe {
        let emf = SetEnhMetaFileBits(bytes.len() as u32, bytes.as_ptr());
        if emf.is_null() {
            return false;
        }
        let class = super::to_wide("STATIC");
        let owner = CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
        );
        let mut copied = false;
        if !owner.is_null() {
            if OpenClipboard(owner) != 0 {
                copied = EmptyClipboard() != 0 && !SetClipboardData(14, emf).is_null();
                CloseClipboard();
            }
            DestroyWindow(owner);
        }
        if !copied {
            DeleteEnhMetaFile(emf);
        }
        copied
    }
}
