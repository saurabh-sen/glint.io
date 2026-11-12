//! The notch window: a fixed, transparent canvas above the menu bar, centred on the MacBook notch.
//! - The window never resizes. Every collapse/expand/glow animation happens in CSS, which keeps it at 60 fps.
//! - The window ignores the mouse, so the menu bar under it keeps working. A tracker thread watches the cursor
//!   and only captures the mouse while it is over the shape the UI reports (`notch_set_hit`).
//!   It emits `glint://notch-hover` on enter and leave.
//! - Displays without a notch get a virtual notch of the same proportions under the menu bar's centre.
//! - Liquid Glass (macOS 26+): a native `NSGlassEffectView` sits behind the web content. The UI sends each new
//!   island shape (`notch_set_shape`) and the glass animates to it with the same duration and curve as the CSS.

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Window canvas (points): room for the open panel (720 × up to 360) plus its glow.
pub const CANVAS: (f64, f64) = (800.0, 400.0);
/// Virtual notch for displays without one (close to a 14" MacBook Pro's).
const VIRTUAL_NOTCH: (f64, f64) = (185.0, 32.0);
/// Above the menu bar (24) and status items (25), below pop-up menus (101).
const LEVEL: isize = 27;
const POLL: Duration = Duration::from_millis(16);

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    pub has_notch: bool,
    pub notch_width: f64,
    pub notch_height: f64,
    pub canvas_width: f64,
    pub canvas_height: f64,
    /// Native Liquid Glass is available (macOS 26+).
    pub glass: bool,
}

/// The island's current shape in window points (top-centred), for the native glass behind it.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Shape {
    pub w: f64,
    pub h: f64,
    pub r: f64,
    pub visible: bool,
    /// Animation length in seconds (0 = jump).
    pub duration: f64,
}

/// Same curve as the CSS `--spring` (cubic-bezier(0.32, 0.72, 0, 1)).
const SPRING: [f32; 4] = [0.32, 0.72, 0.0, 1.0];

#[cfg(target_os = "macos")]
thread_local! {
    /// The glass view lives on the main thread only.
    static GLASS: std::cell::RefCell<Option<objc2::rc::Retained<objc2_app_kit::NSGlassEffectView>>> = const { std::cell::RefCell::new(None) };
}

/// A rect in window coordinates (points, origin top-left).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x <= self.x + self.w && y >= self.y && y <= self.y + self.h
    }
}

#[derive(Default)]
pub struct NotchState {
    /// Window origin in global display coordinates (points, origin top-left of the primary display).
    origin: Option<(f64, f64)>,
    hit: Option<Rect>,
    geometry: Option<Geometry>,
}

pub type Shared = Arc<Mutex<NotchState>>;

/// Whether a global cursor position falls inside the hit rect of a window at `origin`.
pub fn hit_test(origin: (f64, f64), hit: &Rect, cursor: (f64, f64)) -> bool {
    hit.contains(cursor.0 - origin.0, cursor.1 - origin.1)
}

/* ---------------- placement (main thread) ---------------- */

#[cfg(target_os = "macos")]
fn place_on_main<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> Result<Geometry, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSWindow, NSWindowCollectionBehavior};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let screens = NSScreen::screens(mtm);
    let primary = screens.firstObject().ok_or("no display")?;
    // The built-in display with a notch, else the display with the menu bar.
    let screen = screens
        .iter()
        .find(|s| s.safeAreaInsets().top > 0.0)
        .unwrap_or_else(|| primary.clone());
    let frame = screen.frame();
    let top_inset = screen.safeAreaInsets().top;
    let has_notch = top_inset > 0.0;
    let (notch_width, notch_height) = if has_notch {
        let left = screen.auxiliaryTopLeftArea().size.width;
        let right = screen.auxiliaryTopRightArea().size.width;
        (frame.size.width - left - right, top_inset)
    } else {
        let menu_bar = frame.origin.y + frame.size.height - (screen.visibleFrame().origin.y + screen.visibleFrame().size.height);
        (VIRTUAL_NOTCH.0, if menu_bar > 0.0 { menu_bar.min(VIRTUAL_NOTCH.1) } else { VIRTUAL_NOTCH.1 })
    };

    let (w, h) = CANVAS;
    let x = frame.origin.x + (frame.size.width - w) / 2.0;
    let y = frame.origin.y + frame.size.height - h; // Cocoa: origin bottom-left
    let window = app.get_webview_window("notch").ok_or("notch window missing")?;
    let ptr = window.ns_window().map_err(|e| e.to_string())?;
    // SAFETY: Tauri hands out the live NSWindow of this webview window; we are on the main thread.
    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    ns.setLevel(LEVEL);
    ns.setHasShadow(false);
    ns.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    ns.setFrame_display(NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)), true);
    let glass = install_glass(mtm, ns, notch_width, notch_height);

    // Global display coordinates are top-left based, measured from the primary display.
    let primary_height = primary.frame().size.height;
    let origin = (x, primary_height - (y + h));
    let geometry = Geometry { has_notch, notch_width, notch_height, canvas_width: w, canvas_height: h, glass };
    if let Ok(mut s) = shared.lock() {
        s.origin = Some(origin);
        s.geometry = Some(geometry);
    }
    Ok(geometry)
}

#[cfg(not(target_os = "macos"))]
fn place_on_main<R: Runtime>(_app: &AppHandle<R>, shared: &Shared) -> Result<Geometry, String> {
    let g = Geometry {
        has_notch: false,
        notch_width: VIRTUAL_NOTCH.0,
        notch_height: VIRTUAL_NOTCH.1,
        canvas_width: CANVAS.0,
        canvas_height: CANVAS.1,
        glass: false,
    };
    if let Ok(mut s) = shared.lock() {
        s.geometry = Some(g);
    }
    Ok(g)
}

/// Add the glass view behind the web content once (macOS 26+). Returns whether glass is available.
#[cfg(target_os = "macos")]
fn install_glass(mtm: objc2::MainThreadMarker, ns: &objc2_app_kit::NSWindow, notch_width: f64, notch_height: f64) -> bool {
    use objc2::runtime::AnyClass;
    use objc2_app_kit::{NSGlassEffectView, NSGlassEffectViewStyle, NSWindowOrderingMode};
    if AnyClass::get(c"NSGlassEffectView").is_none() {
        return false;
    }
    if GLASS.with(|g| g.borrow().is_some()) {
        return true;
    }
    let Some(content) = ns.contentView() else { return false };
    let glass = NSGlassEffectView::new(mtm);
    // Regular glass, no tint. Text legibility comes from a light dimming layer drawn by the web view behind the
    // text (Apple's guidance for text on glass), not from tinting the glass itself.
    glass.setStyle(NSGlassEffectViewStyle::Regular);
    glass.setTintColor(None);
    glass.setHidden(true);
    content.addSubview_positioned_relativeTo(&glass, NSWindowOrderingMode::Below, None);
    GLASS.with(|g| *g.borrow_mut() = Some(glass));
    apply_shape(&content, Shape { w: notch_width, h: notch_height, r: 10.0, visible: false, duration: 0.0 });
    true
}

#[cfg(target_os = "macos")]
fn apply_shape(content: &objc2_app_kit::NSView, shape: Shape) {
    use objc2_app_kit::{NSAnimatablePropertyContainer, NSAnimationContext};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use objc2_quartz_core::CAMediaTimingFunction;
    GLASS.with(|g| {
        let g = g.borrow();
        let Some(glass) = g.as_ref() else { return };
        let bounds = content.bounds();
        // Top-centred; extended upward by the radius so only the bottom corners are rounded (the top is off-window).
        let frame = NSRect::new(
            NSPoint::new((bounds.size.width - shape.w) / 2.0, bounds.size.height - shape.h),
            NSSize::new(shape.w, shape.h + shape.r),
        );
        glass.setCornerRadius(shape.r);
        if shape.visible {
            glass.setHidden(false);
        }
        if shape.duration <= 0.0 {
            glass.setFrame(frame);
            glass.setHidden(!shape.visible);
            return;
        }
        NSAnimationContext::beginGrouping();
        let ctx = NSAnimationContext::currentContext();
        ctx.setDuration(shape.duration);
        ctx.setAllowsImplicitAnimation(true);
        let [a, b, c, d] = SPRING;
        ctx.setTimingFunction(Some(&CAMediaTimingFunction::functionWithControlPoints(a, b, c, d)));
        glass.animator().setFrame(frame);
        NSAnimationContext::endGrouping();
        if !shape.visible {
            glass.setHidden(true);
        }
    });
}

/// Move the native glass to the island's new shape (hops to the main thread; no-op without glass).
pub fn set_shape<R: Runtime>(app: &AppHandle<R>, shape: Shape) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let a = app.clone();
        app.run_on_main_thread(move || {
            let Some(w) = a.get_webview_window("notch") else { return };
            let Ok(ptr) = w.ns_window() else { return };
            // SAFETY: the live NSWindow of the notch webview window; this closure runs on the main thread.
            let ns: &objc2_app_kit::NSWindow = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
            if let Some(content) = ns.contentView() {
                apply_shape(&content, shape);
            }
        })
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, shape);
    Ok(())
}

/// Position the notch window when already on the main thread (app setup).
pub fn place_now<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> Result<Geometry, String> {
    place_on_main(app, shared)
}

/// Position the notch window on the notch display (hops to the main thread) and return its geometry.
pub fn place<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> Result<Geometry, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let (a, s) = (app.clone(), shared.clone());
    app.run_on_main_thread(move || {
        tx.send(place_on_main(&a, &s)).ok();
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(2)).map_err(|_| "placing the notch timed out".to_string())?
}

/* ---------------- cursor tracking ---------------- */

#[cfg(target_os = "macos")]
fn cursor() -> Option<(f64, f64)> {
    use std::ffi::c_void;
    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *mut c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const c_void);
    }
    // SAFETY: CGEventCreate(NULL) returns a fresh event (or NULL) that we release; thread-safe CoreGraphics calls.
    unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return None;
        }
        let p = CGEventGetLocation(ev);
        CFRelease(ev);
        Some((p.x, p.y))
    }
}

#[cfg(not(target_os = "macos"))]
fn cursor() -> Option<(f64, f64)> {
    None
}

/// Poll the cursor (~60 Hz). On enter/leave of the hit rect, toggle click-through and tell the UI.
pub fn start_tracking<R: Runtime>(app: AppHandle<R>, shared: Shared) {
    std::thread::spawn(move || {
        let mut inside = false;
        loop {
            std::thread::sleep(POLL);
            let (origin, hit) = match shared.lock() {
                Ok(s) => (s.origin, s.hit),
                Err(_) => return,
            };
            let now = match (origin, hit, cursor()) {
                (Some(o), Some(h), Some(c)) => hit_test(o, &h, c),
                _ => false,
            };
            if now == inside {
                continue;
            }
            inside = now;
            if let Some(w) = app.get_webview_window("notch") {
                w.set_ignore_cursor_events(!inside).ok();
            }
            app.emit_to("notch", "glint://notch-hover", inside).ok();
        }
    });
}

pub fn set_hit(shared: &Shared, hit: Option<Rect>) -> Result<(), String> {
    shared.lock().map_err(|e| e.to_string())?.hit = hit;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_test_uses_window_origin() {
        let hit = Rect { x: 220.0, y: 0.0, w: 200.0, h: 40.0 };
        let origin = (415.0, 0.0);
        assert!(hit_test(origin, &hit, (735.0, 10.0)));
        assert!(hit_test(origin, &hit, (635.0, 0.0)));
        assert!(!hit_test(origin, &hit, (634.0, 10.0)));
        assert!(!hit_test(origin, &hit, (735.0, 41.0)));
        // A second display to the left: negative global x.
        assert!(hit_test((-1500.0, 0.0), &hit, (-1180.0, 20.0)));
    }
}
