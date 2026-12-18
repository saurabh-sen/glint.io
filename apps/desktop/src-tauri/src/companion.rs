//! The companion cursor: Glint's own pointer that glides to the element it is about to click or type into, so the
//! user sees what the agent does (like Skydive and Freefall). It lives in the `cursor` window: a transparent,
//! click-through, non-activating panel that covers the screen being acted on. The user's real pointer never moves
//! for it.
//!
//! `ui.rs` calls [`show`] through the hook set at startup, then waits for the glide before it acts.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const LABEL: &str = "cursor";
pub const EVENT: &str = "glint://cursor";

/// What the overlay should show.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Glide there, then a click ripple.
    Click,
    /// Glide to the field, then a typing badge while the text goes in.
    Type,
    /// Show a key badge (⌘T) where the focus is.
    Key,
}

/// Sent to the overlay window. Coordinates are in the window's own points (top-left origin).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub kind: Kind,
    pub x: f64,
    pub y: f64,
    /// Where the glide starts if the cursor isn't on screen yet: the user's pointer.
    pub from_x: f64,
    pub from_y: f64,
    pub label: String,
}

/// Rect in Cocoa coordinates (bottom-left origin), like NSScreen frames.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Accessibility coordinates (top-left origin of the primary screen, y down) to Cocoa (bottom-left, y up).
pub fn ax_to_cocoa(x: f64, y: f64, primary_height: f64) -> (f64, f64) {
    (x, primary_height - y)
}

/// A Cocoa point to top-left coordinates inside `screen` (what the overlay window, covering that screen, uses).
pub fn cocoa_to_local(x: f64, y: f64, screen: Frame) -> (f64, f64) {
    (x - screen.x, screen.y + screen.h - y)
}

pub fn contains(f: Frame, x: f64, y: f64) -> bool {
    x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h
}

/// Place the overlay on the screen that holds the AX point (x, y) and play `kind` there. Returns at once; the
/// glide itself takes ~0.5 s in the overlay, and the caller waits for it.
pub fn show<R: Runtime>(app: &AppHandle<R>, kind: Kind, x: f64, y: f64, label: String) {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(cue) = place(&handle, kind, x, y, label) {
            handle.emit_to(LABEL, EVENT, cue).ok();
        }
    })
    .ok();
}

#[cfg(target_os = "macos")]
fn place<R: Runtime>(app: &AppHandle<R>, kind: Kind, x: f64, y: f64, label: String) -> Option<Cue> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen, NSWindow};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let mtm = MainThreadMarker::new()?;
    let w = app.get_webview_window(LABEL)?;
    let screens = NSScreen::screens(mtm);
    let frame = |s: &NSScreen| {
        let f = s.frame();
        Frame { x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height }
    };
    let primary = frame(&*screens.firstObject()?);
    let (cx, cy) = ax_to_cocoa(x, y, primary.h);
    let screen = screens.iter().map(|s| frame(&s)).find(|f| contains(*f, cx, cy))?;
    let mouse = NSEvent::mouseLocation();

    let ptr = w.ns_window().ok()?;
    // SAFETY: the live NSWindow of the overlay; we are on the main thread.
    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    let target = NSRect::new(NSPoint::new(screen.x, screen.y), NSSize::new(screen.w, screen.h));
    if ns.frame() != target {
        ns.setFrame_display(target, true);
    }
    crate::windows::float_everywhere(&w);
    if !w.is_visible().unwrap_or(false) {
        w.show().ok();
    }
    let (lx, ly) = cocoa_to_local(cx, cy, screen);
    let (fx, fy) = cocoa_to_local(mouse.x, mouse.y, screen);
    Some(Cue { kind, x: lx, y: ly, from_x: fx, from_y: fy, label })
}

#[cfg(not(target_os = "macos"))]
fn place<R: Runtime>(_app: &AppHandle<R>, _kind: Kind, _x: f64, _y: f64, _label: String) -> Option<Cue> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_accessibility_points_to_the_overlay_on_each_screen() {
        // Primary 1512×982 at the origin; a 1920×1080 monitor to its right, top edges aligned.
        let primary = Frame { x: 0.0, y: 0.0, w: 1512.0, h: 982.0 };
        let right = Frame { x: 1512.0, y: -98.0, w: 1920.0, h: 1080.0 };

        let (x, y) = ax_to_cocoa(100.0, 50.0, primary.h);
        assert!(contains(primary, x, y));
        assert_eq!(cocoa_to_local(x, y, primary), (100.0, 50.0));

        // 200 pt into the right monitor, 30 pt below its top.
        let (x, y) = ax_to_cocoa(1712.0, 30.0, primary.h);
        assert!(contains(right, x, y) && !contains(primary, x, y));
        assert_eq!(cocoa_to_local(x, y, right), (200.0, 30.0));
    }

    #[test]
    fn cue_serialises_for_the_overlay() {
        let c = Cue { kind: Kind::Type, x: 1.0, y: 2.0, from_x: 3.0, from_y: 4.0, label: "Typing".into() };
        let v = serde_json::to_value(&c).unwrap();
        assert_eq!(v["kind"], "type");
        assert_eq!(v["fromX"], 3.0);
    }
}
