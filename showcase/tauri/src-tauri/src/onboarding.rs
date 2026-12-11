// The setup guide window: opening it (with a Dock icon meanwhile), bringing it forward, its window commands, and the
// Sidekick's drop-in under the tray icon when it's done.
use super::*;

/// The setup guide is open: voice events go to it (for the "try it" test) instead of the agent.
pub(crate) static ONBOARDING: AtomicBool = AtomicBool::new(false);
pub(crate) const ONBOARDING_LABEL: &str = "onboarding";
pub(crate) fn to_onboarding(app: &AppHandle, msg: &Value) {
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.eval(format!("window.__onboard&&__onboard({msg})"));
    }
}
/// The guide calls this once its page has loaded: by then the window is really on screen, so
/// putting it on top sticks (doing it at creation time loses to whatever app is frontmost).
#[tauri::command]
pub(crate) fn focus_guide(app: AppHandle) {
    activate_app(&app);
}

/// The guide steps aside while its showcase draws on the desktop (on: true), so no card lands on it, then comes back.
#[tauri::command]
pub(crate) fn guide_aside(app: AppHandle, on: bool) {
    let Some(w) = app.get_webview_window(ONBOARDING_LABEL) else { return };
    if on {
        let _ = w.hide();
    } else {
        let _ = w.show();
        let _ = w.set_focus();
        activate_app(&app);
    }
}

/// The guide hides its title bar, so its top strip calls this to move the window.
#[tauri::command]
pub(crate) fn drag_window(window: WebviewWindow) {
    let _ = window.start_dragging();
}

/// Screen Recording only takes effect after a relaunch. The guide reopens on the same step after.
#[tauri::command]
pub(crate) fn relaunch(app: AppHandle) {
    app.restart();
}
/// Closes the guide without the drop-in (the chat-only guide is done).
#[tauri::command]
pub(crate) fn guide_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.close();
    }
}

/// Finishes the guide: closes it and has the Sidekick drop in right under the tray icon.
#[tauri::command]
pub(crate) fn onboarding_finish(app: AppHandle, text: String) {
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.close();
    }
    let tray = app.tray_by_id("roamies").and_then(|t| t.rect().ok().flatten());
    let app2 = app.clone();
    // Let the guide window finish closing first, so the drop-in is the only thing moving.
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(350));
        let app3 = app2.clone();
        let _ = app2.run_on_main_thread(move || intro_at_tray(&app3, tray, &text));
    });
}

pub(crate) fn intro_at_tray(app: &AppHandle, tray: Option<tauri::Rect>, text: &str) {
    let overlays: Vec<WebviewWindow> = app.webview_windows().into_iter().filter(|(l, _)| is_overlay(l)).map(|(_, w)| w).collect();
    // Tray icon centre in physical px; without it, aim for the right end of the main screen's menu bar.
    let point = tray.map(|r| {
        let s = 1.0;
        let p = r.position.to_physical::<f64>(s);
        let z = r.size.to_physical::<f64>(s);
        (p.x + z.width / 2.0, p.y + z.height / 2.0)
    });
    for w in &overlays {
        let (Ok(pos), Ok(size), Ok(scale)) = (w.inner_position(), w.inner_size(), w.scale_factor()) else { continue };
        let (x0, y0, x1) = (pos.x as f64, pos.y as f64, pos.x as f64 + size.width as f64);
        let x = match point {
            Some((px, py)) if px >= x0 && px < x1 && py >= y0 - 50.0 && py < y0 + size.height as f64 => (px - x0) / scale,
            Some(_) => continue,
            None => size.width as f64 / scale - 120.0,
        };
        let msg = json!({ "kind": "intro", "x": x, "text": text });
        let _ = w.eval(format!("window.__roamieHost&&__roamieHost({msg})"));
        return;
    }
}
// ---------- setup guide window ----------

/// While the setup guide is open Roamies is a normal app (Dock icon, ⌘Tab), so it's easy to get
/// back to after a trip to System Settings. Otherwise it lives only in the menu bar.
pub(crate) fn set_dock(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
        if let Err(e) = app.set_activation_policy(policy) {
            eprintln!("dock icon {}: {e}", if visible { "on" } else { "off" });
        }
    }
    let _ = (app, visible);
}

/// The setup guide, or (mode "chat") just its get-to-know-you chat. If it's already open, it's brought forward
/// and told which part to show.
pub(crate) fn open_onboarding(app: &AppHandle, mode: Option<&str>) {
    set_dock(app, true);
    let chat = mode == Some("chat");
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.show();
        let _ = w.set_focus();
        activate_app(app);
        if chat {
            to_onboarding(app, &json!({ "kind": "mode", "mode": "chat" }));
        }
        return;
    }
    let url = if chat { "onboarding/index.html?mode=chat" } else { "onboarding/index.html" };
    let mut b = WebviewWindowBuilder::new(app, ONBOARDING_LABEL, WebviewUrl::App(url.into()))
        .title(if chat { "Get to know you" } else { "Welcome to Roamies" })
        .inner_size(780.0, 540.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .center()
        .focused(true)
        .background_color(tauri::window::Color(5, 16, 18, 255));
    #[cfg(target_os = "macos")]
    {
        b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    match b.build() {
        Ok(w) => {
            ONBOARDING.store(true, Ordering::Relaxed);
            let app2 = app.clone();
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::Destroyed = e {
                    ONBOARDING.store(false, Ordering::Relaxed);
                    stop_perm_guide(&app2);
                    set_dock(&app2, false);
                    to_sidecar(&app2, &json!({ "type": "ob_closed" }));
                }
            });
            activate_app(app);
        }
        Err(e) => {
            set_dock(app, false);
            eprintln!("setup guide failed to open: {e}");
        }
    }
}

/// A menu-bar-only app isn't frontmost, and macOS 14+ ignores requests to activate it from the
/// background. So the guide window is put on top directly, then the app asks to become active.
pub(crate) fn activate_app(app: &AppHandle) {
    activate_window(app, ONBOARDING_LABEL);
}

pub(crate) fn activate_window(app: &AppHandle, label: &str) {
    #[cfg(target_os = "macos")]
    {
        let ptr = app.get_webview_window(label).and_then(|w| w.ns_window().ok()).map(|p| p as usize);
        let _ = app.run_on_main_thread(move || unsafe {
            use objc2::runtime::{AnyObject, Bool};
            use objc2::{class, msg_send};
            if let Some(p) = ptr {
                let win = p as *mut AnyObject;
                let _: () = msg_send![win, orderFrontRegardless];
                let _: () = msg_send![win, makeKeyWindow];
            }
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, activateIgnoringOtherApps: Bool::YES];
        });
    }
    let _ = (app, label);
}
