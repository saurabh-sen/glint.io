//! Computer use through the macOS Accessibility API: Glint reads an app's window as a numbered list of
//! elements (buttons, fields, menus, text) and acts on them by number.
//!
//! - `tree` takes a snapshot of the target app's front window. Each listed element gets an id; the elements
//!   themselves are kept (retained) until the next snapshot, so ids from an older snapshot stop working.
//! - `click` prefers the element's own `AXPress` action (no mouse movement, works while the user's pointer
//!   stays put); elements without one get a real mouse click at their centre.
//! - `type_text` focuses the element and types through keyboard events, or sets the field's value directly.
//! - `key_press` sends one key combination ("cmd+t", "return", "down").
//!
//! Safety, enforced here whatever the model or the UI says:
//! - every action needs `confirmed` (the user pressed Confirm or chose "Allow for this task");
//! - never acts on Glint itself, never types into or reads password fields;
//! - before every action Glint waits for the keyboard and mouse to be idle; if the user keeps using them,
//!   the action is refused (the user took over).
//!
//! Needs the Accessibility permission.

/// Elements listed per snapshot; the rest are counted but not shown.
pub const MAX_ELEMENTS: usize = 250;
/// Nodes visited per snapshot (big tables and web pages have thousands).
pub const MAX_VISITED: usize = 6_000;
pub const MAX_DEPTH: usize = 40;
/// Characters of a label or value shown per element.
pub const LABEL_CHARS: usize = 80;
/// Longest text one `type_text` call types.
pub const MAX_TYPE_CHARS: usize = 4_000;
/// The user counts as idle after this long without keyboard or mouse input (seconds).
pub const IDLE_SECS: f64 = 0.6;
/// How long an action waits for the user to stop before giving up (milliseconds).
pub const IDLE_WAIT_MS: u64 = 3_000;

pub const NEED_PERMISSION: &str =
    "Glint needs the Accessibility permission to see and use other apps. Call ask_permission with pane \"accessibility\", then retry.";
pub const USER_ACTIVE: &str = "The user is using the keyboard or mouse, so Glint did not act (they took over). Stop and tell them; don't retry on your own.";
pub const SECURE: &str = "That is a password field. Glint never types passwords; ask the user to type it.";
pub const STALE: &str = "That element id is from an older snapshot or no longer exists. Call ui_tree again and use the new ids.";

/* ---------------- companion cursor hook ---------------- */

/// Shows the companion cursor (set at startup to `companion::show`; absent in tests).
pub type CueFn = Box<dyn Fn(crate::companion::Kind, f64, f64, String) + Send + Sync>;
static CUE: std::sync::OnceLock<CueFn> = std::sync::OnceLock::new();
/// How long the cursor takes to glide to its target before Glint acts (the overlay animates in ~500 ms).
pub const GLIDE_MS: u64 = 600;

pub fn set_cue(f: CueFn) {
    CUE.set(f).ok();
}

/// Glide the companion cursor to (x, y) and wait for it to arrive. False when there is no overlay.
fn cue_and_wait(kind: crate::companion::Kind, x: f64, y: f64, label: String) -> bool {
    let Some(f) = CUE.get() else { return false };
    f(kind, x, y, label);
    std::thread::sleep(std::time::Duration::from_millis(GLIDE_MS));
    true
}

/// Typing pace when the user can watch: (characters per event, milliseconds between events). About 1.5 s for
/// a sentence, never slower than ~30 characters a second, so long text still finishes quickly.
pub fn typing_pace(chars: usize, watched: bool) -> (usize, u64) {
    if !watched {
        return (16, 10);
    }
    let per_event = (chars / 120).clamp(1, 6);
    let events = chars.div_ceil(per_event).max(1) as u64;
    (per_event, (1_500 / events).clamp(8, 35))
}

/// One element as read from Accessibility. Pure data, so filtering and formatting are testable.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Item {
    pub role: String,
    pub subrole: String,
    pub title: String,
    pub description: String,
    pub value: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub enabled: bool,
    pub focused: bool,
    /// Menus: the menu is open (its items are on screen).
    pub selected: bool,
}

/// Walk into this element's children? A closed menu's items exist in the tree but aren't on screen.
pub fn descend(item: &Item) -> bool {
    !(item.role == "AXMenuBarItem" && !item.selected)
}

/// Roles the model can act on.
const ACTIONABLE: [&str; 21] = [
    "AXButton",
    "AXCheckBox",
    "AXRadioButton",
    "AXPopUpButton",
    "AXMenuButton",
    "AXMenuItem",
    "AXMenuBarItem",
    "AXTextField",
    "AXTextArea",
    "AXSearchField",
    "AXSecureTextField",
    "AXComboBox",
    "AXLink",
    "AXSlider",
    "AXIncrementor",
    "AXDisclosureTriangle",
    "AXTab",
    "AXCell",
    "AXRow",
    "AXSwitch",
    "AXColorWell",
];
/// Roles listed only for context (what the window says), when they have text.
const TEXTUAL: [&str; 3] = ["AXStaticText", "AXHeading", "AXImage"];
/// Roles whose value is the user's own text (shown, but cut).
const TEXT_INPUT: [&str; 5] = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXSecureTextField"];

pub fn is_secure(item: &Item) -> bool {
    item.role == "AXSecureTextField" || item.subrole == "AXSecureTextField"
}

pub fn is_text_input(item: &Item) -> bool {
    TEXT_INPUT.contains(&item.role.as_str())
}

/// Collapse whitespace and cut to `n` characters.
pub fn tidy(s: &str, n: usize) -> String {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    match one_line.char_indices().nth(n) {
        Some((i, _)) => format!("{}…", &one_line[..i]),
        None => one_line,
    }
}

/// What the element is called: its title, else its description, else (for plain text) its value.
pub fn label(item: &Item) -> String {
    let pick = [&item.title, &item.description]
        .into_iter()
        .find(|s| !s.trim().is_empty())
        .cloned()
        .or_else(|| (TEXTUAL.contains(&item.role.as_str()) && !item.value.trim().is_empty()).then(|| item.value.clone()))
        .unwrap_or_default();
    tidy(&pick, LABEL_CHARS)
}

/// Worth listing: visible, and either actionable or text that tells the model what's on screen.
pub fn keep(item: &Item) -> bool {
    if item.w < 1.0 || item.h < 1.0 {
        return false;
    }
    let role = item.role.as_str();
    if ACTIONABLE.contains(&role) {
        return true;
    }
    TEXTUAL.contains(&role) && !label(item).is_empty()
}

/// One line per element: `[12] Button "Send" (840,612 80×28)` plus value and flags.
pub fn line(id: usize, item: &Item) -> String {
    let role = item.role.strip_prefix("AX").unwrap_or(&item.role);
    let mut s = format!("[{id}] {role}");
    let l = label(item);
    if !l.is_empty() {
        s.push_str(&format!(" \"{l}\""));
    }
    if is_secure(item) {
        s.push_str(" (password field: Glint never types here)");
    } else if !item.value.trim().is_empty() && !TEXTUAL.contains(&item.role.as_str()) {
        s.push_str(&format!(" value=\"{}\"", tidy(&item.value, LABEL_CHARS)));
    }
    s.push_str(&format!(" ({:.0},{:.0} {:.0}×{:.0})", item.x, item.y, item.w, item.h));
    if !item.enabled {
        s.push_str(" disabled");
    }
    if item.focused {
        s.push_str(" focused");
    }
    s
}

/// The text the model gets back from `ui_tree`.
pub fn format_tree(app: &str, window: &str, items: &[(usize, Item)], hidden: usize) -> String {
    let mut out = format!("App: {app}");
    if !window.trim().is_empty() {
        out.push_str(&format!(" · window \"{}\"", tidy(window, LABEL_CHARS)));
    }
    out.push_str(&format!("\n{} elements (screen points, x,y = top-left):\n", items.len()));
    for (id, item) in items {
        out.push_str(&line(*id, item));
        out.push('\n');
    }
    if hidden > 0 {
        out.push_str(&format!("… {hidden} more elements not listed. Act on what is listed, or scroll and call ui_tree again.\n"));
    }
    if items.is_empty() {
        out.push_str("(nothing readable: the app may not support Accessibility, or its window is empty)\n");
    }
    out
}

/* ---------------- keys ---------------- */

pub const FLAG_SHIFT: u64 = 0x20000;
pub const FLAG_CONTROL: u64 = 0x40000;
pub const FLAG_OPTION: u64 = 0x80000;
pub const FLAG_COMMAND: u64 = 0x100000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyCombo {
    pub code: u16,
    pub flags: u64,
}

/// macOS virtual key code for a key name (ANSI layout).
fn key_code(name: &str) -> Option<u16> {
    let c = match name {
        "a" => 0, "s" => 1, "d" => 2, "f" => 3, "h" => 4, "g" => 5, "z" => 6, "x" => 7, "c" => 8, "v" => 9,
        "b" => 11, "q" => 12, "w" => 13, "e" => 14, "r" => 15, "y" => 16, "t" => 17, "1" => 18, "2" => 19,
        "3" => 20, "4" => 21, "6" => 22, "5" => 23, "=" => 24, "9" => 25, "7" => 26, "-" => 27, "8" => 28,
        "0" => 29, "]" => 30, "o" => 31, "u" => 32, "[" => 33, "i" => 34, "p" => 35, "l" => 37, "j" => 38,
        "'" => 39, "k" => 40, ";" => 41, "\\" => 42, "," => 43, "/" => 44, "n" => 45, "m" => 46, "." => 47,
        "`" => 50,
        "return" | "enter" => 36,
        "tab" => 48,
        "space" => 49,
        "delete" | "backspace" => 51,
        "escape" | "esc" => 53,
        "forwarddelete" | "forward_delete" => 117,
        "home" => 115,
        "end" => 119,
        "pageup" | "page_up" => 116,
        "pagedown" | "page_down" => 121,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "f1" => 122, "f2" => 120, "f3" => 99, "f4" => 118, "f5" => 96, "f6" => 97, "f7" => 98, "f8" => 100,
        "f9" => 101, "f10" => 109, "f11" => 103, "f12" => 111,
        _ => return None,
    };
    Some(c)
}

/// Parse "cmd+shift+t", "Return", "ctrl+a", "⌘K". Exactly one non-modifier key.
pub fn parse_keys(s: &str) -> Result<KeyCombo, String> {
    let s = s.trim().to_lowercase().replace('⌘', "cmd+").replace('⇧', "shift+").replace('⌥', "alt+").replace('⌃', "ctrl+");
    if s.is_empty() {
        return Err("no key given".into());
    }
    let mut flags = 0u64;
    let mut key: Option<u16> = None;
    // "+" alone or as the last part means the plus key, which we don't support; split keeps it simple.
    for part in s.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        match part {
            "cmd" | "command" | "meta" | "super" => flags |= FLAG_COMMAND,
            "shift" => flags |= FLAG_SHIFT,
            "alt" | "option" | "opt" => flags |= FLAG_OPTION,
            "ctrl" | "control" => flags |= FLAG_CONTROL,
            other => {
                if key.is_some() {
                    return Err(format!("\"{s}\" has more than one key; send one combination per call"));
                }
                key = Some(key_code(other).ok_or_else(|| format!("unknown key \"{other}\""))?);
            }
        }
    }
    key.map(|code| KeyCombo { code, flags }).ok_or_else(|| format!("\"{s}\" has no key, only modifiers"))
}

/// Text split into what is typed as characters and the line breaks between (typed as Return).
pub fn type_segments(text: &str) -> Vec<&str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// UTF-16 chunks small enough for one keyboard event each (macOS takes up to 20 units per event).
pub fn utf16_chunks(text: &str, max: usize) -> Vec<Vec<u16>> {
    let mut out: Vec<Vec<u16>> = Vec::new();
    let mut cur: Vec<u16> = Vec::new();
    for ch in text.chars() {
        let mut buf = [0u16; 2];
        let units = ch.encode_utf16(&mut buf);
        if !cur.is_empty() && cur.len() + units.len() > max {
            out.push(std::mem::take(&mut cur));
        }
        cur.extend_from_slice(units);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Check `confirmed` and the text limits before touching anything.
pub fn check_type_request(text: &str, confirmed: bool) -> Result<(), String> {
    if !confirmed {
        return Err("controlling apps needs the user's confirmation".into());
    }
    if text.is_empty() {
        return Err("nothing to type".into());
    }
    if text.chars().count() > MAX_TYPE_CHARS {
        return Err(format!("too much text for one call (max {MAX_TYPE_CHARS} characters)"));
    }
    Ok(())
}

/* ---------------- macOS ---------------- */

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2::rc::Retained;
    use objc2_foundation::{NSArray, NSString};
    use std::ffi::c_void;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    pub type CFTypeRef = *const c_void;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    const AX_VALUE_CGPOINT: u32 = 1;
    const AX_VALUE_CGSIZE: u32 = 2;
    const AX_ERR_INVALID_ELEMENT: i32 = -25202;
    const AX_ERR_CANNOT_COMPLETE: i32 = -25204;
    const AX_ERR_ACTION_UNSUPPORTED: i32 = -25206; // AXPress missing after all: falls back to a mouse click
    const HID_SYSTEM_STATE: i32 = 1;
    const ANY_INPUT: u32 = u32::MAX;
    const HID_EVENT_TAP: u32 = 0;
    const MOUSE_DOWN: u32 = 1;
    const MOUSE_UP: u32 = 2;
    const MOUSE_MOVED: u32 = 5;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: *mut CFTypeRef) -> i32;
        fn AXUIElementCopyMultipleAttributeValues(element: CFTypeRef, attributes: CFTypeRef, options: u32, values: *mut CFTypeRef) -> i32;
        fn AXUIElementSetAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: CFTypeRef) -> i32;
        fn AXUIElementIsAttributeSettable(element: CFTypeRef, attribute: CFTypeRef, settable: *mut u8) -> i32;
        fn AXUIElementCopyActionNames(element: CFTypeRef, names: *mut CFTypeRef) -> i32;
        fn AXUIElementPerformAction(element: CFTypeRef, action: CFTypeRef) -> i32;
        fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
        fn AXValueGetTypeID() -> usize;
        fn AXValueGetType(value: CFTypeRef) -> u32;
        fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: CFTypeRef);
        fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(b: CFTypeRef) -> bool;
        fn CFArrayGetTypeID() -> usize;
        fn CFArrayGetCount(array: CFTypeRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFTypeRef, idx: isize) -> CFTypeRef;
        static kCFBooleanTrue: CFTypeRef;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreateKeyboardEvent(source: CFTypeRef, keycode: u16, down: bool) -> CFTypeRef;
        fn CGEventKeyboardSetUnicodeString(event: CFTypeRef, len: usize, chars: *const u16);
        fn CGEventSetFlags(event: CFTypeRef, flags: u64);
        fn CGEventPostToPid(pid: i32, event: CFTypeRef);
        fn CGEventPost(tap: u32, event: CFTypeRef);
        fn CGEventCreateMouseEvent(source: CFTypeRef, kind: u32, point: CGPoint, button: u32) -> CFTypeRef;
        fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
        // Same signatures as notch.rs (one symbol, one declaration shape).
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *mut c_void) -> CGPoint;
    }

    /// A retained AXUIElement, released on drop. AX references are plain CF objects, safe to move between threads.
    pub struct AxRef(CFTypeRef);
    unsafe impl Send for AxRef {}
    impl Drop for AxRef {
        fn drop(&mut self) {
            // SAFETY: we own exactly one retain on this object.
            unsafe { CFRelease(self.0) }
        }
    }
    impl AxRef {
        /// Take ownership of a +1 reference (from Copy/Create).
        fn owned(r: CFTypeRef) -> Option<AxRef> {
            (!r.is_null()).then_some(AxRef(r))
        }
        /// Retain a borrowed reference (e.g. from an array we are about to release).
        fn retained(r: CFTypeRef) -> Option<AxRef> {
            // SAFETY: r is a valid CF object borrowed from a live container.
            (!r.is_null()).then(|| AxRef(unsafe { CFRetain(r) }))
        }
    }

    struct Snapshot {
        pid: i32,
        app: String,
        elements: Vec<(Item, AxRef)>,
    }

    static SNAPSHOT: Mutex<Option<Snapshot>> = Mutex::new(None);
    /// The app that was in front when the user pressed the trigger (Glint's own windows are in front while they type).
    static LAST_APP: Mutex<Option<(i32, String)>> = Mutex::new(None);

    fn ns(s: &str) -> Retained<NSString> {
        NSString::from_str(s)
    }
    fn cf<T: objc2::Message>(r: &Retained<T>) -> CFTypeRef {
        Retained::as_ptr(r) as CFTypeRef
    }

    pub fn trusted() -> bool {
        // SAFETY: plain C call.
        unsafe { AXIsProcessTrusted() }
    }

    unsafe fn copy_attr(element: CFTypeRef, name: &str) -> Option<CFTypeRef> {
        let attr = ns(name);
        let mut value: CFTypeRef = std::ptr::null();
        // SAFETY: NSString is toll-free bridged to CFString; `value` is an out-pointer.
        let err = unsafe { AXUIElementCopyAttributeValue(element, cf(&attr), &mut value) };
        (err == 0 && !value.is_null()).then_some(value)
    }

    unsafe fn as_string(v: CFTypeRef) -> Option<String> {
        // SAFETY: type checked before the cast.
        unsafe { (CFGetTypeID(v) == CFStringGetTypeID()).then(|| (*(v as *const NSString)).to_string()) }
    }
    unsafe fn as_bool(v: CFTypeRef) -> Option<bool> {
        unsafe { (CFGetTypeID(v) == CFBooleanGetTypeID()).then(|| CFBooleanGetValue(v)) }
    }
    unsafe fn as_point(v: CFTypeRef) -> Option<CGPoint> {
        unsafe {
            if CFGetTypeID(v) != AXValueGetTypeID() || AXValueGetType(v) != AX_VALUE_CGPOINT {
                return None;
            }
            let mut p = CGPoint::default();
            AXValueGetValue(v, AX_VALUE_CGPOINT, &mut p as *mut CGPoint as *mut c_void).then_some(p)
        }
    }
    unsafe fn as_size(v: CFTypeRef) -> Option<CGSize> {
        unsafe {
            if CFGetTypeID(v) != AXValueGetTypeID() || AXValueGetType(v) != AX_VALUE_CGSIZE {
                return None;
            }
            let mut s = CGSize::default();
            AXValueGetValue(v, AX_VALUE_CGSIZE, &mut s as *mut CGSize as *mut c_void).then_some(s)
        }
    }

    /// The attributes read per node, in one round trip.
    const ATTRS: [&str; 11] = [
        "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXPosition", "AXSize", "AXEnabled", "AXFocused", "AXChildren",
        "AXSelected",
    ];

    /// Read one node: its Item and its children (retained).
    unsafe fn read_node(element: CFTypeRef, names: CFTypeRef) -> Option<(Item, Vec<AxRef>)> {
        let mut values: CFTypeRef = std::ptr::null();
        // SAFETY: options 0 = keep going past missing attributes (they come back as AXValue errors).
        let err = unsafe { AXUIElementCopyMultipleAttributeValues(element, names, 0, &mut values) };
        if err != 0 || values.is_null() {
            return None;
        }
        let values = AxRef::owned(values)?;
        let get = |i: usize| -> Option<CFTypeRef> {
            // SAFETY: index checked against the count; the array lives as long as `values`.
            unsafe {
                ((i as isize) < CFArrayGetCount(values.0))
                    .then(|| CFArrayGetValueAtIndex(values.0, i as isize))
                    .filter(|v| !v.is_null())
            }
        };
        let s = |i| get(i).and_then(|v| unsafe { as_string(v) }).unwrap_or_default();
        let mut item = Item {
            role: s(0),
            subrole: s(1),
            title: s(2),
            description: s(3),
            enabled: true,
            ..Item::default()
        };
        // Never read what is in a password field.
        if !is_secure(&item) {
            item.value = get(4).and_then(|v| unsafe { as_string(v) }).map(|v| tidy(&v, LABEL_CHARS * 2)).unwrap_or_default();
        }
        if let Some(p) = get(5).and_then(|v| unsafe { as_point(v) }) {
            item.x = p.x;
            item.y = p.y;
        }
        if let Some(z) = get(6).and_then(|v| unsafe { as_size(v) }) {
            item.w = z.width;
            item.h = z.height;
        }
        item.enabled = get(7).and_then(|v| unsafe { as_bool(v) }).unwrap_or(true);
        item.focused = get(8).and_then(|v| unsafe { as_bool(v) }).unwrap_or(false);
        item.selected = get(10).and_then(|v| unsafe { as_bool(v) }).unwrap_or(false);
        let mut children = Vec::new();
        if let Some(arr) = get(9) {
            // SAFETY: type checked; each child is retained before `values` (which owns the array) is released.
            unsafe {
                if CFGetTypeID(arr) == CFArrayGetTypeID() {
                    for i in 0..CFArrayGetCount(arr) {
                        if let Some(c) = AxRef::retained(CFArrayGetValueAtIndex(arr, i)) {
                            children.push(c);
                        }
                    }
                }
            }
        }
        Some((item, children))
    }

    /* ----- which app ----- */

    fn frontmost() -> Option<(i32, String)> {
        let app = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication()?;
        Some((app.processIdentifier(), app.localizedName().map(|n| n.to_string()).unwrap_or_default()))
    }

    pub fn remember_frontmost() {
        if let Some((pid, name)) = frontmost().filter(|(pid, _)| *pid != std::process::id() as i32)
            && let Ok(mut g) = LAST_APP.lock()
        {
            *g = Some((pid, name));
        }
    }

    /// Name of the app the user was in when they pressed the trigger.
    pub fn front_app() -> Option<String> {
        LAST_APP.lock().ok().and_then(|g| g.as_ref().map(|(_, n)| n.clone())).filter(|n| !n.is_empty())
    }

    fn by_name(name: &str) -> Option<(i32, String)> {
        let want = name.trim().trim_end_matches(".app").to_lowercase();
        let apps = objc2_app_kit::NSWorkspace::sharedWorkspace().runningApplications();
        let all: Vec<(i32, String)> = apps
            .iter()
            .filter_map(|a| a.localizedName().map(|n| (a.processIdentifier(), n.to_string())))
            .collect();
        all.iter()
            .find(|(_, n)| n.to_lowercase() == want)
            .or_else(|| all.iter().find(|(_, n)| n.to_lowercase().starts_with(&want)))
            .cloned()
    }

    /// The app to read: the one named, else the frontmost app (unless that is Glint), else the app that was in front
    /// when the user pressed the trigger.
    fn resolve(app: Option<&str>) -> Result<(i32, String), String> {
        let me = std::process::id() as i32;
        let found = match app.map(str::trim).filter(|a| !a.is_empty()) {
            Some(name) => by_name(name).ok_or_else(|| format!("\"{name}\" isn't running. Open it first (open tool), then call ui_tree."))?,
            None => frontmost()
                .filter(|(pid, _)| *pid != me)
                .or_else(|| LAST_APP.lock().ok().and_then(|g| g.clone()))
                .ok_or("No app to look at. Name one with the app argument.")?,
        };
        if found.0 == me {
            return Err("Glint can't control its own windows.".into());
        }
        Ok(found)
    }

    /* ----- snapshot ----- */

    pub fn tree(app: Option<&str>) -> Result<String, String> {
        if !trusted() {
            return Err(NEED_PERMISSION.into());
        }
        let (pid, name) = resolve(app)?;
        // SAFETY: every Create/Copy result is owned by an AxRef and released once.
        let app_el = AxRef::owned(unsafe { AXUIElementCreateApplication(pid) }).ok_or("couldn't reach the app")?;
        unsafe {
            AXUIElementSetMessagingTimeout(app_el.0, 0.5);
            // Electron apps (Slack, VS Code, Discord…) only build their tree when asked; others ignore this.
            let manual = ns("AXManualAccessibility");
            AXUIElementSetAttributeValue(app_el.0, cf(&manual), kCFBooleanTrue);
        }
        let window = unsafe { copy_attr(app_el.0, "AXFocusedWindow").or_else(|| copy_attr(app_el.0, "AXMainWindow")) }
            .and_then(AxRef::owned);
        let menu_bar = unsafe { copy_attr(app_el.0, "AXMenuBar") }.and_then(AxRef::owned);
        let window_title = window
            .as_ref()
            .and_then(|w| unsafe { copy_attr(w.0, "AXTitle") })
            .and_then(AxRef::owned)
            .and_then(|t| unsafe { as_string(t.0) })
            .unwrap_or_default();

        let names: Vec<Retained<NSString>> = ATTRS.iter().map(|a| ns(a)).collect();
        let refs: Vec<&NSString> = names.iter().map(|n| &**n).collect();
        let names_arr = NSArray::from_slice(&refs);

        let started = Instant::now();
        // The window first, then the menu bar (a stack: pushed last, read first).
        let mut stack: Vec<(AxRef, usize)> = Vec::new();
        stack.extend(menu_bar.and_then(|m| AxRef::retained(m.0)).map(|m| (m, 0)));
        stack.extend(window.as_ref().and_then(|w| AxRef::retained(w.0)).map(|w| (w, 0)));
        if stack.is_empty() {
            stack.push((AxRef::retained(app_el.0).ok_or("couldn't reach the app")?, 0));
        }
        let mut kept: Vec<(Item, AxRef)> = Vec::new();
        let mut hidden = 0usize;
        let mut visited = 0usize;
        while let Some((el, depth)) = stack.pop() {
            visited += 1;
            if visited > MAX_VISITED || started.elapsed() > Duration::from_millis(2_500) {
                break;
            }
            let Some((item, children)) = (unsafe { read_node(el.0, cf(&names_arr)) }) else { continue };
            if depth < MAX_DEPTH && descend(&item) {
                // Reverse so the first child is read first (reading order).
                stack.extend(children.into_iter().rev().map(|c| (c, depth + 1)));
            }
            if keep(&item) {
                if kept.len() < MAX_ELEMENTS {
                    kept.push((item, el));
                } else {
                    hidden += 1;
                }
            }
        }
        let listed: Vec<(usize, Item)> = kept.iter().enumerate().map(|(i, (it, _))| (i + 1, it.clone())).collect();
        let text = format_tree(&name, &window_title, &listed, hidden);
        if let Ok(mut g) = SNAPSHOT.lock() {
            *g = Some(Snapshot { pid, app: name, elements: kept });
        }
        Ok(text)
    }

    /* ----- acting ----- */

    /// Wait until the user's keyboard and mouse have been still for IDLE_SECS; refuse if they keep going.
    fn wait_for_idle() -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_millis(IDLE_WAIT_MS);
        loop {
            // SAFETY: plain C call.
            let idle = unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT) };
            if idle >= IDLE_SECS {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(USER_ACTIVE.into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// Run `f` on element `id` of the latest snapshot.
    fn with_element<T>(id: usize, f: impl FnOnce(i32, &str, &Item, CFTypeRef) -> Result<T, String>) -> Result<T, String> {
        let guard = SNAPSHOT.lock().map_err(|e| e.to_string())?;
        let snap = guard.as_ref().ok_or("No snapshot yet. Call ui_tree first.")?;
        let (item, el) = id.checked_sub(1).and_then(|i| snap.elements.get(i)).ok_or(STALE)?;
        f(snap.pid, &snap.app, item, el.0)
    }

    fn describe(item: &Item) -> String {
        let role = item.role.strip_prefix("AX").unwrap_or(&item.role);
        let l = label(item);
        if l.is_empty() { role.to_string() } else { format!("{role} \"{l}\"") }
    }

    /// Bring the app to the front through Accessibility (works from a background app, unlike activate()).
    fn bring_to_front(pid: i32) {
        // SAFETY: the app element is owned and released by AxRef.
        if let Some(app_el) = AxRef::owned(unsafe { AXUIElementCreateApplication(pid) }) {
            let attr = ns("AXFrontmost");
            unsafe { AXUIElementSetAttributeValue(app_el.0, cf(&attr), kCFBooleanTrue) };
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    fn ax_error(err: i32) -> String {
        match err {
            AX_ERR_INVALID_ELEMENT => STALE.into(),
            AX_ERR_CANNOT_COMPLETE => "The app didn't respond (busy?). Wait a moment and call ui_tree again.".into(),
            AX_ERR_ACTION_UNSUPPORTED => "That element can't do this.".into(),
            e => format!("Accessibility error {e}"),
        }
    }

    fn has_action(el: CFTypeRef, action: &str) -> bool {
        let mut names: CFTypeRef = std::ptr::null();
        // SAFETY: out-pointer; result owned by AxRef.
        if unsafe { AXUIElementCopyActionNames(el, &mut names) } != 0 {
            return false;
        }
        let Some(names) = AxRef::owned(names) else { return false };
        // SAFETY: CFArray of CFStrings, borrowed while `names` lives.
        unsafe {
            (0..CFArrayGetCount(names.0)).any(|i| as_string(CFArrayGetValueAtIndex(names.0, i)).is_some_and(|n| n == action))
        }
    }

    /// Click at (x, y), then put the pointer back where the user left it.
    fn mouse_click(x: f64, y: f64) {
        let p = CGPoint { x, y };
        // SAFETY: each event is created, posted and released once.
        unsafe {
            let here = CGEventCreate(std::ptr::null());
            let back = (!here.is_null()).then(|| {
                let at = CGEventGetLocation(here);
                CFRelease(here as CFTypeRef);
                at
            });
            let steps = [(MOUSE_MOVED, p), (MOUSE_DOWN, p), (MOUSE_UP, p)].into_iter().chain(back.map(|b| (MOUSE_MOVED, b)));
            for (kind, p) in steps {
                let ev = CGEventCreateMouseEvent(std::ptr::null(), kind, p, 0);
                if ev.is_null() {
                    continue;
                }
                CGEventSetFlags(ev, 0);
                CGEventPost(HID_EVENT_TAP, ev);
                CFRelease(ev);
                std::thread::sleep(Duration::from_millis(40));
            }
        }
    }

    pub fn click(id: usize, confirmed: bool) -> Result<String, String> {
        if !confirmed {
            return Err("controlling apps needs the user's confirmation".into());
        }
        if !trusted() {
            return Err(NEED_PERMISSION.into());
        }
        wait_for_idle()?;
        let done = with_element(id, |pid, app, item, el| {
            if !item.enabled {
                return Err(format!("{} is disabled.", describe(item)));
            }
            cue_and_wait(crate::companion::Kind::Click, item.x + item.w / 2.0, item.y + item.h / 2.0, label(item));
            if has_action(el, "AXPress") {
                let press = ns("AXPress");
                // SAFETY: valid element and action name.
                let err = unsafe { AXUIElementPerformAction(el, cf(&press)) };
                match err {
                    0 => return Ok(format!("Pressed {} in {app}.", describe(item))),
                    AX_ERR_INVALID_ELEMENT | AX_ERR_CANNOT_COMPLETE => return Err(ax_error(err)),
                    // Action unsupported after all, or another error: fall back to a real click.
                    _ => {}
                }
            }
            // No press action (rows, cells, web text): a real click at the centre.
            bring_to_front(pid);
            wait_for_idle()?;
            mouse_click(item.x + item.w / 2.0, item.y + item.h / 2.0);
            Ok(format!("Clicked {} in {app} (mouse).", describe(item)))
        })?;
        std::thread::sleep(Duration::from_millis(300));
        Ok(format!("{done} Call ui_tree to see what changed."))
    }

    unsafe fn post_key(pid: i32, code: u16, flags: u64) {
        unsafe {
            for down in [true, false] {
                let ev = CGEventCreateKeyboardEvent(std::ptr::null(), code, down);
                if ev.is_null() {
                    continue;
                }
                CGEventSetFlags(ev, flags);
                CGEventPostToPid(pid, ev);
                CFRelease(ev);
            }
        }
    }

    unsafe fn post_text(pid: i32, text: &str, per_event: usize, gap_ms: u64) {
        unsafe {
            for (i, segment) in type_segments(text).into_iter().enumerate() {
                if i > 0 {
                    post_key(pid, 36, 0); // Return between lines
                    std::thread::sleep(Duration::from_millis(15));
                }
                for chunk in utf16_chunks(segment, per_event.max(1)) {
                    for down in [true, false] {
                        let ev = CGEventCreateKeyboardEvent(std::ptr::null(), 0, down);
                        if ev.is_null() {
                            continue;
                        }
                        CGEventSetFlags(ev, 0);
                        CGEventKeyboardSetUnicodeString(ev, chunk.len(), chunk.as_ptr());
                        CGEventPostToPid(pid, ev);
                        CFRelease(ev);
                    }
                    std::thread::sleep(Duration::from_millis(gap_ms));
                }
            }
        }
    }

    /// The focused element of the app is a password field.
    fn focused_is_secure(pid: i32) -> bool {
        // SAFETY: owned refs released by AxRef.
        let Some(app_el) = AxRef::owned(unsafe { AXUIElementCreateApplication(pid) }) else { return false };
        let Some(f) = unsafe { copy_attr(app_el.0, "AXFocusedUIElement") }.and_then(AxRef::owned) else { return false };
        let read = |n: &str| unsafe { copy_attr(f.0, n) }.and_then(AxRef::owned).and_then(|v| unsafe { as_string(v.0) }).unwrap_or_default();
        is_secure(&Item { role: read("AXRole"), subrole: read("AXSubrole"), ..Item::default() })
    }

    /// What `type_text` did to the element before typing.
    enum Prepared {
        /// The field's value was set directly; nothing left to type.
        Replaced(String),
        /// Typing goes to this app's focused element (`what` names the element, if one was given).
        Focused { pid: i32, app: String, what: Option<String> },
    }

    /// Where the app's keyboard focus is (AX coordinates), for the companion cursor.
    fn focused_frame(pid: i32) -> Option<(f64, f64, f64, f64)> {
        // SAFETY: owned refs released by AxRef.
        let app_el = AxRef::owned(unsafe { AXUIElementCreateApplication(pid) })?;
        let f = unsafe { copy_attr(app_el.0, "AXFocusedUIElement") }.and_then(AxRef::owned)?;
        let p = unsafe { copy_attr(f.0, "AXPosition") }.and_then(AxRef::owned).and_then(|v| unsafe { as_point(v.0) })?;
        let s = unsafe { copy_attr(f.0, "AXSize") }.and_then(AxRef::owned).and_then(|v| unsafe { as_size(v.0) })?;
        (s.width >= 1.0 && s.height >= 1.0).then_some((p.x, p.y, s.width, s.height))
    }

    /// Glide to the start of a field (a little in from its left edge, at its vertical centre, capped for tall areas).
    fn cue_field(kind: crate::companion::Kind, (x, y, w, h): (f64, f64, f64, f64), label: String) -> bool {
        cue_and_wait(kind, x + (w / 2.0).min(16.0), y + (h / 2.0).min(14.0), label)
    }

    pub fn type_text(text: &str, id: Option<usize>, replace: bool, confirmed: bool) -> Result<String, String> {
        check_type_request(text, confirmed)?;
        if !trusted() {
            return Err(NEED_PERMISSION.into());
        }
        wait_for_idle()?;
        let prepared = match id {
            Some(id) => with_element(id, |pid, app, item, el| {
                if is_secure(item) {
                    return Err(SECURE.into());
                }
                cue_field(crate::companion::Kind::Type, (item.x, item.y, item.w, item.h), "Typing".into());
                let focused = ns("AXFocused");
                // SAFETY: valid element; failures are fine (not every element takes focus).
                unsafe { AXUIElementSetAttributeValue(el, cf(&focused), kCFBooleanTrue) };
                if replace && is_text_input(item) {
                    let value = ns("AXValue");
                    let mut settable = 0u8;
                    unsafe { AXUIElementIsAttributeSettable(el, cf(&value), &mut settable) };
                    if settable != 0 {
                        let new = ns(text);
                        match unsafe { AXUIElementSetAttributeValue(el, cf(&value), cf(&new)) } {
                            0 => return Ok(Prepared::Replaced(format!("Replaced the text of {} in {app}.", describe(item)))),
                            AX_ERR_INVALID_ELEMENT => return Err(STALE.into()),
                            _ => {} // fall back to typing
                        }
                    }
                }
                Ok(Prepared::Focused { pid, app: app.to_string(), what: Some(describe(item)) })
            })?,
            None => {
                let (pid, app) = with_snapshot_app()?;
                Prepared::Focused { pid, app, what: None }
            }
        };
        let (pid, app, what) = match prepared {
            Prepared::Replaced(done) => return Ok(format!("{done} Call ui_tree to check.")),
            Prepared::Focused { pid, app, what } => (pid, app, what),
        };
        bring_to_front(pid);
        if focused_is_secure(pid) {
            return Err(SECURE.into());
        }
        // Without an element, the cursor goes to wherever the focus is (it already went to the element otherwise).
        let watched = CUE.get().is_some()
            && (id.is_some() || focused_frame(pid).is_some_and(|f| cue_field(crate::companion::Kind::Type, f, "Typing".into())));
        wait_for_idle()?;
        let (per_event, gap) = typing_pace(text.chars().count(), watched);
        // SAFETY: events created, posted and released inside.
        unsafe { post_text(pid, text, per_event, gap) };
        std::thread::sleep(Duration::from_millis(200));
        let into = what.map(|t| format!(" into {t}")).unwrap_or_default();
        Ok(format!("Typed {} characters{into} in {app}. Call ui_tree to check.", text.chars().count()))
    }

    /// The app of the latest snapshot, else the resolved default app.
    fn with_snapshot_app() -> Result<(i32, String), String> {
        if let Some((pid, app)) = SNAPSHOT.lock().ok().and_then(|g| g.as_ref().map(|s| (s.pid, s.app.clone()))) {
            return Ok((pid, app));
        }
        resolve(None)
    }

    pub fn key_press(keys: &str, confirmed: bool) -> Result<String, String> {
        if !confirmed {
            return Err("controlling apps needs the user's confirmation".into());
        }
        let combo = parse_keys(keys)?;
        if !trusted() {
            return Err(NEED_PERMISSION.into());
        }
        wait_for_idle()?;
        let (pid, app) = with_snapshot_app()?;
        bring_to_front(pid);
        // Shortcuts too: ⌘V would paste into a password field.
        if focused_is_secure(pid) {
            return Err(SECURE.into());
        }
        if let Some(f) = focused_frame(pid) {
            cue_field(crate::companion::Kind::Key, f, keys.trim().to_string());
        }
        wait_for_idle()?;
        // SAFETY: events created, posted and released inside.
        unsafe { post_key(pid, combo.code, combo.flags) };
        std::thread::sleep(Duration::from_millis(300));
        Ok(format!("Pressed {} in {app}. Call ui_tree to see what changed.", keys.trim()))
    }
}

/* ---------------- public API (other platforms: unsupported) ---------------- */

#[cfg(target_os = "macos")]
pub use mac::{click, front_app, key_press, remember_frontmost, tree, type_text};

#[cfg(not(target_os = "macos"))]
pub fn remember_frontmost() {}
#[cfg(not(target_os = "macos"))]
pub fn front_app() -> Option<String> {
    None
}
#[cfg(not(target_os = "macos"))]
pub fn tree(_app: Option<&str>) -> Result<String, String> {
    Err("controlling apps only works on macOS".into())
}
#[cfg(not(target_os = "macos"))]
pub fn click(_id: usize, _confirmed: bool) -> Result<String, String> {
    Err("controlling apps only works on macOS".into())
}
#[cfg(not(target_os = "macos"))]
pub fn type_text(_t: &str, _id: Option<usize>, _replace: bool, _confirmed: bool) -> Result<String, String> {
    Err("controlling apps only works on macOS".into())
}
#[cfg(not(target_os = "macos"))]
pub fn key_press(_keys: &str, _confirmed: bool) -> Result<String, String> {
    Err("controlling apps only works on macOS".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(role: &str, title: &str) -> Item {
        Item { role: role.into(), title: title.into(), x: 10.0, y: 20.0, w: 80.0, h: 24.0, enabled: true, ..Item::default() }
    }

    #[test]
    fn keeps_actionable_and_labelled_text_only() {
        assert!(keep(&item("AXButton", "")));
        assert!(keep(&item("AXTextField", "")));
        assert!(!keep(&item("AXGroup", "Sidebar")));
        assert!(!keep(&item("AXStaticText", "  ")));
        let mut text = item("AXStaticText", "");
        text.value = "Inbox".into();
        assert!(keep(&text));
        let mut tiny = item("AXButton", "Send");
        tiny.w = 0.0;
        assert!(!keep(&tiny), "zero-size elements are invisible");
    }

    #[test]
    fn closed_menus_are_not_walked() {
        let mut m = item("AXMenuBarItem", "File");
        assert!(!descend(&m), "closed menu");
        m.selected = true;
        assert!(descend(&m), "open menu: its items are on screen");
        assert!(descend(&item("AXGroup", "")));
    }

    #[test]
    fn line_shows_role_label_value_frame_and_flags() {
        let mut b = item("AXButton", "Send");
        assert_eq!(line(3, &b), "[3] Button \"Send\" (10,20 80×24)");
        b.enabled = false;
        b.focused = true;
        assert!(line(3, &b).ends_with("disabled focused"));
        let mut f = item("AXTextField", "");
        f.description = "To:".into();
        f.value = "sam@example.com".into();
        assert_eq!(line(1, &f), "[1] TextField \"To:\" value=\"sam@example.com\" (10,20 80×24)");
    }

    #[test]
    fn password_fields_never_show_a_value() {
        let mut p = item("AXTextField", "Password");
        p.subrole = "AXSecureTextField".into();
        p.value = "hunter2".into();
        let l = line(1, &p);
        assert!(!l.contains("hunter2"));
        assert!(l.contains("password field"));
        assert!(is_secure(&p));
    }

    #[test]
    fn labels_are_tidied_and_cut() {
        let b = item("AXButton", &format!("  Very\n\n long {}  ", "x".repeat(200)));
        let l = label(&b);
        assert!(l.starts_with("Very long x"));
        assert_eq!(l.chars().count(), LABEL_CHARS + 1);
        assert!(l.ends_with('…'));
    }

    #[test]
    fn tree_text_has_header_lines_and_overflow_note() {
        let items = vec![(1, item("AXButton", "New")), (2, item("AXButton", "Save"))];
        let t = format_tree("TextEdit", "Untitled", &items, 7);
        assert!(t.starts_with("App: TextEdit · window \"Untitled\"\n2 elements"));
        assert!(t.contains("[2] Button \"Save\""));
        assert!(t.contains("7 more elements"));
        assert!(format_tree("X", "", &[], 0).contains("nothing readable"));
    }

    #[test]
    fn parses_key_combinations() {
        assert_eq!(parse_keys("cmd+t").unwrap(), KeyCombo { code: 17, flags: FLAG_COMMAND });
        assert_eq!(parse_keys(" Cmd + Shift + T ").unwrap(), KeyCombo { code: 17, flags: FLAG_COMMAND | FLAG_SHIFT });
        assert_eq!(parse_keys("Return").unwrap(), KeyCombo { code: 36, flags: 0 });
        assert_eq!(parse_keys("⌘K").unwrap(), KeyCombo { code: 40, flags: FLAG_COMMAND });
        assert_eq!(parse_keys("ctrl+alt+down").unwrap(), KeyCombo { code: 125, flags: FLAG_CONTROL | FLAG_OPTION });
        assert_eq!(parse_keys("page_down").unwrap().code, 121);
        assert!(parse_keys("cmd+shift").is_err(), "modifiers alone");
        assert!(parse_keys("cmd+a+b").is_err(), "two keys");
        assert!(parse_keys("hyper+x").is_err(), "unknown key");
        assert!(parse_keys("").is_err());
    }

    #[test]
    fn text_is_split_into_lines_and_event_sized_chunks() {
        assert_eq!(type_segments("a\r\nb\nc"), vec!["a", "b", "c"]);
        let chunks = utf16_chunks(&"é".repeat(40), 16);
        assert_eq!(chunks.len(), 3);
        assert!(chunks.iter().all(|c| c.len() <= 16));
        // A character outside the BMP (2 UTF-16 units) never splits across chunks.
        let emoji = utf16_chunks(&"😀".repeat(9), 16);
        assert!(emoji.iter().all(|c| c.len() % 2 == 0));
        assert_eq!(emoji.iter().map(Vec::len).sum::<usize>(), 18);
        // One character per event (paced typing), surrogate pairs included, never an empty event.
        let one = utf16_chunks("a😀b", 1);
        assert_eq!(one.iter().map(Vec::len).collect::<Vec<_>>(), vec![1, 2, 1]);
    }

    #[test]
    fn typing_is_paced_when_watched_and_fast_otherwise() {
        assert_eq!(typing_pace(500, false), (16, 10));
        let (n, gap) = typing_pace(11, true); // "hello world"
        assert_eq!(n, 1);
        assert!((35..=35).contains(&gap), "short text: one character at a time, capped gap");
        let (n, gap) = typing_pace(1_000, true);
        assert!(n > 1 && gap >= 8);
        let events = 1_000usize.div_ceil(n) as u64;
        assert!(events * gap <= 2_000, "long text still finishes in about 1.5 s");
    }

    #[test]
    fn typing_needs_confirmation_and_limits() {
        assert!(check_type_request("hi", false).is_err());
        assert!(check_type_request("", true).is_err());
        assert!(check_type_request(&"x".repeat(MAX_TYPE_CHARS + 1), true).is_err());
        assert!(check_type_request("hi", true).is_ok());
    }
}

#[cfg(all(test, target_os = "macos"))]
mod live {
    /// Read-only check against a real app (no clicks, no keys). Run by hand:
    /// `cargo test --lib ui::live -- --ignored --nocapture` (the terminal needs the Accessibility permission).
    #[test]
    #[ignore]
    fn reads_finder() {
        match super::tree(Some("Finder")) {
            Ok(t) => println!("{t}"),
            Err(e) => println!("ERR: {e}"),
        }
    }
}
