//! Turn Glint's windows into non-activating panels so they can appear anywhere, including over another app's
//! full-screen Space. macOS only lets a *panel* from another app float there; an ordinary window, even with
//! "join all Spaces", stays on the Space it lives on. That made the notch stay behind when the user switched to a
//! full-screen app, and ⌥Space open the radial on a Space they couldn't see. Spotlight-style launchers and notch
//! apps work the same way.
//!
//! How: swap the window's class to a small NSPanel subclass (the same trick as the tauri-nspanel crate), then set
//! the non-activating style, keep it from hiding when Glint isn't the active app, and join every Space.
//! The swap only happens when the panel class adds no instance storage, so it can't touch the window's memory.

/// What a panel may do with the keyboard.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Keys {
    /// Takes typing (radial, pill) without activating Glint: the user's app stays frontmost.
    Accept,
    /// Never takes the keyboard (the notch: it must not steal typing from the pill).
    Never,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::Keys;
    use objc2::ffi::object_setClass;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::sel;
    use objc2_app_kit::{NSPanel, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask};
    use std::sync::OnceLock;

    type Getter = extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool;
    extern "C-unwind" fn yes(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }
    extern "C-unwind" fn no(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::NO
    }

    /// One registered NSPanel subclass per keyboard policy.
    fn class(keys: Keys) -> Option<&'static AnyClass> {
        static KEY: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        static NOKEY: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        let (cell, name) = match keys {
            Keys::Accept => (&KEY, c"GlintKeyPanel"),
            Keys::Never => (&NOKEY, c"GlintPassivePanel"),
        };
        *cell.get_or_init(|| {
            let mut b = ClassBuilder::new(name, AnyClass::get(c"NSPanel")?)?;
            let can_key: Getter = if keys == Keys::Accept { yes } else { no };
            // SAFETY: both methods take (self, _cmd) and return BOOL, matching AppKit's declarations.
            unsafe {
                b.add_method(sel!(canBecomeKeyWindow), can_key);
                b.add_method(sel!(canBecomeMainWindow), no as Getter);
            }
            Some(b.register())
        })
    }

    /// Convert `ns` into a panel. Returns false (and leaves the window as it was) if that isn't safe.
    pub fn make_panel(ns: &NSWindow, keys: Keys, stationary: bool) -> bool {
        let Some(panel_class) = class(keys) else { return false };
        let current = ns.class();
        if current == panel_class {
            return true;
        }
        // The swap is only safe if the panel class needs no more memory than the object already has.
        if panel_class.instance_size() > current.instance_size() {
            eprintln!("glint: panel class larger than the window class; leaving it as a window");
            return false;
        }
        // SAFETY: same-or-smaller instance layout (checked above); the panel class only overrides two BOOL getters.
        unsafe { object_setClass(ns as *const NSWindow as *mut AnyObject, panel_class) };

        ns.setStyleMask(ns.styleMask() | NSWindowStyleMask::NonactivatingPanel);
        ns.setHidesOnDeactivate(false);
        let mut behaviour = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle;
        if stationary {
            behaviour |= NSWindowCollectionBehavior::Stationary;
        }
        ns.setCollectionBehavior(behaviour);
        // SAFETY: the object is now an NSPanel subclass.
        let panel: &NSPanel = unsafe { &*(ns as *const NSWindow as *const NSPanel) };
        panel.setFloatingPanel(true);
        panel.setBecomesKeyOnlyIfNeeded(false);
        true
    }
}

/// Make a Tauri window a non-activating panel that can appear on every Space, full-screen apps included.
/// Call once on the main thread (app setup), before the window is first shown.
pub fn make_panel<R: tauri::Runtime>(w: &tauri::WebviewWindow<R>, keys: Keys, stationary: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        if objc2::MainThreadMarker::new().is_none() {
            return false;
        }
        let Ok(ptr) = w.ns_window() else { return false };
        // SAFETY: the live NSWindow of this webview window; we are on the main thread.
        let ns: &objc2_app_kit::NSWindow = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
        imp::make_panel(ns, keys, stationary)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (w, keys, stationary);
        false
    }
}
