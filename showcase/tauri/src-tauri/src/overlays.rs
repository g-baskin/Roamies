// The overlays: one see-through, click-through window per screen that the roamies live in, the sidekick moving to the
// screen you're on, the cursor pump that feeds them, and the commands their page calls.
use super::*;

pub(crate) static GENERATION: AtomicUsize = AtomicUsize::new(0);
/// The overlay window the sidekick lives in. It moves to whichever screen the cursor is on.
pub(crate) static SIDEKICK_OVERLAY: Mutex<Option<String>> = Mutex::new(None);
/// The voice helper is drawing the cursor-form sidekick (buddy.swift), so the page needs far fewer cursor updates.
pub(crate) static BUDDY_ON: AtomicBool = AtomicBool::new(false);
/// A drawing is waiting for the user to click a marked control: the cursor loop watches the left button meanwhile.
pub(crate) static INK_WAIT: AtomicBool = AtomicBool::new(false);
/// The cursor is over something clickable in an overlay (a card, its buttons): a click there is on Roamies, not the app below.
pub(crate) static OVERLAY_HOT: AtomicBool = AtomicBool::new(false);

pub(crate) fn is_overlay(label: &str) -> bool {
    label.starts_with("overlay-")
}
pub(crate) fn to_overlays(app: &AppHandle, msg: &Value) {
    if let Some([x, y, w, h]) = point_target(msg) {
        // A drawing: go to the screen the marked thing is on, even if the cursor is elsewhere.
        move_sidekick_to(app, x + w / 2.0, y + h / 2.0);
    } else if starts_interaction(msg) {
        follow_cursor(app);
    }
    if shows_answer(msg) {
        to_voice(app, &json!({ "cmd": "handoff" }));
    }
    let js = format!("window.__roamieHost&&__roamieHost({msg})");
    for (label, w) in app.webview_windows() {
        if is_overlay(&label) {
            let _ = w.eval(&js);
        }
    }
}
/// The Roamie came on screen in this overlay (on), or left it: Esc is held only meanwhile.
#[tauri::command]
pub(crate) fn esc_watch(app: AppHandle, window: WebviewWindow, on: bool) {
    let label = window.label().to_owned();
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || set_esc(&app2, &label, on));
}

/// A drawing's step waits for a click (on), or stopped waiting: the cursor loop reports left-button presses meanwhile.
#[tauri::command]
pub(crate) fn ink_wait(on: bool) {
    INK_WAIT.store(on, Ordering::Relaxed);
}

/// Whether the left mouse button is down right now, anywhere on screen. Polling the button state needs no extra
/// permission (unlike an event tap), and only runs while a drawing waits for a click.
#[cfg(target_os = "macos")]
pub(crate) fn left_button_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }
    // kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft
    unsafe { CGEventSourceButtonState(0, 0) }
}
#[cfg(target_os = "windows")]
pub(crate) fn left_button_down() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    // VK_LBUTTON; the high bit is set while it's held.
    unsafe { (GetAsyncKeyState(0x01) as u16 & 0x8000) != 0 }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn left_button_down() -> bool {
    false
}

/// Windows: leaves an overlay out of every capture, so Roamies never shows up in its own screenshots, area snaps
/// or the pictures it reads text from.
#[cfg(target_os = "windows")]
pub(crate) fn exclude_from_capture(w: &WebviewWindow) {
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: isize, affinity: u32) -> i32;
    }
    // WDA_EXCLUDEFROMCAPTURE (Windows 10 2004 and later).
    if let Ok(h) = w.hwnd() {
        unsafe { SetWindowDisplayAffinity(h.0 as isize, 0x11) };
    }
}

/// Cursor entered or left something clickable: flip click-through.
#[tauri::command]
pub(crate) fn set_hot(window: WebviewWindow, hot: bool) {
    OVERLAY_HOT.store(hot, Ordering::Relaxed);
    let _ = window.set_ignore_cursor_events(!hot);
}

/// macOS: hand the cursor-form sidekick to the voice helper to draw while it just follows the cursor (on: true, with
/// its picture, motion and follow rules in this overlay's CSS px), or take it back (on: false). False when there's no
/// helper to draw it, so the page keeps drawing it itself.
#[tauri::command]
pub(crate) fn buddy(app: AppHandle, window: WebviewWindow, msg: Value) -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut msg = msg;
        let on = msg.get("on").and_then(Value::as_bool) == Some(true);
        if app.state::<Voice>().0.lock().unwrap().is_none() {
            BUDDY_ON.store(false, Ordering::Relaxed);
            return false;
        }
        if on {
            // Page px to global points: one points space across screens on macOS.
            let (Ok(pos), Ok(scale)) = (window.inner_position(), window.scale_factor()) else { return false };
            let o = pos.to_logical::<f64>(scale);
            for (k, d) in [("x", o.x), ("l", o.x), ("r", o.x), ("y", o.y), ("t", o.y), ("b", o.y)] {
                if let Some(v) = msg.get(k).and_then(Value::as_f64) {
                    msg[k] = json!(v + d);
                }
            }
        }
        BUDDY_ON.store(on, Ordering::Relaxed);
        msg["cmd"] = json!("buddy");
        to_voice(&app, &msg);
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window, msg);
        false
    }
}

/// Voice helper news about the natively drawn sidekick, for the page that owns it.
pub(crate) fn to_sidekick_buddy(app: &AppHandle, msg: &Value) {
    if msg.get("state").and_then(Value::as_str) != Some("shown") {
        BUDDY_ON.store(false, Ordering::Relaxed);
    }
    let js = format!("window.__roamieBuddy&&__roamieBuddy({msg})");
    for (label, w) in app.webview_windows() {
        if is_overlay(&label) {
            let _ = w.eval(&js);
        }
    }
}
/// The input bubble needs keystrokes: make the overlay key while typing, then hand focus back.
#[tauri::command]
pub(crate) fn set_typing(app: AppHandle, window: WebviewWindow, on: bool) {
    let _ = window.set_focusable(on);
    if on {
        let _ = window.set_focus();
        // Opened from a hotkey (e.g. after an area snap), Roamies isn't the active app and macOS 14+
        // ignores plain focus requests, so make the overlay key directly, then ask to activate.
        #[cfg(target_os = "macos")]
        if let Ok(p) = window.ns_window() {
            let p = p as usize;
            let _ = app.run_on_main_thread(move || unsafe {
                use objc2::runtime::{AnyObject, Bool};
                use objc2::{class, msg_send};
                let win = p as *mut AnyObject;
                let _: () = msg_send![win, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()];
                let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let _: () = msg_send![ns_app, activateIgnoringOtherApps: Bool::YES];
            });
        }
    } else {
        #[cfg(target_os = "macos")]
        let _ = app.run_on_main_thread(|| unsafe {
            use objc2::runtime::AnyObject;
            use objc2::{class, msg_send};
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, deactivate];
        });
    }
    let _ = &app;
}
// ---------- overlays ----------

/// Messages that make the sidekick appear or start something new (not the stream of an answer under way).
pub(crate) fn starts_interaction(msg: &Value) -> bool {
    let kind = msg.get("kind").and_then(Value::as_str);
    let ty = |k: &str| msg.get(k).and_then(Value::as_str);
    match kind {
        Some("summon" | "say" | "ask" | "list") => true,
        Some("voice") => ty("type") == Some("state") && ty("state") == Some("listening"),
        Some("agent") => msg.pointer("/e/type").and_then(Value::as_str) == Some("start"),
        _ => false,
    }
}

/// The first thing of an answer that appears on screen: the listening pill by the cursor makes way for it.
/// (The turn's start isn't one: the pill's dots are what shows while it thinks.)
pub(crate) fn shows_answer(msg: &Value) -> bool {
    match msg.get("kind").and_then(Value::as_str) {
        Some("summon" | "say" | "ask" | "list") => true,
        Some("agent") => match msg.pointer("/e/type").and_then(Value::as_str) {
            Some("tool") => msg.pointer("/e/anim").is_some_and(|a| !a.is_null()),
            Some("text" | "emote" | "draw" | "act_start" | "trail" | "done" | "error") => true,
            _ => false,
        },
        _ => false,
    }
}

/// The cursor in global points (macOS) or physical pixels (Windows): the units monitor_from_point takes.
pub(crate) fn cursor_global(app: &AppHandle) -> Option<(f64, f64)> {
    let cur = app.cursor_position().ok()?;
    let s = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
    Some(cursor_from_raw(cur.x, cur.y, s))
}

/// macOS reports the cursor in points times the main screen's scale; Windows in physical pixels as is.
pub(crate) fn cursor_from_raw(x: f64, y: f64, primary_scale: f64) -> (f64, f64) {
    if cfg!(target_os = "macos") {
        (x / primary_scale, y / primary_scale)
    } else {
        let _ = primary_scale;
        (x, y)
    }
}

/// The first thing a drawing marks on the real screen, [x, y, w, h] in global screen points.
pub(crate) fn point_target(msg: &Value) -> Option<[f64; 4]> {
    if msg.get("kind").and_then(Value::as_str) != Some("agent") || msg.pointer("/e/type").and_then(Value::as_str) != Some("draw") {
        return None;
    }
    let beats = msg.pointer("/e/beats")?.as_array()?;
    let rect = beats
        .iter()
        .filter_map(|b| b.get("marks")?.as_array())
        .flatten()
        .find_map(|m| m.pointer("/at/rect")?.as_array().cloned())?;
    let v: Vec<f64> = rect.iter().filter_map(Value::as_f64).collect();
    (v.len() == 4).then(|| [v[0], v[1], v[2], v[3]])
}

/// Move the sidekick's overlay to the screen the cursor is on, so it pops up where you're working.
pub(crate) fn follow_cursor(app: &AppHandle) {
    if let Some((x, y)) = cursor_global(app) {
        move_sidekick_to(app, x, y);
    }
}

/// Move the sidekick's overlay to the screen containing (x, y) (cursor_global's units), if it isn't there.
pub(crate) fn move_sidekick_to(app: &AppHandle, x: f64, y: f64) {
    let Some(label) = SIDEKICK_OVERLAY.lock().unwrap().clone() else { return };
    let Some(w) = app.get_webview_window(&label) else { return };
    let Ok(Some(mon)) = app.monitor_from_point(x, y) else { return };
    if let Ok(Some(now)) = w.current_monitor() {
        if now.position() == mon.position() && now.size() == mon.size() {
            return;
        }
    }
    // Logical on macOS (one points space across screens); physical on Windows, where a logical size
    // would be converted with the old screen's scale.
    #[cfg(target_os = "macos")]
    {
        let s = mon.scale_factor();
        let _ = w.set_position(mon.position().to_logical::<f64>(s));
        let _ = w.set_size(mon.size().to_logical::<f64>(s));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = w.set_position(*mon.position());
        let _ = w.set_size(*mon.size());
    }
    let _ = w.eval(safe_js(&mon));
    let _ = w.eval("window.__roamieMoved&&__roamieMoved()");
}

pub(crate) fn build_overlays(app: &AppHandle) -> tauri::Result<()> {
    for (label, w) in app.webview_windows() {
        if is_overlay(&label) {
            w.destroy()?;
        }
    }
    let gen = GENERATION.fetch_add(1, Ordering::Relaxed);
    let monitors = app.available_monitors()?;
    let ids = app.state::<Roster>().0.lock().unwrap().clone();
    let n = monitors.len().max(1);
    for (i, mon) in monitors.iter().enumerate() {
        let mine: Vec<String> = ids.iter().enumerate().filter(|(j, _)| j % n == i).map(|(_, id)| format!("{id:?}")).collect();
        if mine.is_empty() {
            continue;
        }
        let scale = mon.scale_factor();
        let pos = mon.position().to_logical::<f64>(scale);
        let size = mon.size().to_logical::<f64>(scale);
        let init = format!("window.ROAMIE_ONLY=[{}];window.ROAMIE_AUTOSOUND=true;window.ROAMIE_UNIT=400;", mine.join(","));
        let label = format!("overlay-{gen}-{i}");
        if mine.iter().any(|id| id == "\"sidekick\"") {
            *SIDEKICK_OVERLAY.lock().unwrap() = Some(label.clone());
        }
        let w = WebviewWindowBuilder::new(app, label, WebviewUrl::App("desktop.html".into()))
            .title("Roamies")
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .position(pos.x, pos.y)
            .inner_size(size.width, size.height)
            .initialization_script(init)
            .build()?;
        w.set_ignore_cursor_events(true)?;
        #[cfg(target_os = "macos")]
        full_frame_rate(&w);
        #[cfg(target_os = "windows")]
        exclude_from_capture(&w);
    }
    Ok(())
}

/// WebKit caps page animation frames near 60 fps; on a 120 Hz screen that makes following the cursor
/// visibly coarser than a native overlay, so the overlays lift the cap (a WebKit feature flag; a no-op
/// if this WebKit doesn't have it).
#[cfg(target_os = "macos")]
pub(crate) fn full_frame_rate(w: &WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        use objc2::{msg_send, sel};
        let Some(cls) = AnyClass::get(c"WKPreferences") else { return };
        let ok: Bool = msg_send![cls, respondsToSelector: sel!(_features)];
        if !ok.as_bool() {
            return;
        }
        let web = wv.inner() as *mut AnyObject;
        let cfg: *mut AnyObject = msg_send![web, configuration];
        let prefs: *mut AnyObject = msg_send![cfg, preferences];
        let can: Bool = msg_send![prefs, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if prefs.is_null() || !can.as_bool() {
            return;
        }
        let feats: *mut AnyObject = msg_send![cls, _features];
        let n: usize = msg_send![feats, count];
        for i in 0..n {
            let f: *mut AnyObject = msg_send![feats, objectAtIndex: i];
            let key: *mut AnyObject = msg_send![f, key];
            if key.is_null() {
                continue;
            }
            let c: *const std::ffi::c_char = msg_send![key, UTF8String];
            if !c.is_null() && std::ffi::CStr::from_ptr(c).to_bytes() == b"PreferPageRenderingUpdatesNear60FPSEnabled" {
                let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: f];
            }
        }
    });
}

/// Edges of a monitor covered by the menu bar, Dock or taskbar, in CSS px, as a JS call.
pub(crate) fn safe_js(mon: &tauri::Monitor) -> String {
    let s = mon.scale_factor();
    let (p, z, wa) = (mon.position(), mon.size(), mon.work_area());
    let top = (wa.position.y - p.y).max(0) as f64 / s;
    let left = (wa.position.x - p.x).max(0) as f64 / s;
    let bottom = ((p.y + z.height as i32) - (wa.position.y + wa.size.height as i32)).max(0) as f64 / s;
    let right = ((p.x + z.width as i32) - (wa.position.x + wa.size.width as i32)).max(0) as f64 / s;
    // origin: this screen's top-left in global points, so the page can place things given in screen
    // coordinates (like the window being captured).
    let (ox, oy) = (p.x as f64 / s, p.y as f64 / s);
    format!("window.__roamieSafe&&__roamieSafe({{top:{top:.0},left:{left:.0},bottom:{bottom:.0},right:{right:.0},ox:{ox:.0},oy:{oy:.0}}})")
}

// ~120 Hz (so a fresh position is ready for every frame, even on 120 Hz screens): hand each overlay the
// cursor in its own CSS pixels. Every ~2 s, refresh the safe area (the Dock can move, auto-hide or resize).
// Each sample carries the time it was read (ms since launch), so the overlay can replay the cursor's path at an
// even pace instead of whenever samples happen to arrive (which made the Sidekick stutter when following it).
pub(crate) fn pump_cursor(app: AppHandle) {
    let mut n: u32 = 0;
    let mut primary_scale = 1.0;
    let start = std::time::Instant::now();
    let mut next = start;
    let mut sent: std::collections::HashMap<String, (f64, f64)> = std::collections::HashMap::new();
    let mut last_raw = (f64::NAN, f64::NAN);
    let mut was_down = false;
    thread::spawn(move || loop {
        // A steady 8 ms beat (sleep alone drifts and bunches samples up).
        next += Duration::from_millis(8);
        let now = std::time::Instant::now();
        if next > now {
            thread::sleep(next - now);
        } else {
            next = now;
        }
        n = n.wrapping_add(1);
        // A drawing waits for a click: report each press (where, when) to the overlays, which check it hit the mark.
        if INK_WAIT.load(Ordering::Relaxed) {
            let down = left_button_down();
            if down && !was_down {
                if let Ok(raw) = app.cursor_position() {
                    let cur = cursor_from_raw(raw.x, raw.y, primary_scale);
                    let t = start.elapsed().as_secs_f64() * 1000.0;
                    for (label, w) in app.webview_windows() {
                        if !is_overlay(&label) {
                            continue;
                        }
                        let (Ok(pos), Ok(scale)) = (w.inner_position(), w.scale_factor()) else { continue };
                        #[cfg(target_os = "macos")]
                        let (x, y) = {
                            let o = pos.to_logical::<f64>(scale);
                            (cur.0 - o.x, cur.1 - o.y)
                        };
                        #[cfg(not(target_os = "macos"))]
                        let (x, y) = ((cur.0 - pos.x as f64) / scale, (cur.1 - pos.y as f64) / scale);
                        let _ = w.eval(format!("window.__roamieClick&&__roamieClick({x:.1},{y:.1},{t:.1})"));
                    }
                }
            }
            was_down = down;
        } else {
            was_down = false;
        }
        // The voice helper draws the following sidekick itself: the page only needs the cursor for its own bookkeeping.
        if BUDDY_ON.load(Ordering::Relaxed) && n % 4 != 1 {
            continue;
        }
        // Each monitor query is a round trip to the main thread, so the main screen's scale is looked up rarely.
        if n % 240 == 1 {
            primary_scale = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
        }
        let Ok(raw) = app.cursor_position() else { continue };
        // Cursor still: nothing new to send, so skip the per-window lookups (each is a main-thread round trip).
        if (raw.x, raw.y) == last_raw && n % 240 != 1 {
            continue;
        }
        last_raw = (raw.x, raw.y);
        let cur = cursor_from_raw(raw.x, raw.y, primary_scale);
        for (label, w) in app.webview_windows() {
            if !is_overlay(&label) {
                continue;
            }
            if n % 240 == 1 {
                if let Ok(Some(mon)) = w.current_monitor() {
                    let _ = w.eval(safe_js(&mon));
                }
            }
            let (Ok(pos), Ok(scale)) = (w.inner_position(), w.scale_factor()) else { continue };
            // In the overlay's CSS px. macOS: global points minus the window's origin in points (screens
            // can have different scales). Windows: physical pixels, scaled by this window's screen.
            #[cfg(target_os = "macos")]
            let (x, y) = {
                let o = pos.to_logical::<f64>(scale);
                (cur.0 - o.x, cur.1 - o.y)
            };
            #[cfg(not(target_os = "macos"))]
            let (x, y) = ((cur.0 - pos.x as f64) / scale, (cur.1 - pos.y as f64) / scale);
            if sent.get(&label) == Some(&(x, y)) {
                continue;
            }
            sent.insert(label.clone(), (x, y));
            let t = start.elapsed().as_secs_f64() * 1000.0;
            let _ = w.eval(format!("window.__roamiePtr&&__roamiePtr({x:.1},{y:.1},{t:.1})"));
        }
    });
}
