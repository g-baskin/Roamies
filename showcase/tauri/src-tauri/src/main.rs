// Menu-bar-only shell for the roamies. One transparent, always-on-top, click-through webview per
// monitor; a Node sidecar (gg-agent) is the brain and owns the tray menu, settings and logins.
// No Dock icon (LSUIElement + Accessory policy) and no taskbar entries on Windows/Linux.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod onboarding;
mod overlays;
mod panel;
mod perms;
mod sidecar;
#[cfg(target_os = "macos")]
mod snapshot;
mod system;
mod tray;
mod voice;

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;
use std::{thread, time::Duration};

use serde_json::{json, Value};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

use onboarding::*;
use overlays::*;
use panel::*;
use perms::*;
use system::*;
use tray::*;
use sidecar::spawn_sidecar;
use voice::{init_hotkeys, set_esc, set_hotkey, start_voice, stop_voice, to_voice, voice_binary};

struct Sidecar(Mutex<Option<ChildStdin>>);
struct Roster(Mutex<Vec<String>>);
/// The voice helper and how many times it has died on its own since it was last wanted.
struct Voice(Mutex<Option<Child>>, AtomicUsize);
/// Talk chord passed to the voice helper, e.g. ["control", "option"].
struct TalkChord(Mutex<Vec<String>>);
/// Windows: the downloaded speech model's folder (the sidecar owns the download and says where it is).
struct VoiceModel(Mutex<Option<String>>);
/// macOS: the "drag me into the list" panel the hands helper shows under System Settings.
struct PermGuide(Mutex<Option<Child>>);

fn to_sidecar(app: &AppHandle, msg: &Value) {
    if let Some(stdin) = app.state::<Sidecar>().0.lock().unwrap().as_mut() {
        let _ = writeln!(stdin, "{msg}");
    }
}

// ---------- commands called by the page ----------

#[tauri::command]
fn sidecar_send(app: AppHandle, msg: Value) {
    to_sidecar(&app, &msg);
}

fn handle_sidecar(app: &AppHandle, msg: Value) {
    match msg.get("type").and_then(Value::as_str) {
        Some("update") => update(app, msg.get("install").and_then(Value::as_bool) == Some(true)),
        Some("login_item") => login_item(app, msg.get("on").and_then(Value::as_bool)),
        Some("menu") => {
            if let Some(items) = msg.get("items").and_then(Value::as_array) {
                set_menu(app, items);
            }
        }
        Some("ui") => {
            if let Some(m) = msg.get("msg") {
                to_overlays(app, m);
            }
        }
        Some("panel") => {
            if let Some(m) = msg.get("msg") {
                to_panel(app, m);
            }
        }
        Some("panel_show") => show_panel(app, None, false),
        // A drawing is on a window (or isn't any more): the voice helper reports clicks there that change the screen.
        Some("watch_clicks") => to_voice(app, &json!({ "cmd": "watch_clicks", "on": msg.get("on").and_then(Value::as_bool) == Some(true) })),
        Some("quit") => app.exit(0),
        Some("onboard") => {
            if let Some(m) = msg.get("msg") {
                to_onboarding(app, m);
            }
        }
        Some("onboarding") => open_onboarding(app, msg.get("mode").and_then(Value::as_str)),
        Some("keybinds") => {
            for (slot, which) in [(0usize, "summon"), (1, "snap"), (2, "list")] {
                if let Some(accel) = msg.get(which).and_then(Value::as_str) {
                    if let Err(e) = set_hotkey(slot, accel) {
                        eprintln!("{which} shortcut {accel}: {e}");
                        to_sidecar(app, &json!({ "type": "keybind_error", "which": which, "accel": accel, "error": e }));
                    }
                }
            }
            if let Some(mods) = msg.get("talk").and_then(Value::as_array) {
                let mods: Vec<String> = mods.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
                if mods.len() == 2 {
                    *app.state::<TalkChord>().0.lock().unwrap() = mods.clone();
                    to_voice(app, &json!({ "cmd": "chord", "mods": mods }));
                }
            }
        }
        // Listen right away, hands-free (after an area snap: snap, then just talk).
        Some("listen") => to_voice(app, &json!({ "cmd": "listen" })),
        Some("voice_config") => {
            if let Some(dir) = msg.get("model").and_then(Value::as_str) {
                *app.state::<VoiceModel>().0.lock().unwrap() = Some(dir.to_owned());
            }
            if msg.get("enabled").and_then(Value::as_bool) == Some(true) {
                app.state::<Voice>().1.store(0, Ordering::Relaxed);
                start_voice(app);
                let mute = msg.get("mute").and_then(Value::as_bool).unwrap_or(true);
                to_voice(app, &json!({ "cmd": "mute", "on": mute }));
                let sound = msg.get("sound").and_then(Value::as_bool).unwrap_or(true);
                to_voice(app, &json!({ "cmd": "sound", "on": sound }));
            } else {
                stop_voice(app);
            }
        }
        Some("overlays") => {
            let ids: Vec<String> = msg.get("ids").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default();
            let state = app.state::<Roster>();
            let changed = {
                let mut roster = state.0.lock().unwrap();
                let changed = *roster != ids;
                *roster = ids;
                changed
            };
            if changed {
                let _ = build_overlays(app);
            }
        }
        _ => {}
    }
}

fn main() {
    tauri::Builder::default()
        // Must be the first plugin. A second launch (say, straight from the DMG) quits and summons this one instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || to_overlays(&app2, &json!({ "kind": "summon" })));
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Sidecar(Mutex::new(None)))
        .manage(Roster(Mutex::new(vec!["sidekick".into()])))
        .manage(Voice(Mutex::new(None), AtomicUsize::new(0)))
        .manage(TalkChord(Mutex::new(vec!["control".into(), "option".into()])))
        .manage(VoiceModel(Mutex::new(None)))
        .manage(PermGuide(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![overlays::buddy, overlays::ink_wait, overlays::set_hot, sidecar_send, overlays::set_typing, perms::perm_status, perms::perm_request, perms::perm_guide, perms::screen_check, perms::open_settings, onboarding::onboarding_finish, onboarding::guide_close, panel::panel_hide, overlays::esc_watch, onboarding::relaunch, onboarding::focus_guide, onboarding::guide_aside, onboarding::drag_window])
        .on_menu_event(|app, e| match e.id.as_ref() {
            "quit" => app.exit(0),
            "restart" => spawn_sidecar(app),
            id => to_sidecar(app, &json!({ "type": "menu", "id": id })),
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                // Hidden (no Dock, no visible menu bar) but gives text fields Cmd+V/C/X/A/Z.
                app.set_menu(Menu::default(app.handle())?)?;
            }

            let starting = MenuItem::with_id(app, "status", "Starting Roamies…", false, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Roamies", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&starting, &quit])?;
            // Left click opens the panel; right click shows the short menu.
            let mut tray = TrayIconBuilder::with_id("roamies")
                .tooltip("Roamies")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = e {
                        show_panel(tray.app_handle(), Some(rect), true);
                    }
                });
            #[cfg(target_os = "macos")]
            {
                tray = tray.icon(tray_image()).icon_as_template(true);
            }
            #[cfg(not(target_os = "macos"))]
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            init_hotkeys(app.handle());
            if let Err(e) = set_hotkey(0, "Control+Alt+KeyS") {
                eprintln!("could not register the show/hide shortcut: {e}");
            }
            if let Err(e) = set_hotkey(1, "Control+Alt+KeyA") {
                eprintln!("could not register the area shortcut: {e}");
            }
            build_overlays(app.handle())?;
            pump_cursor(app.handle().clone());
            #[cfg(target_os = "macos")]
            snapshot::watch_screenshots(app.handle().clone());
            spawn_sidecar(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to run Roamies")
        .run(|_, e| {
            if matches!(e, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                sidecar::QUITTING.store(true, Ordering::SeqCst);
            }
        });
}
