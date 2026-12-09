//! Hooks are installed only for the active recording and never swallow input.
use super::{Session, model::InputEvent};
use std::sync::{
    Arc, Weak,
    atomic::{AtomicBool, Ordering},
};
use windows::Win32::{
    Foundation::{LPARAM, LRESULT, POINT, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, GetKeyNameTextW},
        WindowsAndMessaging::*,
    },
};
thread_local! { static SESSION: std::cell::RefCell<Weak<Session>> = const { std::cell::RefCell::new(Weak::new()) }; }

fn record(make: impl FnOnce(f64, &Session) -> Option<InputEvent>) {
    let Some(session) = SESSION.with(|s| s.borrow().upgrade()) else {
        return;
    };
    let Ok(mut data) = session.data.try_lock() else {
        return;
    };
    if data.phase != "recording" {
        return;
    }
    let time = data.clock.as_ref().map_or(0., |c| c.elapsed());
    if let Some(event) = make(time, &session)
        && data.events.len() < 500_000 {
            data.events.push(event);
        }
}
unsafe extern "system" fn mouse(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0 {
        let button = match message.0 as u32 {
            WM_LBUTTONDOWN => 1,
            WM_RBUTTONDOWN => 2,
            WM_MBUTTONDOWN => 3,
            _ => 0,
        };
        if button != 0 {
            let e = unsafe { &*(data.0 as *const MSLLHOOKSTRUCT) };
            let mut pid = 0;
            unsafe {
                GetWindowThreadProcessId(WindowFromPoint(e.pt), Some(&mut pid));
            }
            if pid == std::process::id() {
                return unsafe { CallNextHookEx(None, code, message, data) };
            }
            record(|time, s| {
                let x = e.pt.x - s.region.x;
                let y = e.pt.y - s.region.y;
                (x >= 0 && y >= 0 && x < s.region.width as i32 && y < s.region.height as i32)
                    .then_some(InputEvent::Click { time, x, y, button })
            });
        }
    }
    unsafe { CallNextHookEx(None, code, message, data) }
}
unsafe extern "system" fn keyboard(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0 && matches!(message.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
        }
        if pid == std::process::id() {
            return unsafe { CallNextHookEx(None, code, message, data) };
        }
        let e = unsafe { &*(data.0 as *const KBDLLHOOKSTRUCT) };
        if !matches!(e.vkCode,0x10..=0x12|0x5b|0x5c|0xa0..=0xa5) {
            record(|time, s| {
                if !s.record_keys.load(Ordering::Acquire) {
                    return None;
                }
                let down = |key| unsafe { GetAsyncKeyState(key) } < 0;
                let ctrl = down(0x11);
                let alt = down(0x12);
                let shift = down(0x10);
                let win = down(0x5b) || down(0x5c);
                let key = match e.vkCode {
                    0x08 => "Backspace".into(),
                    0x0d => "Enter".into(),
                    0x1b => "Esc".into(),
                    0x20 => "Space".into(),
                    0x09 => "Tab".into(),
                    0x25 => "Left".into(),
                    0x26 => "Up".into(),
                    0x27 => "Right".into(),
                    0x28 => "Down".into(),
                    _ => {
                        let mut text = [0u16; 80];
                        let mut bits = (e.scanCode << 16) as i32;
                        if e.flags.contains(LLKHF_EXTENDED) {
                            bits |= 1 << 24;
                        }
                        let count = unsafe { GetKeyNameTextW(bits, &mut text) };
                        if count <= 0 {
                            return None;
                        }
                        String::from_utf16_lossy(&text[..count as usize])
                    }
                };
                let mut label = String::new();
                for (on, prefix) in [
                    (ctrl, "Ctrl+"),
                    (alt, "Alt+"),
                    (shift, "Shift+"),
                    (win, "Win+"),
                ] {
                    if on {
                        label += prefix;
                    }
                }
                label += &key;
                let plain = !ctrl
                    && !alt
                    && !win
                    && (matches!(e.vkCode,0x30..=0x5a|0x60..=0x6f|0xba..=0xe2) || e.vkCode == 0x20);
                Some(InputEvent::Key { time, label, plain })
            });
        }
    }
    unsafe { CallNextHookEx(None, code, message, data) }
}
pub struct Hooks {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Hooks {
    pub fn start(session: &Arc<Session>) -> crate::error::Result<Self> {
        let session = Arc::downgrade(session);
        let stop = Arc::new(AtomicBool::new(false));
        let cancel = stop.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let thread = std::thread::spawn(move || unsafe {
            SESSION.with(|s| *s.borrow_mut() = session);
            let m = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), None, 0);
            let k = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), None, 0);
            match (m, k) {
                (Ok(m), Ok(k)) => {
                    let _ = tx.send(Ok(()));
                    let mut msg = MSG::default();
                    while !cancel.load(Ordering::Acquire) {
                        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                            let _ = TranslateMessage(&msg);
                            DispatchMessageW(&msg);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(4));
                    }
                    let _ = UnhookWindowsHookEx(m);
                    let _ = UnhookWindowsHookEx(k);
                }
                (m, k) => {
                    if let Ok(m) = m {
                        let _ = UnhookWindowsHookEx(m);
                    }
                    if let Ok(k) = k {
                        let _ = UnhookWindowsHookEx(k);
                    }
                    let _ = tx.send(Err("无法启用键鼠录制".into()));
                }
            }
        });
        match rx.recv().map_err(crate::error::Error::io)? {
            Ok(()) => Ok(Self {
                stop,
                thread: Some(thread),
            }),
            Err(error) => {
                let _ = thread.join();
                Err(error)
            }
        }
    }
}
impl Drop for Hooks {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}
pub fn cursor(region: super::model::Region) -> Option<[i32; 2]> {
    let mut point = POINT::default();
    unsafe {
        GetCursorPos(&mut point).ok()?;
    }
    let x = point.x - region.x;
    let y = point.y - region.y;
    (x >= 0 && y >= 0 && x < region.width as i32 && y < region.height as i32).then_some([x, y])
}
