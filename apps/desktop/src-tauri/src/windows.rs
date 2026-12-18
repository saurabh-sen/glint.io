//! Window placement and visibility. JS never moves/shows windows itself; it calls these commands.

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewWindow};

/// Radial window: the menu (bubbles on a 66 pt ring, sector arc at 98 pt) plus room for its glow.
pub const RADIAL_SIZE: f64 = 280.0;
pub const LABELS: [&str; 5] = ["main", "radial", "pill", "notch", "cursor"];

fn win<R: Runtime>(app: &AppHandle<R>, label: &str) -> Result<WebviewWindow<R>, String> {
    app.get_webview_window(label)
        .ok_or_else(|| format!("window {label} missing"))
}

/// Monitor under the cursor (falls back to the primary monitor).
fn monitor_at_cursor<R: Runtime>(app: &AppHandle<R>) -> Option<(tauri::Monitor, PhysicalPosition<f64>)> {
    let cursor = app.cursor_position().ok()?;
    let mon = app
        .monitor_from_point(cursor.x, cursor.y)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    Some((mon, cursor))
}

/// The radial is on screen and has the keyboard.
pub fn radial_is_open<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window("radial")
        .is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false))
}

/// Show the radial menu centred on the cursor.
/// TODO(fn-trigger): the real trigger is Fn + click via a CGEventTap Swift plugin; it will call this same function.
pub fn show_radial<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let w = win(app, "radial")?;
    // Toggle shut only when it is really open (visible AND focused). A radial that is visible but lost focus
    // without hiding (activation refused, a stuck state) is re-opened instead; before, that press closed it,
    // so the trigger seemed to need a second press.
    if radial_is_open(app) {
        w.hide().map_err(|e| e.to_string())?;
        return Ok(());
    }
    if let Some((mon, cursor)) = monitor_at_cursor(app) {
        let half = RADIAL_SIZE * mon.scale_factor() / 2.0;
        let pos = PhysicalPosition::new((cursor.x - half) as i32, (cursor.y - half) as i32);
        w.set_position(pos).map_err(|e| e.to_string())?;
    }
    float_everywhere(&w);
    w.show().map_err(|e| e.to_string())?;
    focus_keyboard(&w);
    app.emit_to("radial", "glint://radial-open", ()).map_err(|e| e.to_string())
}

/// Centre a window on the screen under the cursor, in Cocoa points. Mixing Tauri's physical pixels across displays
/// with different scale factors (a Retina laptop + a 1x monitor) put it far from the cursor, so this is native.
#[cfg(target_os = "macos")]
fn center_on_cursor_screen<R: Runtime>(w: &WebviewWindow<R>, bottom_at: Option<f64>) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen, NSWindow};
    use objc2_foundation::NSPoint;
    let Some(mtm) = MainThreadMarker::new() else { return false };
    let Ok(ptr) = w.ns_window() else { return false };
    // SAFETY: the live NSWindow of this webview window; we are on the main thread.
    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    let mouse = NSEvent::mouseLocation();
    let screens = NSScreen::screens(mtm);
    let screen = screens.iter().find(|s| {
        let f = s.frame();
        mouse.x >= f.origin.x && mouse.x < f.origin.x + f.size.width && mouse.y >= f.origin.y && mouse.y < f.origin.y + f.size.height
    });
    let Some(screen) = screen.or_else(|| screens.firstObject()) else { return false };
    let (f, size) = (screen.frame(), ns.frame().size);
    // `bottom_at`: put the bottom edge this far down the screen (a fraction), so a window that grows upward has room.
    let y = match bottom_at {
        Some(frac) => f.origin.y + f.size.height * (1.0 - frac),
        None => f.origin.y + (f.size.height - size.height) / 2.0,
    };
    ns.setFrameOrigin(NSPoint::new(f.origin.x + (f.size.width - size.width) / 2.0, y));
    true
}

#[cfg(not(target_os = "macos"))]
fn center_on_cursor_screen<R: Runtime>(_w: &WebviewWindow<R>, _bottom_at: Option<f64>) -> bool {
    false
}

/// Above full-screen apps and the menu bar, below the notch (27) and pop-up menus (101).
#[cfg(target_os = "macos")]
const OVERLAY_LEVEL: isize = 26;

/// Make a Glint overlay (radial, pill) usable from anywhere: on every Space, over full-screen apps, above other
/// windows, and out of ⌘-Tab / window cycling. Tauri's `visibleOnAllWorkspaces` alone misses full-screen apps,
/// so ⌥Space there opened the radial on another Space where it couldn't be seen. Applied on every show, in case
/// macOS or the window library resets it.
pub fn float_everywhere<R: Runtime>(w: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
        if objc2::MainThreadMarker::new().is_none() {
            return;
        }
        let Ok(ptr) = w.ns_window() else { return };
        // SAFETY: the live NSWindow of this webview window; we are on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns.setLevel(OVERLAY_LEVEL);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = w;
}

/// Give a window the keyboard for real: make the window key and its web view the first responder. The radial
/// and pill are non-activating panels (panel.rs), so they take typing without activating Glint: the user's app,
/// even a full-screen one, stays where it is. `set_focus` alone makes the window key but can leave the web view without keyboard focus, so a
/// text field in it shows no caret until clicked (seen when the pill opens from the radial with Enter).
pub fn focus_keyboard<R: Runtime>(w: &WebviewWindow<R>) {
    // Not `set_focus()`: it activates Glint, which pulls the user out of the app they're in.
    #[cfg(not(target_os = "macos"))]
    w.set_focus().ok();
    #[cfg(target_os = "macos")]
    {
        w.with_webview(|wv| {
            use objc2_app_kit::{NSResponder, NSWindow};
            if objc2::MainThreadMarker::new().is_none() {
                return;
            }
            // SAFETY: Tauri hands us the live WKWebView and its NSWindow; this closure runs on the main thread.
            let (view, ns) = unsafe { (&*(wv.inner() as *const NSResponder), &*(wv.ns_window() as *const NSWindow)) };
            ns.makeKeyAndOrderFront(None);
            ns.makeFirstResponder(Some(view));
        })
        .ok();
    }
}

/// Show the Glint pill in the centre of the screen under the cursor (the user can drag it from there).
pub fn show_pill<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let w = win(app, "pill")?;
    if center_on_cursor_screen(&w, Some(PILL_BOTTOM)) {
        // placed natively
    } else if let Some((mon, _)) = monitor_at_cursor(app) {
        let size = w.outer_size().map_err(|e| e.to_string())?;
        let mp = mon.position();
        let ms = mon.size();
        let x = mp.x + (ms.width as i32 - size.width as i32) / 2;
        let y = mp.y + (ms.height as i32 - size.height as i32) * 2 / 5;
        w.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    }
    float_everywhere(&w);
    w.show().map_err(|e| e.to_string())?;
    focus_keyboard(&w);
    app.emit_to("pill", "glint://pill-open", ()).map_err(|e| e.to_string())
}

/// The pill's bottom edge (the input) sits this far down the screen; its chat grows upward from there.
const PILL_BOTTOM: f64 = 0.78;
pub const PILL_MAX_HEIGHT: f64 = 720.0;

/// Size the pill to its content (`height` points), keeping the bottom edge in place so the input doesn't move while
/// the chat above it grows. Never past the top of the screen: then the window moves down instead.
pub fn fit_pill<R: Runtime>(app: &AppHandle<R>, height: f64) -> Result<(), String> {
    let w = win(app, "pill")?;
    let height = height.clamp(80.0, PILL_MAX_HEIGHT).round();
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSWindow;
        if objc2::MainThreadMarker::new().is_none() {
            return Err("not on the main thread".into());
        }
        let ptr = w.ns_window().map_err(|e| e.to_string())?;
        // SAFETY: the live NSWindow of this webview window; we are on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let mut f = ns.frame();
        if (f.size.height - height).abs() < 1.0 {
            return Ok(());
        }
        // AppKit's origin is the bottom-left corner, so keeping it keeps the bottom edge.
        f.size.height = height;
        if let Some(screen) = ns.screen() {
            let v = screen.visibleFrame();
            f.origin.y = f.origin.y.min(v.origin.y + v.size.height - height).max(v.origin.y + 8.0);
        }
        ns.setFrame_display(f, true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let width = w.outer_size().map_err(|e| e.to_string())?.to_logical::<f64>(w.scale_factor().unwrap_or(1.0)).width;
        w.set_size(tauri::LogicalSize::new(width, height)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn open_main<R: Runtime>(app: &AppHandle<R>, route: Option<String>) -> Result<(), String> {
    let w = win(app, "main")?;
    w.show().map_err(|e| e.to_string())?;
    w.unminimize().ok();
    w.set_focus().map_err(|e| e.to_string())?;
    if let Some(r) = route {
        app.emit_to("main", "glint://route", r).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn hide<R: Runtime>(app: &AppHandle<R>, label: &str) -> Result<(), String> {
    if !LABELS.contains(&label) {
        return Err("unknown window".into());
    }
    win(app, label)?.hide().map_err(|e| e.to_string())
}
