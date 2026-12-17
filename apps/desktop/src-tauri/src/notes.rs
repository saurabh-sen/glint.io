//! Sticky notes: small coloured windows on the desktop, one per note (`note-<id>`), kept on this Mac only.
//!
//! Rust owns the notes. Each note window reads and patches only its own note through commands, so two windows
//! can never overwrite each other's edits. Changes (text, colour, position, size) mark the book dirty; a
//! background thread writes `notes.json` at most about once a second.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

pub const COLORS: [&str; 6] = ["yellow", "pink", "blue", "green", "purple", "gray"];
pub const DEFAULT_W: f64 = 260.0;
pub const DEFAULT_H: f64 = 240.0;
pub const MIN_W: f64 = 180.0;
pub const MIN_H: f64 = 140.0;
/// Longest note we keep (characters).
pub const MAX_TEXT: usize = 100_000;
pub const LABEL_PREFIX: &str = "note-";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub text: String,
    pub color: String,
    /// Floats above other windows (still below Glint's radial and pill).
    pub pinned: bool,
    /// Window frame in screen points (top-left origin, like Tauri's logical coordinates).
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub created_at: u64,
    pub updated_at: u64,
}

/// What a note window may change. Absent fields stay as they are.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePatch {
    pub text: Option<String>,
    pub color: Option<String>,
    pub pinned: Option<bool>,
}

pub fn label(id: &str) -> String {
    format!("{LABEL_PREFIX}{id}")
}

/// The note id in a window label, if it is a note window.
pub fn id_from_label(label: &str) -> Option<&str> {
    label.strip_prefix(LABEL_PREFIX).filter(|id| valid_id(id))
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// A new id: time + a counter, base 36 (alphanumeric, so it is also a valid window label).
pub fn new_id() -> String {
    use std::sync::atomic::AtomicU64;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = (now_ms() << 8) | (SEQ.fetch_add(1, Ordering::Relaxed) & 0xff);
    let mut s = String::new();
    let mut v = n;
    loop {
        let d = (v % 36) as u32;
        s.insert(0, char::from_digit(d, 36).unwrap_or('0'));
        v /= 36;
        if v == 0 {
            break;
        }
    }
    s
}

fn cap(text: String) -> String {
    match text.char_indices().nth(MAX_TEXT) {
        Some((i, _)) => text[..i].to_string(),
        None => text,
    }
}

/// All notes, newest last. Pure: no windows, no disk.
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
pub struct NoteBook {
    pub notes: Vec<Note>,
}

impl NoteBook {
    pub fn get(&self, id: &str) -> Option<&Note> {
        self.notes.iter().find(|n| n.id == id)
    }

    /// A fresh note at (x, y). Its colour follows the last note's, so a run of notes matches.
    pub fn create(&mut self, id: String, x: f64, y: f64, now: u64) -> Note {
        let color = self.notes.last().map(|n| n.color.clone()).unwrap_or_else(|| COLORS[0].to_string());
        let note = Note { id, text: String::new(), color, pinned: false, x, y, w: DEFAULT_W, h: DEFAULT_H, created_at: now, updated_at: now };
        self.notes.push(note.clone());
        note
    }

    pub fn patch(&mut self, id: &str, patch: NotePatch, now: u64) -> Result<Note, String> {
        if let Some(c) = &patch.color
            && !COLORS.contains(&c.as_str())
        {
            return Err(format!("unknown colour {c}"));
        }
        let n = self.notes.iter_mut().find(|n| n.id == id).ok_or("note not found")?;
        if let Some(t) = patch.text {
            n.text = cap(t);
        }
        if let Some(c) = patch.color {
            n.color = c;
        }
        if let Some(p) = patch.pinned {
            n.pinned = p;
        }
        n.updated_at = now;
        Ok(n.clone())
    }

    /// Where the user moved or resized the window. Returns false if nothing changed.
    pub fn set_frame(&mut self, id: &str, x: Option<(f64, f64)>, size: Option<(f64, f64)>) -> bool {
        let Some(n) = self.notes.iter_mut().find(|n| n.id == id) else { return false };
        let before = (n.x, n.y, n.w, n.h);
        if let Some((x, y)) = x {
            (n.x, n.y) = (x.round(), y.round());
        }
        if let Some((w, h)) = size {
            (n.w, n.h) = (w.max(MIN_W).round(), h.max(MIN_H).round());
        }
        before != (n.x, n.y, n.w, n.h)
    }

    pub fn remove(&mut self, id: &str) -> bool {
        let before = self.notes.len();
        self.notes.retain(|n| n.id != id);
        self.notes.len() != before
    }

    /// Drop anything malformed from a file on disk.
    pub fn sanitized(mut self) -> Self {
        self.notes.retain(|n| valid_id(&n.id));
        for n in &mut self.notes {
            if !COLORS.contains(&n.color.as_str()) {
                n.color = COLORS[0].to_string();
            }
            n.w = if n.w.is_finite() { n.w.max(MIN_W) } else { DEFAULT_W };
            n.h = if n.h.is_finite() { n.h.max(MIN_H) } else { DEFAULT_H };
            if !n.x.is_finite() || !n.y.is_finite() {
                (n.x, n.y) = (120.0, 120.0);
            }
        }
        self
    }
}

/// The notes plus where they live on disk.
pub struct Store {
    path: PathBuf,
    pub book: Mutex<NoteBook>,
    dirty: AtomicBool,
}

impl Store {
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("notes.json");
        let book = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<NoteBook>(&b).ok())
            .unwrap_or_default()
            .sanitized();
        Self { path, book: Mutex::new(book), dirty: AtomicBool::new(false) }
    }

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    /// Write `notes.json` if anything changed since the last save.
    pub fn save_if_dirty(&self) -> Result<(), String> {
        if !self.dirty.swap(false, Ordering::Relaxed) {
            return Ok(());
        }
        let bytes = {
            let book = self.book.lock().map_err(|e| e.to_string())?;
            serde_json::to_vec_pretty(&*book).map_err(|e| e.to_string())?
        };
        let res = crate::storage::write_file_atomic(&self.path, &bytes);
        if res.is_err() {
            self.mark_dirty(); // try again next round
        }
        res
    }
}

/* ---------------- windows ---------------- */

use tauri::{AppHandle, LogicalPosition, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Show a note's window, creating it if needed.
pub fn open_window<R: Runtime>(app: &AppHandle<R>, note: &Note, focus: bool) -> Result<WebviewWindow<R>, String> {
    let label = label(&note.id);
    let w = match app.get_webview_window(&label) {
        Some(w) => w,
        None => WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
            .title("Glint note")
            .inner_size(note.w, note.h)
            .min_inner_size(MIN_W, MIN_H)
            .position(note.x, note.y)
            .decorations(false)
            .transparent(true)
            .resizable(true)
            .skip_taskbar(true)
            .shadow(true)
            .visible_on_all_workspaces(true)
            .always_on_top(note.pinned)
            .focused(focus)
            .build()
            .map_err(|e| e.to_string())?,
    };
    w.show().map_err(|e| e.to_string())?;
    if focus {
        w.set_focus().ok();
    }
    Ok(w)
}

/// Top-left for a new note: just above-left of the cursor, kept on the cursor's screen. Points.
pub fn spot_near_cursor<R: Runtime>(app: &AppHandle<R>) -> (f64, f64) {
    let Ok(cursor) = app.cursor_position() else { return (120.0, 120.0) };
    let Some(mon) = app.monitor_from_point(cursor.x, cursor.y).ok().flatten().or_else(|| app.primary_monitor().ok().flatten()) else {
        return (120.0, 120.0);
    };
    let scale = mon.scale_factor();
    let c: LogicalPosition<f64> = cursor.to_logical(scale);
    let mp: LogicalPosition<f64> = mon.position().to_logical(scale);
    let ms = mon.size().to_logical::<f64>(scale);
    place_near(c.x, c.y, (mp.x, mp.y, ms.width, ms.height))
}

/// Pure placement: offset from the cursor, clamped inside the screen rect (x, y, w, h) with a margin.
pub fn place_near(cx: f64, cy: f64, screen: (f64, f64, f64, f64)) -> (f64, f64) {
    let (sx, sy, sw, sh) = screen;
    let m = 12.0;
    let x = (cx - 24.0).clamp(sx + m, (sx + sw - DEFAULT_W - m).max(sx + m));
    let y = (cy - 24.0).clamp(sy + 40.0, (sy + sh - DEFAULT_H - m).max(sy + 40.0));
    (x.round(), y.round())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_valid_labels_and_unique() {
        let a = new_id();
        let b = new_id();
        assert!(valid_id(&a) && valid_id(&b));
        assert_ne!(a, b);
        assert_eq!(id_from_label(&label(&a)), Some(a.as_str()));
        assert_eq!(id_from_label("pill"), None);
        assert_eq!(id_from_label("note-../x"), None);
    }

    #[test]
    fn create_patch_remove() {
        let mut b = NoteBook::default();
        let n = b.create("a1".into(), 10.0, 20.0, 1);
        assert_eq!(n.color, "yellow");
        b.patch("a1", NotePatch { color: Some("blue".into()), ..Default::default() }, 2).unwrap();
        // The next note takes the last one's colour.
        assert_eq!(b.create("a2".into(), 0.0, 0.0, 3).color, "blue");
        let p = b.patch("a1", NotePatch { text: Some("milk".into()), pinned: Some(true), ..Default::default() }, 4).unwrap();
        assert_eq!((p.text.as_str(), p.pinned, p.color.as_str(), p.updated_at), ("milk", true, "blue", 4));
        assert!(b.patch("a1", NotePatch { color: Some("red".into()), ..Default::default() }, 5).is_err());
        assert!(b.patch("zz", NotePatch::default(), 5).is_err());
        assert!(b.remove("a1"));
        assert!(!b.remove("a1"));
        assert_eq!(b.notes.len(), 1);
    }

    #[test]
    fn text_is_capped() {
        let mut b = NoteBook::default();
        b.create("a".into(), 0.0, 0.0, 0);
        let n = b.patch("a", NotePatch { text: Some("x".repeat(MAX_TEXT + 5)), ..Default::default() }, 1).unwrap();
        assert_eq!(n.text.chars().count(), MAX_TEXT);
    }

    #[test]
    fn frames_keep_a_minimum_size() {
        let mut b = NoteBook::default();
        b.create("a".into(), 0.0, 0.0, 0);
        assert!(b.set_frame("a", Some((5.4, 6.6)), Some((10.0, 10.0))));
        let n = b.get("a").unwrap();
        assert_eq!((n.x, n.y, n.w, n.h), (5.0, 7.0, MIN_W, MIN_H));
        assert!(!b.set_frame("a", Some((5.0, 7.0)), None));
        assert!(!b.set_frame("nope", Some((1.0, 1.0)), None));
    }

    #[test]
    fn sanitize_fixes_bad_files() {
        let mut b = NoteBook::default();
        let mut n = b.create("ok".into(), f64::NAN, 0.0, 0);
        n.id = "bad id".into();
        b.notes.push(n);
        b.notes[0].color = "red".into();
        b.notes[0].w = 1.0;
        let s = b.sanitized();
        assert_eq!(s.notes.len(), 1);
        assert_eq!((s.notes[0].color.as_str(), s.notes[0].w, s.notes[0].x), ("yellow", MIN_W, 120.0));
    }

    #[test]
    fn placement_stays_on_screen() {
        let screen = (0.0, 0.0, 1440.0, 900.0);
        assert_eq!(place_near(500.0, 400.0, screen), (476.0, 376.0));
        // Bottom-right corner: pulled back inside.
        assert_eq!(place_near(1440.0, 900.0, screen), (1440.0 - DEFAULT_W - 12.0, 900.0 - DEFAULT_H - 12.0));
        // Top-left: below the menu bar.
        assert_eq!(place_near(0.0, 0.0, screen), (12.0, 40.0));
    }

    #[test]
    fn store_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::load(dir.path());
        s.book.lock().unwrap().create("a".into(), 1.0, 2.0, 3);
        s.save_if_dirty().unwrap();
        assert!(!dir.path().join("notes.json").exists(), "not dirty yet");
        s.mark_dirty();
        s.save_if_dirty().unwrap();
        let again = Store::load(dir.path());
        assert_eq!(again.book.lock().unwrap().notes.len(), 1);
    }
}
