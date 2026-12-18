//! Glint desktop shell: menu-bar app (no Dock icon), tray menu, four windows, global shortcut, tools.
//! Shell commands run only through the `bash` tool (`shell.rs`): inside an allowed folder, read-only commands
//! without asking, everything else after the user confirms. The other spawned process is the fixed `ioreg`
//! query in `system.rs`; `open` goes through the opener plugin.

pub mod companion;
pub mod fs_tools;
pub mod glass;
pub mod guard;
pub mod notch;
pub mod notes;
pub mod panel;
pub mod selection;
pub mod shell;
pub mod speech;
pub mod storage;
pub mod system;
pub mod tools;
pub mod ui;
pub mod web;
mod windows;

use guard::{Allowlist, expand_home, home_dir, validate_allowlist_root};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;

struct AppState {
    data_dir: PathBuf,
    /// Raw folders as the user entered them (for display) + the canonical allowlist.
    folders: Mutex<(Vec<String>, Allowlist)>,
    /// Running `bash` calls: call id → process-group id, so Stop can kill them.
    running: Arc<Mutex<HashMap<String, i32>>>,
    notch: notch::Shared,
    /// Text selected on screen when the trigger was pressed, until the pill collects it.
    selection: Arc<Mutex<selection::Slot>>,
    /// Sticky notes (Rust owns them; note windows patch their own note).
    notes: Arc<notes::Store>,
}

impl AppState {
    fn allowlist(&self) -> Allowlist {
        self.folders.lock().map(|g| g.1.clone()).unwrap_or_default()
    }
}

fn build_allowlist(folders: &[String]) -> Allowlist {
    let home = home_dir();
    Allowlist::new(folders.iter().map(|f| expand_home(f, &home)))
}

fn load_folders(data_dir: &std::path::Path) -> Vec<String> {
    storage::read_doc(data_dir, "allowlist")
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
        .unwrap_or_else(|| vec!["~/Documents".into(), "~/Desktop".into(), "~/Downloads".into()])
}

/* ---------------- window commands ---------------- */

#[tauri::command]
fn show_pill(app: AppHandle) -> Result<(), String> {
    windows::hide(&app, "radial").ok();
    windows::show_pill(&app)
}

/// The pill reports its content height; the window follows (top edge fixed).
#[tauri::command]
fn pill_fit(app: AppHandle, height: f64) -> Result<(), String> {
    windows::fit_pill(&app, height)
}

#[tauri::command]
fn show_radial(app: AppHandle) -> Result<(), String> {
    windows::show_radial(&app)
}

#[tauri::command]
fn hide_window(app: AppHandle, label: String) -> Result<(), String> {
    windows::hide(&app, &label)
}

#[tauri::command]
fn open_main(app: AppHandle, route: Option<String>) -> Result<(), String> {
    windows::open_main(&app, route)
}

/// Re-place the notch window (e.g. after a display change) and return the notch size for the UI.
#[tauri::command]
async fn notch_geometry(app: AppHandle, state: State<'_, AppState>) -> Result<notch::Geometry, String> {
    let shared = state.notch.clone();
    blocking(move || notch::place(&app, &shared)).await
}

/// Native Liquid Glass shapes behind a window's web content (radial bubbles and the like).
#[tauri::command]
fn glass_set_shapes(app: AppHandle, label: String, update: glass::GlassUpdate) -> Result<(), String> {
    if !windows::LABELS.contains(&label.as_str()) {
        return Err("unknown window".into());
    }
    glass::set_shapes(&app, label, update)
}

/// The selection captured at the last trigger press (taken once, then cleared). If the background read is
/// still running (the user picked Glint very fast), wait for it briefly.
#[tauri::command]
async fn take_selection(state: State<'_, AppState>) -> Result<Option<selection::Captured>, String> {
    for _ in 0..24 {
        {
            let mut slot = state.selection.lock().map_err(|e| e.to_string())?;
            if !slot.pending {
                return Ok(slot.value.take());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    Ok(None)
}

#[tauri::command]
fn glass_available() -> bool {
    glass::available()
}

/// The island's new shape, so the native Liquid Glass behind it follows the animation.
#[tauri::command]
fn notch_set_shape(app: AppHandle, shape: notch::Shape) -> Result<(), String> {
    notch::set_shape(&app, shape)
}

/// The part of the notch window that should take the mouse right now (window points), or none.
#[tauri::command]
fn notch_set_hit(state: State<'_, AppState>, rect: Option<notch::Rect>) -> Result<(), String> {
    notch::set_hit(&state.notch, rect)
}

/* ---------------- tools ---------------- */

#[tauri::command]
async fn tool_find_file(state: State<'_, AppState>, query: String) -> Result<Vec<tools::FoundFile>, String> {
    let list = state.allowlist();
    tauri::async_runtime::spawn_blocking(move || tools::find_file(&list, &query))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn tool_open(app: AppHandle, state: State<'_, AppState>, target: String) -> Result<String, String> {
    match tools::resolve_open_target(&state.allowlist(), &target)? {
        tools::OpenTarget::Url(u) => {
            app.opener().open_url(&u, None::<&str>).map_err(|e| e.to_string())?;
            Ok(format!("Opened {u}"))
        }
        tools::OpenTarget::Path(p) => {
            let s = p.to_string_lossy().to_string();
            app.opener().open_path(&s, None::<&str>).map_err(|e| e.to_string())?;
            Ok(format!("Opened {s}"))
        }
    }
}

#[tauri::command]
fn tool_rename_move(state: State<'_, AppState>, from: String, to: String, confirmed: bool) -> Result<String, String> {
    tools::rename_move(&state.allowlist(), &from, &to, confirmed)
}

#[tauri::command]
async fn tool_list_dir(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let list = state.allowlist();
    blocking(move || fs_tools::list_dir(&list, &path)).await
}

#[tauri::command]
async fn tool_glob(state: State<'_, AppState>, pattern: String, path: Option<String>) -> Result<String, String> {
    let list = state.allowlist();
    blocking(move || fs_tools::glob(&list, &pattern, path.as_deref())).await
}

#[tauri::command]
async fn tool_grep(
    state: State<'_, AppState>,
    pattern: String,
    path: Option<String>,
    include: Option<String>,
    ignore_case: Option<bool>,
) -> Result<String, String> {
    let list = state.allowlist();
    blocking(move || fs_tools::grep(&list, &pattern, path.as_deref(), include.as_deref(), ignore_case.unwrap_or(false))).await
}

#[tauri::command]
async fn tool_read_file(state: State<'_, AppState>, path: String, offset: Option<usize>, limit: Option<usize>) -> Result<String, String> {
    let list = state.allowlist();
    blocking(move || fs_tools::read_file(&list, &path, offset, limit)).await
}

#[tauri::command]
async fn tool_write_file(state: State<'_, AppState>, path: String, content: String, confirmed: bool) -> Result<String, String> {
    let list = state.allowlist();
    blocking(move || fs_tools::write_file(&list, &path, &content, confirmed)).await
}

#[tauri::command]
async fn tool_edit_file(
    state: State<'_, AppState>,
    path: String,
    old_string: String,
    new_string: String,
    replace_all: Option<bool>,
    confirmed: bool,
) -> Result<String, String> {
    let list = state.allowlist();
    blocking(move || fs_tools::edit_file(&list, &path, &old_string, &new_string, replace_all.unwrap_or(false), confirmed)).await
}

#[tauri::command]
async fn tool_bash(
    state: State<'_, AppState>,
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    confirmed: bool,
    call_id: Option<String>,
) -> Result<String, String> {
    let list = state.allowlist();
    let running = state.running.clone();
    blocking(move || {
        let register = {
            let (running, id) = (running.clone(), call_id.clone());
            move |pgid: i32| {
                if let (Some(id), Ok(mut m)) = (id, running.lock()) {
                    m.insert(id, pgid);
                }
            }
        };
        let out = shell::run(&list, &command, cwd.as_deref(), timeout_ms, confirmed, register);
        if let (Some(id), Ok(mut m)) = (call_id, running.lock()) {
            m.remove(&id);
        }
        out
    })
    .await
}

/// Stop a running `bash` call (the user pressed Stop). Unknown or finished ids are a no-op.
#[tauri::command]
fn tool_cancel(state: State<'_, AppState>, call_id: String) -> Result<(), String> {
    let pgid = state.running.lock().map_err(|e| e.to_string())?.remove(&call_id);
    if let Some(pgid) = pgid {
        shell::kill_group(pgid);
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[derive(Serialize, Clone)]
struct PointAt {
    x: f64,
    y: f64,
    label: String,
}

/// "Show, don't act": we only point; the user clicks. Placeholder: emits coordinates (overlay comes later).
#[tauri::command]
fn tool_point_at(app: AppHandle, x: f64, y: f64, label: String) -> Result<String, String> {
    app.emit("glint://point-at", PointAt { x, y, label: label.clone() })
        .map_err(|e| e.to_string())?;
    Ok(format!("Pointing at {label} ({x:.0}, {y:.0})"))
}

/* ---------------- computer use (Accessibility; see ui.rs) ---------------- */

/// Numbered list of the target app's window elements. `app` names a running app; default: the app in front.
#[tauri::command]
async fn ui_tree(app: Option<String>) -> Result<String, String> {
    blocking(move || ui::tree(app.as_deref())).await
}

#[tauri::command]
async fn ui_click(id: usize, confirmed: bool) -> Result<String, String> {
    blocking(move || ui::click(id, confirmed)).await
}

#[tauri::command]
async fn ui_type(text: String, id: Option<usize>, replace: Option<bool>, confirmed: bool) -> Result<String, String> {
    blocking(move || ui::type_text(&text, id, replace.unwrap_or(false), confirmed)).await
}

/// The app the user was in when they pressed ⌥Space (sent to the model as context).
#[tauri::command]
fn ui_front_app() -> Option<String> {
    ui::front_app()
}

#[tauri::command]
async fn ui_key(keys: String, confirmed: bool) -> Result<String, String> {
    blocking(move || ui::key_press(&keys, confirmed)).await
}

/// Open one of a fixed set of Privacy & Security panes (the user grants Glint a permission there).
#[tauri::command]
fn open_privacy_pane(app: AppHandle, pane: String) -> Result<(), String> {
    let anchor = match pane.as_str() {
        "full_disk_access" => "Privacy_AllFiles",
        "automation" => "Privacy_Automation",
        "accessibility" => "Privacy_Accessibility",
        "screen_recording" => "Privacy_ScreenCapture",
        "microphone" => "Privacy_Microphone",
        "speech_recognition" => "Privacy_SpeechRecognition",
        _ => return Err("unknown privacy pane".into()),
    };
    let url = format!("x-apple.systempreferences:com.apple.preference.security?{anchor}");
    app.opener().open_url(&url, None::<&str>).map_err(|e| e.to_string())
}

/// One guarded HTTP GET for the web tools (public http(s) only; see web.rs).
#[tauri::command]
async fn web_get(url: String) -> Result<web::Page, String> {
    web::get(&url).await
}

/* ---------------- speech to text ---------------- */

/// Start listening for the calling window (asks for Microphone + Speech Recognition the first time).
/// Transcripts arrive as `glint://speech` events for this window.
#[tauri::command]
async fn speech_start(app: AppHandle, window: tauri::WebviewWindow) -> Result<u32, speech::SpeechError> {
    let owner = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || speech::start(&app, owner))
        .await
        .map_err(|e| speech::SpeechError::new("failed", e.to_string()))?
}

/// Done talking: the final transcript follows as a `final` event.
#[tauri::command]
fn speech_stop(app: AppHandle) {
    speech::stop(&app);
}

/// Throw the current transcript away.
#[tauri::command]
fn speech_cancel(app: AppHandle) {
    speech::cancel(&app);
}

/* ---------------- sticky notes ---------------- */

/// A new note just above-left of the cursor, focused for typing.
#[tauri::command]
async fn notes_new(app: AppHandle, state: State<'_, AppState>) -> Result<notes::Note, String> {
    let (x, y) = notes::spot_near_cursor(&app);
    let note = state.notes.book.lock().map_err(|e| e.to_string())?.create(notes::new_id(), x, y, notes::now_ms());
    state.notes.mark_dirty();
    notes::open_window(&app, &note, true)?;
    Ok(note)
}

/// Bring every note forward (creating one if there are none).
#[tauri::command]
async fn notes_show_all(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    show_all_notes(&app, &state.notes)
}

fn show_all_notes(app: &AppHandle, store: &notes::Store) -> Result<usize, String> {
    let all = store.book.lock().map_err(|e| e.to_string())?.notes.clone();
    if all.is_empty() {
        let (x, y) = notes::spot_near_cursor(app);
        let note = store.book.lock().map_err(|e| e.to_string())?.create(notes::new_id(), x, y, notes::now_ms());
        store.mark_dirty();
        notes::open_window(app, &note, true)?;
        return Ok(1);
    }
    let last = all.len() - 1;
    for (i, n) in all.iter().enumerate() {
        notes::open_window(app, n, i == last)?;
    }
    Ok(all.len())
}

#[tauri::command]
fn notes_list(state: State<'_, AppState>) -> Result<Vec<notes::Note>, String> {
    Ok(state.notes.book.lock().map_err(|e| e.to_string())?.notes.clone())
}

#[tauri::command]
fn note_get(state: State<'_, AppState>, id: String) -> Result<Option<notes::Note>, String> {
    Ok(state.notes.book.lock().map_err(|e| e.to_string())?.get(&id).cloned())
}

#[tauri::command]
fn note_update(app: AppHandle, state: State<'_, AppState>, id: String, patch: notes::NotePatch) -> Result<notes::Note, String> {
    let pin = patch.pinned;
    let note = state.notes.book.lock().map_err(|e| e.to_string())?.patch(&id, patch, notes::now_ms())?;
    state.notes.mark_dirty();
    if let (Some(p), Some(w)) = (pin, app.get_webview_window(&notes::label(&id))) {
        w.set_always_on_top(p).ok();
    }
    Ok(note)
}

#[tauri::command]
async fn note_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.notes.book.lock().map_err(|e| e.to_string())?.remove(&id);
    state.notes.mark_dirty();
    state.notes.save_if_dirty().ok();
    if let Some(w) = app.get_webview_window(&notes::label(&id)) {
        w.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/* ---------------- allowlist ---------------- */

#[derive(Serialize)]
struct FoldersView {
    folders: Vec<String>,
    resolved: Vec<String>,
}

#[tauri::command]
fn get_allowlist(state: State<'_, AppState>) -> Result<FoldersView, String> {
    let g = state.folders.lock().map_err(|e| e.to_string())?;
    Ok(FoldersView {
        folders: g.0.clone(),
        resolved: g.1.roots().iter().map(|p| p.to_string_lossy().to_string()).collect(),
    })
}

#[tauri::command]
fn set_allowlist(state: State<'_, AppState>, folders: Vec<String>) -> Result<FoldersView, String> {
    let home = home_dir();
    for f in &folders {
        validate_allowlist_root(&expand_home(f, &home), &home).map_err(|e| format!("{f}: {e}"))?;
    }
    storage::write_doc(&state.data_dir, "allowlist", &serde_json::json!(folders))?;
    {
        let mut g = state.folders.lock().map_err(|e| e.to_string())?;
        *g = (folders.clone(), build_allowlist(&folders));
    }
    get_allowlist(state)
}

/* ---------------- system / storage ---------------- */

#[tauri::command]
fn system_info(app: AppHandle) -> Result<system::SystemInfo, String> {
    system::system_info(&app.package_info().version.to_string())
}

#[tauri::command]
fn store_read(state: State<'_, AppState>, name: String) -> Result<Option<serde_json::Value>, String> {
    storage::read_doc(&state.data_dir, &name)
}

#[tauri::command]
fn store_write(state: State<'_, AppState>, name: String, value: serde_json::Value) -> Result<(), String> {
    if name == "allowlist" {
        return Err("use set_allowlist".into());
    }
    storage::write_doc(&state.data_dir, &name, &value)
}

#[tauri::command]
fn secret_get(state: State<'_, AppState>, account: String) -> Result<Option<String>, String> {
    storage::secret_get(&state.data_dir, &account)
}

#[tauri::command]
fn secret_set(state: State<'_, AppState>, account: String, value: Option<String>) -> Result<(), String> {
    storage::secret_set(&state.data_dir, &account, value.as_deref())
}

/* ---------------- app ---------------- */

/// True when a trigger press is far enough from the previous one to count (ignores key auto-repeat).
fn trigger_debounce() -> bool {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LAST_MS: AtomicU64 = AtomicU64::new(0);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let last = LAST_MS.swap(now, Ordering::Relaxed);
    now.saturating_sub(last) >= 250
}

fn trigger_shortcut() -> Shortcut {
    // Placeholder trigger. TODO(fn-trigger): Fn + click via CGEventTap Swift plugin.
    Shortcut::new(Some(Modifiers::ALT), Code::Space)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shortcut = trigger_shortcut();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, event| {
                    // The handler fires on press AND release; only act on press.
                    if sc == &shortcut && event.state() == ShortcutState::Pressed {
                        // Holding the keys auto-repeats; a second press inside this window would toggle it shut.
                        if !trigger_debounce() {
                            return;
                        }
                        if windows::radial_is_open(app) {
                            windows::show_radial(app).ok(); // closes it
                            return;
                        }
                        // The app the user was in: computer-use tools act on it while Glint's windows are in front.
                        ui::remember_frontmost();
                        // Note the frontmost app now (instant), read its selection in the background so a slow
                        // app never delays the menu.
                        if let Some(target) = selection::target() {
                            let slot = app.state::<AppState>().selection.clone();
                            if let Ok(mut s) = slot.lock() {
                                *s = selection::Slot { pending: true, value: None };
                            }
                            std::thread::spawn(move || {
                                let value = selection::capture(&target);
                                if let Ok(mut s) = slot.lock() {
                                    *s = selection::Slot { pending: false, value };
                                }
                            });
                        } else if let Ok(mut s) = app.state::<AppState>().selection.lock() {
                            *s = selection::Slot::default();
                        }
                        windows::show_radial(app).ok();
                    }
                })
                .build(),
        )
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| home_dir().join(".glint"));
            let folders = load_folders(&data_dir);
            let note_store = Arc::new(notes::Store::load(&data_dir));
            let list = build_allowlist(&folders);
            app.manage(AppState {
                data_dir,
                folders: Mutex::new((folders, list)),
                running: Arc::default(),
                notch: notch::Shared::default(),
                selection: Arc::default(),
                notes: note_store.clone(),
            });
            // Notes are saved off the UI thread, at most about once a second.
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_millis(800));
                if let Err(e) = note_store.save_if_dirty() {
                    eprintln!("glint: could not save notes: {e}");
                }
            });

            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                if let Err(e) = app.global_shortcut().register(trigger_shortcut()) {
                    eprintln!("glint: could not register Option+Space: {e}");
                }
            }

            let open = MenuItem::with_id(app, "open", "Open Glint", true, None::<&str>)?;
            let new_note = MenuItem::with_id(app, "note-new", "New Note", true, None::<&str>)?;
            let show_notes = MenuItem::with_id(app, "notes-show", "Show Notes", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Glint", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&open, &new_note, &show_notes, &settings, &sep, &quit])?;
            let mut tray = TrayIconBuilder::with_id("glint-tray")
                .tooltip("Glint")
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => {
                        app.emit_to("main", "glint://open", "glint").ok();
                    }
                    "settings" => {
                        windows::open_main(app, Some("settings".into())).ok();
                    }
                    "note-new" => {
                        let store = app.state::<AppState>().notes.clone();
                        let (x, y) = notes::spot_near_cursor(app);
                        let note = store.book.lock().map(|mut b| b.create(notes::new_id(), x, y, notes::now_ms()));
                        if let Ok(note) = note {
                            store.mark_dirty();
                            notes::open_window(app, &note, true).ok();
                        }
                    }
                    "notes-show" => {
                        let store = app.state::<AppState>().notes.clone();
                        show_all_notes(app, &store).ok();
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            // A black glint drawn as a template image: macOS tints it to match the menu bar (light, dark, selected).
            match tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")) {
                Ok(icon) => tray = tray.icon(icon).icon_as_template(true),
                Err(_) => {
                    if let Some(icon) = app.default_window_icon() {
                        tray = tray.icon(icon.clone());
                    }
                }
            }
            tray.build(app)?;

            if let Some(w) = app.get_webview_window("notch") {
                w.set_ignore_cursor_events(true).ok();
            }
            // The companion cursor: click-through, never takes the keyboard, shown over the app Glint acts in.
            if let Some(w) = app.get_webview_window(companion::LABEL) {
                w.set_ignore_cursor_events(true).ok();
                panel::make_panel(&w, panel::Keys::Never, true);
                let handle = app.handle().clone();
                ui::set_cue(Box::new(move |kind, x, y, label| companion::show(&handle, kind, x, y, label)));
            }
            // Panels, not windows: only panels may appear over another app's full-screen Space.
            for (label, keys, stationary) in [
                ("notch", panel::Keys::Never, true),
                ("radial", panel::Keys::Accept, false),
                ("pill", panel::Keys::Accept, false),
            ] {
                if let Some(w) = app.get_webview_window(label) {
                    panel::make_panel(&w, keys, stationary);
                    if label != "notch" {
                        windows::float_everywhere(&w);
                    }
                }
            }
            let shared = app.state::<AppState>().notch.clone();
            // Inside setup we are on the main thread: place directly, then start the cursor tracker.
            if let Err(e) = notch::place_now(app.handle(), &shared) {
                eprintln!("glint: could not place the notch: {e}");
            }
            notch::start_tracking(app.handle().clone(), shared);
            // Created hidden so it becomes a panel before macOS first shows it.
            if let Some(w) = app.get_webview_window("notch") {
                w.show().ok();
            }
            // Sticky notes come back where the user left them.
            let saved = app.state::<AppState>().notes.book.lock().map(|b| b.notes.clone()).unwrap_or_default();
            for n in &saved {
                if let Err(e) = notes::open_window(app.handle(), n, false) {
                    eprintln!("glint: could not reopen note {}: {e}", n.id);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // Closing any Glint window just hides it; Quit lives in the tray.
                api.prevent_close();
                window.hide().ok();
            }
            WindowEvent::Focused(false) if window.label() == "radial" => {
                window.hide().ok();
            }
            // A note window moved or was resized: remember where (in points).
            WindowEvent::Moved(pos) => {
                if let Some(id) = notes::id_from_label(window.label()) {
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let p = pos.to_logical::<f64>(scale);
                    let store = window.state::<AppState>().notes.clone();
                    if store.book.lock().is_ok_and(|mut b| b.set_frame(id, Some((p.x, p.y)), None)) {
                        store.mark_dirty();
                    }
                }
            }
            WindowEvent::Resized(size) => {
                if let Some(id) = notes::id_from_label(window.label()) {
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let s = size.to_logical::<f64>(scale);
                    let store = window.state::<AppState>().notes.clone();
                    if store.book.lock().is_ok_and(|mut b| b.set_frame(id, None, Some((s.width, s.height)))) {
                        store.mark_dirty();
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            show_pill,
            pill_fit,
            show_radial,
            hide_window,
            open_main,
            notch_geometry,
            notch_set_hit,
            notch_set_shape,
            glass_set_shapes,
            glass_available,
            take_selection,
            open_privacy_pane,
            web_get,
            tool_find_file,
            tool_open,
            tool_rename_move,
            tool_list_dir,
            tool_glob,
            tool_grep,
            tool_read_file,
            tool_write_file,
            tool_edit_file,
            tool_bash,
            tool_cancel,
            tool_point_at,
            ui_tree,
            ui_click,
            ui_type,
            ui_key,
            ui_front_app,
            get_allowlist,
            set_allowlist,
            system_info,
            store_read,
            store_write,
            secret_get,
            secret_set,
            speech_start,
            speech_stop,
            speech_cancel,
            notes_new,
            notes_show_all,
            notes_list,
            note_get,
            note_update,
            note_delete,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Glint");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<AppState>().notes.save_if_dirty().ok();
        }
        if let RunEvent::ExitRequested { api, code, .. } = event {
            // Only the tray's Quit (explicit exit code) quits; hiding the last window does not.
            if code.is_none() {
                api.prevent_exit();
            }
        }
    });
}
