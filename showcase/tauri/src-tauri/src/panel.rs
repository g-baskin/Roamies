// The panel that opens from the menu bar or tray icon: opening, the close animation and placing it by the icon.
use super::*;

pub(crate) const PANEL_LABEL: &str = "panel";
/// When the panel last hid because it lost focus: a click on the icon that caused it mustn't reopen it.
pub(crate) static PANEL_BLURRED: Mutex<Option<Instant>> = Mutex::new(None);
/// Counts opens, so a close that's still playing its animation can tell it was opened again and stay up.
pub(crate) static PANEL_GEN: AtomicUsize = AtomicUsize::new(0);
/// The close animation is playing (the window is still on screen, but on its way out).
pub(crate) static PANEL_CLOSING: AtomicBool = AtomicBool::new(false);
/// How long the panel's close animation runs (panel.css: --shut).
pub(crate) const PANEL_SHUT_MS: u64 = 150;
/// The panel sits above the icon (a taskbar at the bottom), so it opens from its bottom edge.
pub(crate) static PANEL_FROM_BOTTOM: AtomicBool = AtomicBool::new(false);

pub(crate) fn panel_open_js() -> String {
    format!("window.__panelOpen&&__panelOpen({})", PANEL_FROM_BOTTOM.load(Ordering::SeqCst))
}
pub(crate) fn to_panel(app: &AppHandle, msg: &Value) {
    if let Some(w) = app.get_webview_window(PANEL_LABEL) {
        let _ = w.eval(format!("window.__panel&&__panel({msg})"));
    }
}
/// The panel's Esc, or an action that happens somewhere else (asking, the setup guide).
#[tauri::command]
pub(crate) fn panel_hide(app: AppHandle) {
    hide_panel(&app, "panel");
}
// ---------- panel ----------

// Wide enough for the sidebar beside a page as roomy as the old one-column panel.
pub(crate) const PANEL_W: f64 = 560.0;
pub(crate) const PANEL_H: f64 = 560.0;

/// Plays the panel's close animation, then hides it (unless it was opened again meanwhile). why: what closed it,
/// for the log (blur, icon, esc, panel).
pub(crate) fn hide_panel(app: &AppHandle, why: &'static str) {
    let Some(w) = app.get_webview_window(PANEL_LABEL) else { return };
    if !w.is_visible().unwrap_or(false) || PANEL_CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    let gen = PANEL_GEN.load(Ordering::SeqCst);
    let _ = w.eval("window.__panelShut&&__panelShut()");
    let app = app.clone();
    thread::spawn(move || {
        // A little past the animation, so its last frame has drawn before the window goes.
        thread::sleep(Duration::from_millis(PANEL_SHUT_MS + 40));
        if PANEL_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        PANEL_CLOSING.store(false, Ordering::SeqCst);
        if let Some(w) = app.get_webview_window(PANEL_LABEL) {
            let _ = w.hide();
        }
        to_sidecar(&app, &json!({ "type": "panel_closed", "why": why }));
    });
}

/// Opens the panel by the icon (or closes it if it's open). `toggle`: false from the menu's Open Panel, which
/// only opens. The icon's rect comes with a click; from the menu, it's asked for.
pub(crate) fn show_panel(app: &AppHandle, rect: Option<tauri::Rect>, toggle: bool) {
    let existing = app.get_webview_window(PANEL_LABEL);
    if let Some(w) = &existing {
        if w.is_visible().unwrap_or(false) {
            // On its way out: a toggle lets it go, an open brings it back.
            let closing = PANEL_CLOSING.load(Ordering::SeqCst);
            if toggle || !closing {
                if toggle && !closing {
                    hide_panel(app, "icon");
                }
                return;
            }
            PANEL_GEN.fetch_add(1, Ordering::SeqCst);
            PANEL_CLOSING.store(false, Ordering::SeqCst);
            let _ = w.eval(panel_open_js());
            let _ = w.set_focus();
            return;
        }
    }
    // The click that took focus away (and so hid it) is the same one asking to toggle: leave it closed.
    if toggle && PANEL_BLURRED.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
        return;
    }
    let w = match existing {
        Some(w) => w,
        None => {
            let b = WebviewWindowBuilder::new(app, PANEL_LABEL, WebviewUrl::App("panel/index.html".into()))
                .title("Roamies")
                .inner_size(PANEL_W, PANEL_H)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible_on_all_workspaces(true)
                // Transparent, so it opens and closes as its own shape (panel.css draws the frame).
                // No native shadow: macOS works it out from the drawn pixels and would trail the animation.
                .transparent(true)
                .shadow(false)
                .visible(false);
            match b.build() {
                Ok(w) => {
                    let app2 = app.clone();
                    w.on_window_event(move |e| {
                        if let tauri::WindowEvent::Focused(false) = e {
                            *PANEL_BLURRED.lock().unwrap() = Some(Instant::now());
                            hide_panel(&app2, "blur");
                        }
                    });
                    w
                }
                Err(e) => {
                    eprintln!("panel failed to open: {e}");
                    return;
                }
            }
        }
    };
    let rect = rect.or_else(|| app.tray_by_id("roamies").and_then(|t| t.rect().ok().flatten()));
    PANEL_FROM_BOTTOM.store(place_panel(app, &w, rect), Ordering::SeqCst);
    PANEL_GEN.fetch_add(1, Ordering::SeqCst);
    PANEL_CLOSING.store(false, Ordering::SeqCst);
    let _ = w.eval(panel_open_js());
    let _ = w.show();
    let _ = w.set_focus();
    activate_window(app, PANEL_LABEL);
    to_sidecar(app, &json!({ "type": "panel_open" }));
}

/// Right under the icon in the menu bar (macOS, or a taskbar at the top), right above it in a taskbar at the
/// bottom (Windows), kept inside the screen's usable area. True when it's above the icon.
pub(crate) fn place_panel(app: &AppHandle, w: &WebviewWindow, rect: Option<tauri::Rect>) -> bool {
    let icon = rect.map(|r| {
        let p = r.position.to_physical::<f64>(1.0);
        let z = r.size.to_physical::<f64>(1.0);
        (p.x, p.y, z.width, z.height)
    });
    let monitor = match icon {
        Some((x, y, iw, ih)) => app.monitor_from_point(x + iw / 2.0, y + ih / 2.0).ok().flatten(),
        None => None,
    }
    .or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return false };
    let s = m.scale_factor();
    let wa = m.work_area();
    let (ax, ay, aw, ah) = (wa.position.x as f64, wa.position.y as f64, wa.size.width as f64, wa.size.height as f64);
    let gap = 6.0 * s;
    let margin = 8.0 * s;
    let h = (PANEL_H * s).min(ah - 2.0 * margin);
    let pw = PANEL_W * s;
    set_panel_size(w, pw, h, s);
    let (cx, y, above) = match icon {
        Some((x, y, iw, ih)) if y + ih / 2.0 < ay + ah / 2.0 => (x + iw / 2.0, (y + ih).max(ay) + gap, false),
        Some((x, y, iw, _)) => (x + iw / 2.0, y.min(ay + ah) - h - gap, true),
        None => (ax + aw - pw / 2.0 - margin, ay + gap, false),
    };
    let x = (cx - pw / 2.0).clamp(ax + margin, (ax + aw - pw - margin).max(ax + margin));
    let y = y.clamp(ay + margin.min(gap), (ay + ah - h - margin).max(ay));
    set_panel_position(w, x, y, s);
    above
}

// macOS converts physical sizes with the scale of the screen the window is on now, not the one it's going to,
// so with mixed 1x/2x screens the panel came out half (or twice) its size. Its global space is in points.
#[cfg(target_os = "macos")]
pub(crate) fn set_panel_size(w: &WebviewWindow, pw: f64, h: f64, s: f64) {
    let _ = w.set_size(tauri::LogicalSize::new(pw / s, h / s));
}
#[cfg(target_os = "macos")]
pub(crate) fn set_panel_position(w: &WebviewWindow, x: f64, y: f64, s: f64) {
    let _ = w.set_position(tauri::LogicalPosition::new(x / s, y / s));
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn set_panel_size(w: &WebviewWindow, pw: f64, h: f64, _s: f64) {
    let _ = w.set_size(tauri::PhysicalSize::new(pw.round() as u32, h.round() as u32));
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn set_panel_position(w: &WebviewWindow, x: f64, y: f64, _s: f64) {
    let _ = w.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
}
