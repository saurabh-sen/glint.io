//! Native Liquid Glass shapes for any Glint window (macOS 26+): a set of rounded `NSGlassEffectView`s inside one
//! `NSGlassEffectContainerView`, so shapes that come close melt into each other like Apple's own glass.
//! The UI draws content on top (the web view) and sends the shapes it wants; they animate with the curve and
//! duration it passes, so native glass and CSS move together. Without glass support every call is a no-op.

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};

/// One shape in window points (origin top-left).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct GlassShape {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub r: f64,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct GlassUpdate {
    pub shapes: Vec<GlassShape>,
    /// seconds; 0 jumps
    pub duration: f64,
    /// cubic-bezier control points (y may overshoot for a bounce)
    pub curve: [f32; 4],
    /// how close shapes must be before they merge (points)
    pub spacing: f64,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{GlassShape, GlassUpdate};
    use objc2::MainThreadMarker;
    use objc2::rc::Retained;
    use objc2::runtime::AnyClass;
    use objc2_app_kit::{
        NSAnimatablePropertyContainer, NSAnimationContext, NSGlassEffectContainerView, NSGlassEffectView,
        NSGlassEffectViewStyle, NSView, NSWindow, NSWindowOrderingMode,
    };
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use objc2_quartz_core::CAMediaTimingFunction;
    use std::cell::RefCell;
    use std::collections::HashMap;

    struct Layer {
        container: Retained<NSGlassEffectContainerView>,
        content: Retained<NSView>,
        views: Vec<Retained<NSGlassEffectView>>,
    }

    thread_local! {
        static LAYERS: RefCell<HashMap<String, Layer>> = RefCell::new(HashMap::new());
    }

    pub fn available() -> bool {
        AnyClass::get(c"NSGlassEffectView").is_some() && AnyClass::get(c"NSGlassEffectContainerView").is_some()
    }

    fn rect(bounds: NSRect, s: &GlassShape) -> NSRect {
        // Cocoa content views are bottom-left based.
        NSRect::new(NSPoint::new(s.x, bounds.size.height - s.y - s.h), NSSize::new(s.w, s.h))
    }

    pub fn apply(mtm: MainThreadMarker, label: &str, ns: &NSWindow, update: &GlassUpdate) {
        if !available() {
            return;
        }
        let Some(root) = ns.contentView() else { return };
        let bounds = root.bounds();
        LAYERS.with(|layers| {
            let mut layers = layers.borrow_mut();
            let layer = layers.entry(label.to_string()).or_insert_with(|| {
                let container = NSGlassEffectContainerView::new(mtm);
                container.setFrame(bounds);
                let content = NSView::new(mtm);
                content.setFrame(bounds);
                container.setContentView(Some(&content));
                root.addSubview_positioned_relativeTo(&container, NSWindowOrderingMode::Below, None);
                Layer { container, content, views: Vec::new() }
            });
            layer.container.setFrame(bounds);
            layer.content.setFrame(bounds);
            layer.container.setSpacing(update.spacing);

            while layer.views.len() < update.shapes.len() {
                let v = NSGlassEffectView::new(mtm);
                v.setStyle(NSGlassEffectViewStyle::Regular);
                v.setTintColor(None);
                if let Some(s) = update.shapes.get(layer.views.len()) {
                    v.setFrame(rect(bounds, s));
                    v.setCornerRadius(s.r);
                }
                layer.content.addSubview(&v);
                layer.views.push(v);
            }
            for (i, v) in layer.views.iter().enumerate() {
                v.setHidden(i >= update.shapes.len());
            }

            let animate = update.duration > 0.0;
            if animate {
                NSAnimationContext::beginGrouping();
                let ctx = NSAnimationContext::currentContext();
                ctx.setDuration(update.duration);
                ctx.setAllowsImplicitAnimation(true);
                let [a, b, c, d] = update.curve;
                ctx.setTimingFunction(Some(&CAMediaTimingFunction::functionWithControlPoints(a, b, c, d)));
            }
            for (v, s) in layer.views.iter().zip(&update.shapes) {
                v.setCornerRadius(s.r);
                if animate {
                    v.animator().setFrame(rect(bounds, s));
                } else {
                    v.setFrame(rect(bounds, s));
                }
            }
            if animate {
                NSAnimationContext::endGrouping();
            }
        });
    }
}

/// Whether native Liquid Glass shapes are available on this Mac.
pub fn available() -> bool {
    #[cfg(target_os = "macos")]
    return imp::available();
    #[cfg(not(target_os = "macos"))]
    false
}

/// Set (and animate to) the glass shapes of a window. Hops to the main thread.
pub fn set_shapes<R: Runtime>(app: &AppHandle<R>, label: String, update: GlassUpdate) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let a = app.clone();
        app.run_on_main_thread(move || {
            let Some(mtm) = objc2::MainThreadMarker::new() else { return };
            let Some(w) = a.get_webview_window(&label) else { return };
            let Ok(ptr) = w.ns_window() else { return };
            // SAFETY: the live NSWindow of this webview window; this closure runs on the main thread.
            let ns: &objc2_app_kit::NSWindow = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
            imp::apply(mtm, &label, ns, &update);
        })
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, label, update);
    Ok(())
}
