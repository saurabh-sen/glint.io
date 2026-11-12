//! Agent file tools, modelled on the coding-agent tool set: list, glob, grep, read (line ranges),
//! write and edit (exact string replace). Every path goes through the `Allowlist` guard. Writes and edits
//! need `confirmed`; the orchestrator only passes it after the user pressed Confirm.

use crate::guard::{Allowlist, GuardError, expand_home, home_dir, is_plain_file_name};
use globset::{Glob, GlobMatcher};
use regex::RegexBuilder;
use serde::Serialize;
use std::fmt::Write as _;
use std::fs;
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

pub const READ_DEFAULT_LINES: usize = 2000;
pub const READ_MAX_LINE_CHARS: usize = 2000;
pub const READ_MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
pub const READ_MAX_OUTPUT_CHARS: usize = 60_000;
pub const WRITE_MAX_BYTES: usize = 2 * 1024 * 1024;
pub const LIST_MAX_ENTRIES: usize = 500;
pub const WALK_MAX_VISITED: usize = 50_000;
pub const GLOB_MAX_RESULTS: usize = 200;
pub const GREP_MAX_MATCHES: usize = 200;
pub const GREP_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// Folders skipped by glob and grep (huge, generated, never what the user means).
const SKIP_DIRS: [&str; 8] = [".git", "node_modules", "target", ".next", "dist", "build", ".venv", "__pycache__"];

fn resolve(path: &str) -> PathBuf {
    expand_home(path.trim(), &home_dir())
}

/// Directory to search in: the given one, or every allowlist root.
fn search_roots(list: &Allowlist, path: Option<&str>) -> Result<Vec<PathBuf>, String> {
    match path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => Ok(vec![list.check_existing(&resolve(p)).map_err(|e| e.to_string())?]),
        None if list.roots().is_empty() => Err(GuardError::NoAllowedFolders.to_string()),
        None => Ok(list.roots().to_vec()),
    }
}

fn walk(root: &Path) -> impl Iterator<Item = walkdir::DirEntry> {
    WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !(e.file_type().is_dir() && SKIP_DIRS.contains(&e.file_name().to_string_lossy().as_ref())))
        .flatten()
        .take(WALK_MAX_VISITED)
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
    pub bytes: u64,
}

/// Entries of one folder (folders first, then files, by name). Hidden entries are included.
pub fn list_dir(list: &Allowlist, path: &str) -> Result<String, String> {
    let dir = list.check_existing(&resolve(path)).map_err(|e| e.to_string())?;
    if !dir.is_dir() {
        return Err("not a folder".into());
    }
    let mut entries: Vec<DirEntry> = fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| {
            let meta = e.metadata().ok();
            DirEntry {
                name: e.file_name().to_string_lossy().to_string(),
                is_dir: meta.as_ref().is_some_and(|m| m.is_dir()),
                bytes: meta.map(|m| m.len()).unwrap_or(0),
            }
        })
        .collect();
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    let total = entries.len();
    let mut out = format!("{}\n", dir.display());
    for e in entries.iter().take(LIST_MAX_ENTRIES) {
        if e.is_dir {
            let _ = writeln!(out, "  {}/", e.name);
        } else {
            let _ = writeln!(out, "  {}  ({} bytes)", e.name, e.bytes);
        }
    }
    if total > LIST_MAX_ENTRIES {
        let _ = writeln!(out, "  … {} more entries", total - LIST_MAX_ENTRIES);
    }
    if total == 0 {
        out.push_str("  (empty)\n");
    }
    Ok(out)
}

fn matcher(pattern: &str) -> Result<GlobMatcher, String> {
    Glob::new(pattern.trim()).map(|g| g.compile_matcher()).map_err(|e| format!("bad glob: {e}"))
}

/// Files whose path (relative to the search root) matches a glob such as `**/*.rs` or `src/*.ts`.
/// A pattern without `/` matches the file name at any depth.
pub fn glob(list: &Allowlist, pattern: &str, path: Option<&str>) -> Result<String, String> {
    if pattern.trim().is_empty() {
        return Err("empty pattern".into());
    }
    let m = matcher(pattern)?;
    let by_name = !pattern.contains('/');
    let mut hits = Vec::new();
    let mut more = false;
    'roots: for root in search_roots(list, path)? {
        for e in walk(&root) {
            if e.depth() == 0 || !e.file_type().is_file() {
                continue;
            }
            let rel = e.path().strip_prefix(&root).unwrap_or(e.path());
            let hit = if by_name { m.is_match(e.file_name()) } else { m.is_match(rel) };
            if hit {
                if hits.len() >= GLOB_MAX_RESULTS {
                    more = true;
                    break 'roots;
                }
                hits.push(e.path().to_string_lossy().to_string());
            }
        }
    }
    if hits.is_empty() {
        return Ok("No files matched.".into());
    }
    let mut out = hits.join("\n");
    if more {
        let _ = write!(out, "\n… stopped at {GLOB_MAX_RESULTS} results; narrow the pattern");
    }
    Ok(out)
}

/// Regex search over file contents. Output is `path:line: text`, one match per line.
pub fn grep(
    list: &Allowlist,
    pattern: &str,
    path: Option<&str>,
    include: Option<&str>,
    ignore_case: bool,
) -> Result<String, String> {
    if pattern.is_empty() {
        return Err("empty pattern".into());
    }
    let re = RegexBuilder::new(pattern)
        .case_insensitive(ignore_case)
        .size_limit(1 << 20)
        .build()
        .map_err(|e| format!("bad regex: {e}"))?;
    let inc = include.map(str::trim).filter(|s| !s.is_empty()).map(matcher).transpose()?;
    let mut out = String::new();
    let mut n = 0usize;
    'roots: for root in search_roots(list, path)? {
        let single_file = root.is_file();
        for e in walk(&root) {
            if !e.file_type().is_file() || (e.depth() == 0 && !single_file) {
                continue;
            }
            if inc.as_ref().is_some_and(|m| !m.is_match(e.file_name())) {
                continue;
            }
            if e.metadata().map(|m| m.len() > GREP_MAX_FILE_BYTES).unwrap_or(true) {
                continue;
            }
            let Ok(text) = fs::read_to_string(e.path()) else { continue }; // binary or not UTF-8
            for (i, line) in text.lines().enumerate() {
                if re.is_match(line) {
                    let _ = writeln!(out, "{}:{}: {}", e.path().display(), i + 1, clip(line.trim_end(), 300));
                    n += 1;
                    if n >= GREP_MAX_MATCHES {
                        let _ = writeln!(out, "… stopped at {GREP_MAX_MATCHES} matches; narrow the search");
                        break 'roots;
                    }
                }
            }
        }
    }
    Ok(if n == 0 { "No matches.".into() } else { out })
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(max).collect::<String>())
    }
}

/// Read a UTF-8 text file with line numbers (`cat -n` style). `offset` is 1-based.
pub fn read_file(list: &Allowlist, path: &str, offset: Option<usize>, limit: Option<usize>) -> Result<String, String> {
    let p = list.check_existing(&resolve(path)).map_err(|e| e.to_string())?;
    let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err("that is a folder; use list_dir".into());
    }
    if meta.len() > READ_MAX_FILE_BYTES {
        return Err(format!("file is larger than {} MB", READ_MAX_FILE_BYTES / 1024 / 1024));
    }
    let bytes = fs::read(&p).map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes).map_err(|_| "not a text file".to_string())?;
    if text.is_empty() {
        return Ok("(empty file)".into());
    }
    let start = offset.unwrap_or(1).max(1);
    let limit = limit.unwrap_or(READ_DEFAULT_LINES).clamp(1, READ_DEFAULT_LINES);
    let total = text.lines().count();
    let mut out = String::new();
    let mut shown = 0;
    for (i, line) in text.lines().enumerate().skip(start - 1).take(limit) {
        let _ = writeln!(out, "{:>6}\t{}", i + 1, clip(line, READ_MAX_LINE_CHARS));
        shown += 1;
        if out.len() > READ_MAX_OUTPUT_CHARS {
            break;
        }
    }
    if shown == 0 {
        return Err(format!("offset {start} is past the end ({total} lines)"));
    }
    let last = start + shown - 1;
    if last < total {
        let _ = write!(out, "… showing lines {start}-{last} of {total}; pass offset {} to read on", last + 1);
    }
    Ok(out)
}

/// Where a write may land: an existing file in the allowlist, or a new file whose nearest existing ancestor
/// is in the allowlist (missing folders are created). Never `..`, never through a symlink at the target.
fn check_write_target(list: &Allowlist, path: &str) -> Result<(PathBuf, bool), String> {
    let raw = resolve(path);
    if !raw.is_absolute() {
        return Err(GuardError::NotAbsolute.to_string());
    }
    if raw.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err(GuardError::OutsideAllowlist.to_string());
    }
    let name = raw.file_name().and_then(|n| n.to_str()).ok_or(GuardError::BadFileName.to_string())?;
    if !is_plain_file_name(name) {
        return Err(GuardError::BadFileName.to_string());
    }
    if let Ok(meta) = fs::symlink_metadata(&raw) {
        if meta.file_type().is_symlink() {
            return Err("won't write through a symlink".into());
        }
        if meta.is_dir() {
            return Err("that is a folder".into());
        }
        return Ok((list.check_existing(&raw).map_err(|e| e.to_string())?, true));
    }
    let mut ancestor = raw.parent().ok_or(GuardError::BadFileName.to_string())?;
    while !ancestor.exists() {
        ancestor = ancestor.parent().ok_or(GuardError::OutsideAllowlist.to_string())?;
    }
    let base = list.check_existing(ancestor).map_err(|e| e.to_string())?;
    let rest = raw.strip_prefix(ancestor).map_err(|_| GuardError::OutsideAllowlist.to_string())?;
    Ok((base.join(rest), false))
}

/// Create or overwrite a text file.
pub fn write_file(list: &Allowlist, path: &str, content: &str, confirmed: bool) -> Result<String, String> {
    if !confirmed {
        return Err("file changes need your confirmation".into());
    }
    if content.len() > WRITE_MAX_BYTES {
        return Err(format!("content is larger than {} MB", WRITE_MAX_BYTES / 1024 / 1024));
    }
    let (target, existed) = check_write_target(list, path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&target, content).map_err(|e| e.to_string())?;
    let lines = content.lines().count();
    Ok(format!(
        "{} {} ({lines} lines, {} bytes)",
        if existed { "Overwrote" } else { "Created" },
        target.display(),
        content.len()
    ))
}

/// Replace an exact string in a file. `old` must occur exactly once unless `replace_all`.
pub fn edit_file(list: &Allowlist, path: &str, old: &str, new: &str, replace_all: bool, confirmed: bool) -> Result<String, String> {
    if !confirmed {
        return Err("file changes need your confirmation".into());
    }
    if old.is_empty() {
        return Err("old_string is empty; use write_file to create a file".into());
    }
    if old == new {
        return Err("old_string and new_string are the same".into());
    }
    let (target, existed) = check_write_target(list, path)?;
    if !existed {
        return Err(GuardError::NotFound.to_string());
    }
    let text = fs::read_to_string(&target).map_err(|_| "not a text file".to_string())?;
    let mut old = old.to_string();
    let mut new = new.to_string();
    let mut count = text.matches(&old).count();
    if count == 0
        && let (Some(o), Some(n)) = (strip_line_numbers(&old), strip_line_numbers(&new).or(Some(new.clone())))
    {
        // Small models often copy read_file's `     N\t` prefixes into old_string.
        count = text.matches(&o).count();
        (old, new) = (o, n);
    }
    if count == 0 {
        return Err("old_string not found in the file; read the file and copy the text exactly".into());
    }
    if count > 1 && !replace_all {
        return Err(format!("old_string occurs {count} times; add more context so it is unique, or set replace_all"));
    }
    let updated = if replace_all { text.replace(&old, &new) } else { text.replacen(&old, &new, 1) };
    if updated.len() > WRITE_MAX_BYTES {
        return Err("result is too large".into());
    }
    fs::write(&target, updated).map_err(|e| e.to_string())?;
    Ok(format!("Edited {} ({count} replacement{})", target.display(), if count == 1 { "" } else { "s" }))
}

/// `"     2\tfoo\n     3\tbar"` → `"foo\nbar"`, when every line carries a read_file line-number prefix.
fn strip_line_numbers(s: &str) -> Option<String> {
    let mut out = Vec::new();
    for line in s.split('\n') {
        let t = line.trim_start();
        let digits = t.chars().take_while(char::is_ascii_digit).count();
        if digits == 0 || !t[digits..].starts_with('\t') {
            return None;
        }
        out.push(&t[digits + 1..]);
    }
    Some(out.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf, Allowlist) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Projects");
        fs::create_dir_all(root.join("app/src")).unwrap();
        fs::create_dir_all(root.join("app/node_modules/dep")).unwrap();
        fs::write(root.join("app/src/main.rs"), "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
        fs::write(root.join("app/src/lib.rs"), "pub fn add(a: i32) -> i32 { a + 1 }\n").unwrap();
        fs::write(root.join("app/node_modules/dep/index.js"), "println").unwrap();
        fs::write(root.join("app/README.md"), "# App\nTODO: docs\n").unwrap();
        let list = Allowlist::new(vec![root.clone()]);
        (tmp, root, list)
    }

    fn s(p: &Path) -> &str {
        p.to_str().unwrap()
    }

    #[test]
    fn list_dir_sorts_folders_first() {
        let (_t, root, list) = setup();
        let out = list_dir(&list, s(&root.join("app"))).unwrap();
        let i_folder = out.find("node_modules/").unwrap();
        let i_file = out.find("README.md").unwrap();
        assert!(i_folder < i_file);
        assert!(list_dir(&list, "/etc").is_err());
    }

    #[test]
    fn glob_by_name_and_by_path_skips_generated_dirs() {
        let (_t, root, list) = setup();
        let out = glob(&list, "*.rs", None).unwrap();
        assert!(out.contains("main.rs") && out.contains("lib.rs"));
        let out = glob(&list, "app/src/m*.rs", Some(s(&root))).unwrap();
        assert!(out.contains("main.rs") && !out.contains("lib.rs"));
        assert!(!glob(&list, "*.js", None).unwrap().contains("index.js"), "node_modules skipped");
        assert!(glob(&list, "*.rs", Some("/etc")).is_err());
    }

    #[test]
    fn grep_finds_lines_with_numbers() {
        let (_t, root, list) = setup();
        let out = grep(&list, "println", None, None, false).unwrap();
        assert!(out.contains("main.rs:2:"), "{out}");
        assert!(!out.contains("index.js"));
        assert_eq!(grep(&list, "TODO", None, Some("*.rs"), false).unwrap(), "No matches.");
        assert!(grep(&list, "todo", Some(s(&root.join("app/README.md"))), None, true).unwrap().contains("README.md:2:"));
        assert!(grep(&list, "(", None, None, false).is_err());
    }

    #[test]
    fn read_file_numbers_lines_and_pages() {
        let (_t, root, list) = setup();
        let p = root.join("app/src/main.rs");
        let out = read_file(&list, s(&p), None, None).unwrap();
        assert!(out.starts_with("     1\tfn main() {"));
        let out = read_file(&list, s(&p), Some(2), Some(1)).unwrap();
        assert!(out.contains("     2\t    println!") && out.contains("offset 3"));
        assert!(read_file(&list, s(&p), Some(99), None).is_err());
        assert!(read_file(&list, "/etc/hosts", None, None).is_err());
    }

    #[test]
    fn write_needs_confirmation_and_stays_in_allowlist() {
        let (t, root, list) = setup();
        let p = root.join("app/docs/new/guide.md");
        assert!(write_file(&list, s(&p), "x", false).is_err());
        assert!(write_file(&list, s(&p), "hello", true).unwrap().starts_with("Created"));
        assert_eq!(fs::read_to_string(&p).unwrap(), "hello");
        assert!(write_file(&list, s(&p), "again", true).unwrap().starts_with("Overwrote"));
        assert!(write_file(&list, s(&t.path().join("outside.txt")), "x", true).is_err());
        assert!(write_file(&list, &format!("{}/app/../../escape.txt", s(&root)), "x", true).is_err());
    }

    #[test]
    fn write_refuses_symlink_targets() {
        let (t, root, list) = setup();
        let outside = t.path().join("secret.txt");
        fs::write(&outside, "keep").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link.txt")).unwrap();
        assert!(write_file(&list, s(&root.join("link.txt")), "x", true).is_err());
        assert_eq!(fs::read_to_string(&outside).unwrap(), "keep");
    }

    #[test]
    fn edit_requires_unique_match() {
        let (_t, root, list) = setup();
        let p = root.join("app/README.md");
        assert!(edit_file(&list, s(&p), "TODO", "DONE", false, false).is_err());
        assert!(edit_file(&list, s(&p), "missing", "x", false, true).is_err());
        assert!(edit_file(&list, s(&p), "TODO: docs", "Docs: see wiki", false, true).is_ok());
        assert_eq!(fs::read_to_string(&p).unwrap(), "# App\nDocs: see wiki\n");
        fs::write(&p, "a a a").unwrap();
        assert!(edit_file(&list, s(&p), "a", "b", false, true).unwrap_err().contains("3 times"));
        assert!(edit_file(&list, s(&p), "a", "b", true, true).is_ok());
        assert_eq!(fs::read_to_string(&p).unwrap(), "b b b");
    }

    #[test]
    fn edit_tolerates_copied_line_numbers() {
        let (_t, root, list) = setup();
        let p = root.join("app/src/main.rs");
        let out = edit_file(&list, s(&p), "     2\t    println!(\"hi\");", "     2\t    println!(\"hello\");", false, true);
        assert!(out.is_ok(), "{out:?}");
        assert!(fs::read_to_string(&p).unwrap().contains("println!(\"hello\")"));
        assert_eq!(strip_line_numbers("plain text"), None);
    }
}
