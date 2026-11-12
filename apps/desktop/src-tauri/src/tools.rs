//! Tool implementations. Pure functions over an `Allowlist` so they are testable without Tauri.
//! File reading/writing tools live in `fs_tools.rs`, the shell tool in `shell.rs`.

use crate::guard::{Allowlist, GuardError, home_dir};
use serde::Serialize;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

pub const FIND_MAX_DEPTH: usize = 4;
pub const FIND_MAX_RESULTS: usize = 20;
pub const FIND_MAX_VISITED: usize = 20_000;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct FoundFile {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

/// Case-insensitive name search inside the allowlisted roots. Never follows symlinks, skips hidden entries,
/// bounded by depth, results and number of entries visited.
pub fn find_file(list: &Allowlist, query: &str) -> Result<Vec<FoundFile>, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Err("empty search".into());
    }
    if list.roots().is_empty() {
        return Err(GuardError::NoAllowedFolders.to_string());
    }
    let mut out = Vec::new();
    let mut visited = 0usize;
    'roots: for root in list.roots() {
        let walker = WalkDir::new(root)
            .follow_links(false)
            .max_depth(FIND_MAX_DEPTH)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'));
        for entry in walker.flatten() {
            visited += 1;
            if visited > FIND_MAX_VISITED {
                break 'roots;
            }
            if entry.depth() == 0 || entry.path_is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.to_lowercase().contains(&q) {
                out.push(FoundFile {
                    path: entry.path().to_string_lossy().to_string(),
                    name,
                    is_dir: entry.file_type().is_dir(),
                });
                if out.len() >= FIND_MAX_RESULTS {
                    break 'roots;
                }
            }
        }
    }
    Ok(out)
}

/// What `open` is allowed to open.
#[derive(Debug, PartialEq, Eq)]
pub enum OpenTarget {
    Url(String),
    Path(PathBuf),
}

const APP_DIRS: [&str; 2] = ["/Applications", "/System/Applications"];

/// Validate an `open` target: http/https/mailto URLs, an application bundle in /Applications, or a path in
/// the allowlist. Rejects option-looking input, `file:` and any other scheme.
pub fn resolve_open_target(list: &Allowlist, target: &str) -> Result<OpenTarget, String> {
    let t = target.trim();
    if t.is_empty() || t.starts_with('-') {
        return Err("invalid target".into());
    }
    let lower = t.to_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
        if t.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("invalid URL".into());
        }
        return Ok(OpenTarget::Url(t.to_string()));
    }
    if t.contains("://") || lower.starts_with("file:") {
        return Err("only http, https and mailto links can be opened".into());
    }
    let path = crate::guard::expand_home(t, &home_dir());
    // Bare app name, e.g. "Notes" or "Safari.app".
    if !path.is_absolute() && !t.contains('/') {
        let bundle = if t.to_lowercase().ends_with(".app") {
            t.to_string()
        } else {
            format!("{t}.app")
        };
        for dir in APP_DIRS {
            let candidate = Path::new(dir).join(&bundle);
            if candidate.is_dir() {
                return Ok(OpenTarget::Path(candidate));
            }
        }
        return Err(format!("no app named {t}"));
    }
    if let Ok(c) = path.canonicalize()
        && c.extension().is_some_and(|e| e == "app")
        && APP_DIRS.iter().any(|d| c.starts_with(d))
    {
        return Ok(OpenTarget::Path(c));
    }
    let c = list.check_existing(&path).map_err(|e| e.to_string())?;
    if is_executable_like(&c) {
        return Err("Glint won't open apps, installers or scripts from your folders".into());
    }
    Ok(OpenTarget::Path(c))
}

const BLOCKED_EXTS: [&str; 16] = [
    "app", "pkg", "mpkg", "workflow", "action", "command", "tool", "terminal", "sh", "zsh", "bash",
    "scpt", "scptd", "applescript", "prefpane", "dmg",
];

/// Anything LaunchServices would run or install (bundles, installers, scripts, executables).
fn is_executable_like(p: &Path) -> bool {
    let ext = p
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if BLOCKED_EXTS.contains(&ext.as_str()) {
        return true;
    }
    match std::fs::metadata(p) {
        Ok(m) if m.is_file() => {
            use std::os::unix::fs::PermissionsExt;
            m.permissions().mode() & 0o111 != 0
        }
        _ => false,
    }
}

/// Rename or move inside the allowlist. Never overwrites. `confirmed` must be true: the UI only passes it
/// after the user pressed Confirm (the orchestrator enforces the same rule).
pub fn rename_move(list: &Allowlist, from: &str, to: &str, confirmed: bool) -> Result<String, String> {
    if !confirmed {
        return Err("file changes need your confirmation".into());
    }
    let home = home_dir();
    let src = list
        .check_movable(&crate::guard::expand_home(from, &home))
        .map_err(|e| e.to_string())?;
    let mut dst_raw = crate::guard::expand_home(to, &home);
    if !dst_raw.is_absolute() {
        // A bare new name means "rename in place".
        if !crate::guard::is_plain_file_name(to) {
            return Err(GuardError::BadFileName.to_string());
        }
        dst_raw = src.parent().map(|p| p.join(to)).ok_or("bad source")?;
    }
    let dst = list.check_new_target(&dst_raw).map_err(|e| e.to_string())?;
    rename_no_replace(&src, &dst).map_err(|e| e.to_string())?;
    Ok(dst.to_string_lossy().to_string())
}

#[cfg(target_os = "macos")]
fn rename_no_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let s = CString::new(src.as_os_str().as_bytes())?;
    let d = CString::new(dst.as_os_str().as_bytes())?;
    // SAFETY: valid NUL-terminated C strings; RENAME_EXCL makes the kernel refuse to replace `dst`.
    let rc = unsafe { libc::renamex_np(s.as_ptr(), d.as_ptr(), libc::RENAME_EXCL) };
    if rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(target_os = "macos"))]
fn rename_no_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(dst).is_ok() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "target exists",
        ));
    }
    std::fs::rename(src, dst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf, Allowlist) {
        let tmp = tempfile::tempdir().unwrap();
        let docs = tmp.path().join("Documents");
        fs::create_dir_all(docs.join("deep/a/b/c/d")).unwrap();
        fs::write(docs.join("Invoice-2026.pdf"), "x").unwrap();
        fs::write(docs.join("notes.txt"), "hello notes").unwrap();
        fs::write(docs.join(".hidden-invoice"), "x").unwrap();
        fs::write(docs.join("deep/a/b/c/d/invoice-too-deep.pdf"), "x").unwrap();
        let list = Allowlist::new(vec![docs.clone()]);
        (tmp, docs, list)
    }

    #[test]
    fn find_is_case_insensitive_bounded_and_skips_hidden() {
        let (_t, _d, list) = setup();
        let r = find_file(&list, "invoice").unwrap();
        let names: Vec<_> = r.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["Invoice-2026.pdf"]);
    }

    #[test]
    fn find_caps_results() {
        let (_t, docs, list) = setup();
        for i in 0..30 {
            fs::write(docs.join(format!("bulk-{i}.txt")), "x").unwrap();
        }
        assert_eq!(find_file(&list, "bulk").unwrap().len(), FIND_MAX_RESULTS);
    }

    #[test]
    fn open_rules() {
        let (_t, docs, list) = setup();
        assert!(matches!(
            resolve_open_target(&list, "https://example.com"),
            Ok(OpenTarget::Url(_))
        ));
        assert!(resolve_open_target(&list, "file:///etc/passwd").is_err());
        assert!(resolve_open_target(&list, "javascript:alert(1)").is_err());
        assert!(resolve_open_target(&list, "-a Terminal").is_err());
        assert!(resolve_open_target(&list, "/etc/hosts").is_err());
        assert!(matches!(
            resolve_open_target(&list, docs.join("notes.txt").to_str().unwrap()),
            Ok(OpenTarget::Path(_))
        ));
    }

    #[test]
    fn open_refuses_apps_scripts_and_executables_in_allowlist() {
        use std::os::unix::fs::PermissionsExt;
        let (_t, docs, list) = setup();
        fs::write(docs.join("run.command"), "echo hi").unwrap();
        fs::write(docs.join("tool"), "#!/bin/sh").unwrap();
        fs::set_permissions(docs.join("tool"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::create_dir_all(docs.join("Evil.app/Contents")).unwrap();
        fs::write(docs.join("setup.pkg"), "x").unwrap();
        for bad in ["run.command", "tool", "Evil.app", "setup.pkg"] {
            assert!(
                resolve_open_target(&list, docs.join(bad).to_str().unwrap()).is_err(),
                "{bad} must be refused"
            );
        }
        assert!(resolve_open_target(&list, docs.join("notes.txt").to_str().unwrap()).is_ok());
        assert!(resolve_open_target(&list, docs.to_str().unwrap()).is_ok(), "folders open in Finder");
    }

    #[test]
    fn rename_requires_confirmation_and_never_overwrites() {
        let (_t, docs, list) = setup();
        let from = docs.join("notes.txt");
        assert!(rename_move(&list, from.to_str().unwrap(), "renamed.txt", false).is_err());
        assert!(
            rename_move(&list, from.to_str().unwrap(), "Invoice-2026.pdf", true).is_err(),
            "must not overwrite"
        );
        let out = rename_move(&list, from.to_str().unwrap(), "renamed.txt", true).unwrap();
        assert!(out.ends_with("renamed.txt"));
        assert_eq!(fs::read_to_string(docs.join("renamed.txt")).unwrap(), "hello notes");
        assert!(!from.exists());
    }

    #[test]
    fn rename_cannot_leave_allowlist() {
        let (t, docs, list) = setup();
        let outside = t.path().join("Outside");
        fs::create_dir_all(&outside).unwrap();
        let r = rename_move(
            &list,
            docs.join("notes.txt").to_str().unwrap(),
            outside.join("n.txt").to_str().unwrap(),
            true,
        );
        assert!(r.is_err());
        assert!(rename_move(&list, docs.join("notes.txt").to_str().unwrap(), "../x.txt", true).is_err());
    }
}
