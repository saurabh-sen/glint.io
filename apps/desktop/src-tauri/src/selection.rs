//! Text the user had selected on screen when they pressed the trigger, read through the macOS Accessibility API
//! (the frontmost app's `AXFocusedUIElement` → `AXSelectedText`). The trigger only notes WHICH app is frontmost
//! (instant) and reads the selection from that app on a background thread, so a slow app can never delay the
//! menu; asking the app directly (not "whatever is focused system-wide") keeps working after Glint takes focus.
//! The pill collects it with `take_selection`. Needs the Accessibility permission; the first capture without it
//! asks macOS to show the permission prompt (once).
//! Apps that don't expose their selection to Accessibility simply yield nothing.

use serde::Serialize;

/// Longest selection we keep (characters); the rest is cut so the model's context stays small.
pub const MAX_CHARS: usize = 8_000;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Captured {
    pub text: String,
    /// The app the text was selected in (frontmost app at capture time).
    pub app: Option<String>,
}

/// Trim, drop empties, cap the length on a character boundary.
pub fn clean(text: &str) -> Option<String> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    Some(match t.char_indices().nth(MAX_CHARS) {
        Some((i, _)) => format!("{}…", &t[..i]),
        None => t.to_string(),
    })
}

#[cfg(target_os = "macos")]
mod ax {
    use objc2::rc::Retained;
    use objc2_foundation::{NSDictionary, NSNumber, NSString};
    use std::ffi::c_void;

    type CFTypeRef = *const c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: *mut CFTypeRef) -> i32;
        fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
    }

    /// Trusted for Accessibility; when not, ask macOS to show its prompt (it only does so once).
    pub fn trusted(prompt: bool) -> bool {
        // SAFETY: plain C calls; the options dictionary outlives the call.
        unsafe {
            if AXIsProcessTrusted() {
                return true;
            }
            if prompt {
                let key = NSString::from_str("AXTrustedCheckOptionPrompt");
                let yes = NSNumber::new_bool(true);
                let opts: Retained<NSDictionary<NSString, NSNumber>> = NSDictionary::from_slices(&[&*key], &[&*yes]);
                return AXIsProcessTrustedWithOptions(Retained::as_ptr(&opts) as CFTypeRef);
            }
            false
        }
    }

    /// Copy one attribute; the caller releases the result.
    unsafe fn copy_attr(element: CFTypeRef, name: &str) -> Option<CFTypeRef> {
        let attr = NSString::from_str(name);
        let mut value: CFTypeRef = std::ptr::null();
        // SAFETY: NSString is toll-free bridged to CFString; `value` is an out-pointer.
        let err = unsafe { AXUIElementCopyAttributeValue(element, Retained::as_ptr(&attr) as CFTypeRef, &mut value) };
        (err == 0 && !value.is_null()).then_some(value)
    }

    pub fn selected_text(pid: i32) -> Option<String> {
        // SAFETY: every CF object we get with "Copy"/"Create" is released exactly once.
        unsafe {
            let app = AXUIElementCreateApplication(pid);
            if app.is_null() {
                return None;
            }
            // A frozen app gives up quickly (this runs off the main thread anyway).
            AXUIElementSetMessagingTimeout(app, 0.4);
            let focused = copy_attr(app, "AXFocusedUIElement");
            CFRelease(app);
            let focused = focused?;
            let text = copy_attr(focused, "AXSelectedText");
            CFRelease(focused);
            let text = text?;
            let out = (CFGetTypeID(text) == CFStringGetTypeID()).then(|| (*(text as *const NSString)).to_string());
            CFRelease(text);
            out
        }
    }

    /// The frontmost app's pid and name (cheap: no Accessibility round-trip).
    pub fn frontmost() -> Option<(i32, Option<String>)> {
        let app = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication()?;
        Some((app.processIdentifier(), app.localizedName().map(|n| n.to_string())))
    }
}

/// The app whose selection to read: the frontmost one, unless that is Glint itself.
#[derive(Debug, Clone)]
pub struct Target {
    pid: i32,
    app: Option<String>,
}

/// Note the frontmost app (instant; call before any Glint window takes focus).
pub fn target() -> Option<Target> {
    #[cfg(target_os = "macos")]
    {
        let (pid, app) = ax::frontmost()?;
        (pid != std::process::id() as i32).then_some(Target { pid, app })
    }
    #[cfg(not(target_os = "macos"))]
    None
}

/// Read the target app's selection (may block up to ~0.4 s on a slow app: call off the main thread). None when
/// nothing is selected, the app doesn't expose it, or Accessibility isn't granted yet (then macOS is asked to
/// show its prompt).
pub fn capture(target: &Target) -> Option<Captured> {
    #[cfg(target_os = "macos")]
    {
        if !ax::trusted(true) {
            return None;
        }
        let text = clean(&ax::selected_text(target.pid)?)?;
        Some(Captured { text, app: target.app.clone() })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        None
    }
}

/// The selection slot the trigger fills and the pill empties. `pending` while the background read is running.
#[derive(Debug, Default)]
pub struct Slot {
    pub pending: bool,
    pub value: Option<Captured>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_trims_and_caps() {
        assert_eq!(clean("  \n "), None);
        assert_eq!(clean("  hello \n").as_deref(), Some("hello"));
        let long = "é".repeat(MAX_CHARS + 10);
        let c = clean(&long).unwrap();
        assert_eq!(c.chars().count(), MAX_CHARS + 1);
        assert!(c.ends_with('…'));
    }
}
