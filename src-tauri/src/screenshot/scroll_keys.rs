//! Scroll-capture shortcuts keep working while the target application has focus.
use crate::sync_ext::{MutexExt, RwLockExt};
use crate::{builtin_shortcuts, state::AppState};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering},
    LazyLock, RwLock,
};
use tauri::{Emitter, Manager};
use windows::Win32::{
    Foundation::{LPARAM, LRESULT, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
        },
        WindowsAndMessaging::*,
    },
};
static THREAD: AtomicU32 = AtomicU32::new(0);
static PRESSED: [AtomicBool; 256] = [const { AtomicBool::new(false) }; 256];
static SUSPENDED: AtomicBool = AtomicBool::new(false);
static MIXED: AtomicBool = AtomicBool::new(true);
static TAP: AtomicU8 = AtomicU8::new(0);
static TAP_BLOCKED: AtomicBool = AtomicBool::new(false);
pub async fn wait_stopped() -> crate::error::Result<()> {
    for _ in 0..100 {
        if THREAD.load(Ordering::Acquire) == 0 {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    Err("长截图键盘会话尚未结束".into())
}
static BINDINGS: LazyLock<RwLock<Vec<(usize, builtin_shortcuts::Chord)>>> =
    LazyLock::new(|| RwLock::new(vec![]));
pub struct DialogGuard;
pub fn suspend_for_dialog() -> DialogGuard {
    SUSPENDED.store(true, Ordering::Release);
    TAP.store(0, Ordering::Release);
    TAP_BLOCKED.store(false, Ordering::Release);
    for pressed in &PRESSED {
        pressed.store(false, Ordering::Release);
    }
    DialogGuard
}
impl Drop for DialogGuard {
    fn drop(&mut self) {
        SUSPENDED.store(false, Ordering::Release);
    }
}
pub fn settings_changed(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.settings.lock_unpoisoned();
    MIXED.store(settings.builtin_numpad_mixed, Ordering::Release);
    let mixed = settings.builtin_numpad_mixed;
    let bindings = builtin_shortcuts::actions()
        .iter()
        .enumerate()
        .filter(|(_, action)| action.group == "scroll")
        .flat_map(|(index, action)| {
            builtin_shortcuts::keys(action, &settings.builtin_shortcuts)
                .iter()
                .filter_map(move |key| {
                    builtin_shortcuts::parse(key, "")
                        .ok()
                        .map(|chord| (index, chord.normalized(mixed)))
                })
        })
        .collect();
    *BINDINGS.write_unpoisoned() = bindings;
}
const ACTION: u32 = WM_APP + 4;
fn dispatch(index: usize) {
    let _ = unsafe {
        PostThreadMessageW(
            THREAD.load(Ordering::Acquire),
            ACTION,
            WPARAM(index),
            LPARAM(0),
        )
    };
}
unsafe extern "system" fn mouse_hook(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0
        && matches!(
            message.0 as u32,
            WM_LBUTTONDOWN
                | WM_RBUTTONDOWN
                | WM_MBUTTONDOWN
                | WM_XBUTTONDOWN
                | WM_MOUSEWHEEL
                | WM_MOUSEHWHEEL
        )
    {
        TAP.store(0, Ordering::Release);
        TAP_BLOCKED.store(true, Ordering::Release);
    }
    unsafe { CallNextHookEx(None, code, message, data) }
}
unsafe extern "system" fn hook(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0
        && !SUSPENDED.load(Ordering::Acquire)
        && matches!(
            message.0 as u32,
            WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP
        )
    {
        let event = unsafe { &*(data.0 as *const KBDLLHOOKSTRUCT) };
        let down = |key: u16| unsafe { GetAsyncKeyState(i32::from(key)) } < 0;
        let modifiers = u8::from(down(VK_CONTROL.0))
            | (u8::from(down(VK_MENU.0)) << 1)
            | (u8::from(down(VK_SHIFT.0)) << 2)
            | (u8::from(down(VK_LWIN.0) || down(VK_RWIN.0)) << 3);
        let bit = match event.vkCode {
            0x11 | 0xa2 | 0xa3 => 1,
            0x12 | 0xa4 | 0xa5 => 2,
            0x10 | 0xa0 | 0xa1 => 4,
            0x5b | 0x5c => 8,
            _ => 0,
        };
        let up = matches!(message.0 as u32, WM_KEYUP | WM_SYSKEYUP);
        if bit != 0 {
            if up {
                let tap = TAP.swap(0, Ordering::AcqRel);
                if tap != 0 && !TAP_BLOCKED.load(Ordering::Acquire)
                    && let Some((index, _)) = BINDINGS
                        .read()
                        .unwrap()
                        .iter()
                        .find(|(_, chord)| chord.vk == 0 && chord.modifiers == tap)
                    {
                        dispatch(*index);
                    }
                if modifiers & !bit == 0 {
                    TAP_BLOCKED.store(false, Ordering::Release);
                }
            } else {
                if modifiers == 0 {
                    TAP_BLOCKED.store(false, Ordering::Release);
                }
                if !TAP_BLOCKED.load(Ordering::Acquire) {
                    TAP.store(modifiers | bit, Ordering::Release);
                }
            }
        } else if !up {
            TAP.store(0, Ordering::Release);
            TAP_BLOCKED.store(true, Ordering::Release);
        }
        if let Some(pressed) = PRESSED.get(event.vkCode as usize) {
            if matches!(message.0 as u32, WM_KEYUP | WM_SYSKEYUP) {
                if pressed.swap(false, Ordering::AcqRel) {
                    return LRESULT(1);
                }
            } else if pressed.load(Ordering::Acquire) {
                return LRESULT(1);
            } else {
                let extended = event.flags.contains(LLKHF_EXTENDED);
                let pressed_chord = builtin_shortcuts::Chord {
                    modifiers,
                    vk: event.vkCode,
                    extended: Some(extended),
                }
                .normalized(MIXED.load(Ordering::Acquire));
                let action = BINDINGS
                    .read()
                    .unwrap()
                    .iter()
                    .find(|(_, chord)| {
                        chord.vk != 0
                            && chord.vk == pressed_chord.vk
                            && chord.modifiers == modifiers
                            && chord
                                .extended
                                .is_none_or(|value| Some(value) == pressed_chord.extended)
                    })
                    .map(|(index, _)| *index);
                if let Some(index) = action {
                    pressed.store(true, Ordering::Release);
                    dispatch(index);
                    return LRESULT(1);
                }
            }
        }
    }
    unsafe { CallNextHookEx(None, code, message, data) }
}
pub fn start(
    app: tauri::AppHandle,
    label: String,
    cancellation: tokio_util::sync::CancellationToken,
) -> crate::error::Result<()> {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("bshot-scroll-shortcuts".into())
        .spawn(move || unsafe {
            let mut message = MSG::default();
            let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE);
            let thread = GetCurrentThreadId();
            if THREAD
                .compare_exchange(0, thread, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                let _ = sender.send(Err(crate::error::Error::from("长截图键盘会话尚未结束")));
                return;
            }
            settings_changed(&app);
            let handle = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), None, 0) {
                Ok(handle) => handle,
                Err(error) => {
                    THREAD.store(0, Ordering::Release);
                    let _ = sender.send(Err(crate::error::Error::io(error)));
                    return;
                }
            };
            TAP.store(0, Ordering::Release);
            TAP_BLOCKED.store(false, Ordering::Release);
            let mouse = match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), None, 0) {
                Ok(handle) => handle,
                Err(error) => {
                    let _ = UnhookWindowsHookEx(handle);
                    THREAD.store(0, Ordering::Release);
                    let _ = sender.send(Err(crate::error::Error::io(error)));
                    return;
                }
            };
            let _ = sender.send(Ok(()));
            tauri::async_runtime::spawn(async move {
                cancellation.cancelled().await;
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            });
            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                if message.message == ACTION
                    && let Some(action) = builtin_shortcuts::actions().get(message.wParam.0) {
                        if action.id == "scroll.cancel" {
                            crate::screen_selection::cancel_host(&app);
                            break;
                        }
                        let _ = app.emit_to(&label, "scroll-action", &action.id);
                    }
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            let _ = UnhookWindowsHookEx(handle);
            let _ = UnhookWindowsHookEx(mouse);
            for pressed in &PRESSED {
                pressed.store(false, Ordering::Release);
            }
            THREAD.store(0, Ordering::Release);
        })
        .map_err(crate::error::Error::io)?;
    receiver.recv().map_err(crate::error::Error::io)?
}
