//! Path guard: every path a tool touches goes through here.
//!
//! Rules:
//! - Paths must be absolute (after `~` expansion).
//! - Existing paths are canonicalized (resolves `..` and symlinks) and must lie inside an allowlisted root
//!   (roots are canonicalized too, so `/var` vs `/private/var` style aliases compare correctly).
//! - Containment uses `Path::starts_with` (component-wise), so `~/Documents2` is NOT inside `~/Documents`.
//! - New targets (rename destinations) must not exist; their parent is canonicalized and checked, and the
//!   file name must be a single plain component.

use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardError {
    NotAbsolute,
    NotFound,
    OutsideAllowlist,
    IsAllowlistRoot,
    BadFileName,
    AlreadyExists,
    NoAllowedFolders,
}

impl std::fmt::Display for GuardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let s = match self {
            GuardError::NotAbsolute => "path must be absolute",
            GuardError::NotFound => "path does not exist",
            GuardError::OutsideAllowlist => "path is outside your allowed folders",
            GuardError::IsAllowlistRoot => "cannot change an allowed folder itself",
            GuardError::BadFileName => "invalid file name",
            GuardError::AlreadyExists => "a file with that name already exists",
            GuardError::NoAllowedFolders => "no allowed folders configured",
        };
        f.write_str(s)
    }
}

impl std::error::Error for GuardError {}

/// Expand a leading `~` / `~/` using `home`.
pub fn expand_home(input: &str, home: &Path) -> PathBuf {
    if input == "~" {
        home.to_path_buf()
    } else if let Some(rest) = input.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(input)
    }
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

pub fn default_roots(home: &Path) -> Vec<PathBuf> {
    ["Documents", "Desktop", "Downloads"]
        .iter()
        .map(|d| home.join(d))
        .collect()
}

#[derive(Debug, Clone, Default)]
pub struct Allowlist {
    roots: Vec<PathBuf>,
}

impl Allowlist {
    /// Build from raw roots; roots that cannot be canonicalized (missing) are dropped.
    pub fn new<I: IntoIterator<Item = PathBuf>>(roots: I) -> Self {
        let mut out: Vec<PathBuf> = Vec::new();
        for r in roots {
            if let Ok(c) = r.canonicalize()
                && c.is_dir()
                && !out.contains(&c)
            {
                out.push(c);
            }
        }
        Allowlist { roots: out }
    }

    pub fn roots(&self) -> &[PathBuf] {
        &self.roots
    }

    fn contains(&self, canonical: &Path) -> bool {
        self.roots.iter().any(|r| canonical.starts_with(r))
    }

    fn ensure_configured(&self) -> Result<(), GuardError> {
        if self.roots.is_empty() {
            Err(GuardError::NoAllowedFolders)
        } else {
            Ok(())
        }
    }

    /// An existing file or folder inside the allowlist (an allowlist root itself is accepted).
    pub fn check_existing(&self, path: &Path) -> Result<PathBuf, GuardError> {
        self.ensure_configured()?;
        if !path.is_absolute() {
            return Err(GuardError::NotAbsolute);
        }
        let canonical = path.canonicalize().map_err(|_| GuardError::NotFound)?;
        if self.contains(&canonical) {
            Ok(canonical)
        } else {
            Err(GuardError::OutsideAllowlist)
        }
    }

    /// An existing entry that may be renamed/moved: strictly inside a root, and not a symlink itself
    /// (we move the entry the user sees, never what a link points to).
    pub fn check_movable(&self, path: &Path) -> Result<PathBuf, GuardError> {
        self.ensure_configured()?;
        if !path.is_absolute() {
            return Err(GuardError::NotAbsolute);
        }
        let meta = std::fs::symlink_metadata(path).map_err(|_| GuardError::NotFound)?;
        if meta.file_type().is_symlink() {
            return Err(GuardError::OutsideAllowlist);
        }
        let canonical = self.check_existing(path)?;
        if self.roots.iter().any(|r| r == &canonical) {
            return Err(GuardError::IsAllowlistRoot);
        }
        Ok(canonical)
    }

    /// A path that does not exist yet (rename/move destination).
    pub fn check_new_target(&self, path: &Path) -> Result<PathBuf, GuardError> {
        self.ensure_configured()?;
        if !path.is_absolute() {
            return Err(GuardError::NotAbsolute);
        }
        let name = path.file_name().ok_or(GuardError::BadFileName)?;
        let name_str = name.to_str().ok_or(GuardError::BadFileName)?;
        if !is_plain_file_name(name_str) {
            return Err(GuardError::BadFileName);
        }
        // Reject `..` / `.` anywhere in the raw path before canonicalizing the parent.
        if path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        {
            return Err(GuardError::OutsideAllowlist);
        }
        let parent = path.parent().ok_or(GuardError::BadFileName)?;
        let parent = parent.canonicalize().map_err(|_| GuardError::NotFound)?;
        if !self.contains(&parent) {
            return Err(GuardError::OutsideAllowlist);
        }
        let target = parent.join(name);
        // symlink_metadata also catches dangling symlinks that `exists()` would miss.
        if std::fs::symlink_metadata(&target).is_ok() {
            return Err(GuardError::AlreadyExists);
        }
        Ok(target)
    }
}

pub fn is_plain_file_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\0')
        && name.len() <= 255
}

/// Validate a folder the user wants to add to the allowlist: must exist, be a directory, and be strictly
/// inside the home folder (never `/`, never home itself).
pub fn validate_allowlist_root(path: &Path, home: &Path) -> Result<PathBuf, GuardError> {
    if !path.is_absolute() {
        return Err(GuardError::NotAbsolute);
    }
    let c = path.canonicalize().map_err(|_| GuardError::NotFound)?;
    let h = home.canonicalize().map_err(|_| GuardError::NotFound)?;
    if !c.is_dir() || c == h || !c.starts_with(&h) {
        return Err(GuardError::OutsideAllowlist);
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;

    struct Fixture {
        _tmp: tempfile::TempDir,
        base: PathBuf,
        allowed: PathBuf,
        outside: PathBuf,
        list: Allowlist,
    }

    fn fixture() -> Fixture {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().to_path_buf();
        let allowed = base.join("Documents");
        let outside = base.join("Secret");
        fs::create_dir_all(allowed.join("sub")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(allowed.join("a.txt"), "hello").unwrap();
        fs::write(allowed.join("sub/b.txt"), "b").unwrap();
        fs::write(outside.join("s.txt"), "secret").unwrap();
        // Note: tempdir lives under /var which canonicalizes to /private/var on macOS.
        let list = Allowlist::new(vec![allowed.clone()]);
        Fixture {
            _tmp: tmp,
            base,
            allowed,
            outside,
            list,
        }
    }

    #[test]
    fn roots_are_canonicalized_and_missing_dropped() {
        let f = fixture();
        let list = Allowlist::new(vec![f.allowed.clone(), f.base.join("nope")]);
        assert_eq!(list.roots().len(), 1);
        assert_eq!(list.roots()[0], f.allowed.canonicalize().unwrap());
    }

    #[test]
    fn accepts_file_inside_allowlist() {
        let f = fixture();
        assert!(f.list.check_existing(&f.allowed.join("a.txt")).is_ok());
        assert!(f.list.check_existing(&f.allowed.join("sub/b.txt")).is_ok());
        assert!(f.list.check_existing(&f.allowed).is_ok());
    }

    #[test]
    fn rejects_relative_paths() {
        let f = fixture();
        assert_eq!(
            f.list.check_existing(Path::new("Documents/a.txt")),
            Err(GuardError::NotAbsolute)
        );
    }

    #[test]
    fn rejects_outside_and_dotdot_escape() {
        let f = fixture();
        assert_eq!(
            f.list.check_existing(&f.outside.join("s.txt")),
            Err(GuardError::OutsideAllowlist)
        );
        let escape = f.allowed.join("../Secret/s.txt");
        assert_eq!(
            f.list.check_existing(&escape),
            Err(GuardError::OutsideAllowlist)
        );
    }

    #[test]
    fn rejects_sibling_with_common_prefix() {
        let f = fixture();
        let sibling = f.base.join("Documents2");
        fs::create_dir_all(&sibling).unwrap();
        fs::write(sibling.join("x.txt"), "x").unwrap();
        assert_eq!(
            f.list.check_existing(&sibling.join("x.txt")),
            Err(GuardError::OutsideAllowlist)
        );
    }

    #[test]
    fn rejects_symlink_escape() {
        let f = fixture();
        let link = f.allowed.join("link");
        symlink(&f.outside, &link).unwrap();
        assert_eq!(
            f.list.check_existing(&link.join("s.txt")),
            Err(GuardError::OutsideAllowlist)
        );
        let file_link = f.allowed.join("flink.txt");
        symlink(f.outside.join("s.txt"), &file_link).unwrap();
        assert_eq!(
            f.list.check_existing(&file_link),
            Err(GuardError::OutsideAllowlist)
        );
    }

    #[test]
    fn movable_rejects_root_and_symlinks() {
        let f = fixture();
        assert_eq!(
            f.list.check_movable(&f.allowed),
            Err(GuardError::IsAllowlistRoot)
        );
        let inner_link = f.allowed.join("inner-link.txt");
        symlink(f.allowed.join("a.txt"), &inner_link).unwrap();
        assert!(f.list.check_movable(&inner_link).is_err());
        assert!(f.list.check_movable(&f.allowed.join("a.txt")).is_ok());
    }

    #[test]
    fn new_target_rules() {
        let f = fixture();
        assert!(f.list.check_new_target(&f.allowed.join("new.txt")).is_ok());
        assert!(
            f.list
                .check_new_target(&f.allowed.join("sub/new.txt"))
                .is_ok()
        );
        assert_eq!(
            f.list.check_new_target(&f.allowed.join("a.txt")),
            Err(GuardError::AlreadyExists)
        );
        assert_eq!(
            f.list.check_new_target(&f.outside.join("new.txt")),
            Err(GuardError::OutsideAllowlist)
        );
        assert_eq!(
            f.list.check_new_target(&f.allowed.join("../Secret/new.txt")),
            Err(GuardError::OutsideAllowlist)
        );
        assert_eq!(
            f.list.check_new_target(&f.allowed.join("missing/new.txt")),
            Err(GuardError::NotFound)
        );
    }

    #[test]
    fn new_target_detects_dangling_symlink() {
        let f = fixture();
        let dangling = f.allowed.join("dangling");
        symlink(f.base.join("does-not-exist"), &dangling).unwrap();
        assert_eq!(
            f.list.check_new_target(&dangling),
            Err(GuardError::AlreadyExists)
        );
    }

    #[test]
    fn new_target_through_symlinked_parent_is_rejected() {
        let f = fixture();
        let link = f.allowed.join("out");
        symlink(&f.outside, &link).unwrap();
        assert_eq!(
            f.list.check_new_target(&link.join("new.txt")),
            Err(GuardError::OutsideAllowlist)
        );
    }

    #[test]
    fn empty_allowlist_rejects_everything() {
        let f = fixture();
        let empty = Allowlist::new(Vec::<PathBuf>::new());
        assert_eq!(
            empty.check_existing(&f.allowed.join("a.txt")),
            Err(GuardError::NoAllowedFolders)
        );
    }

    #[test]
    fn file_name_validation() {
        assert!(is_plain_file_name("report.pdf"));
        assert!(!is_plain_file_name(""));
        assert!(!is_plain_file_name(".."));
        assert!(!is_plain_file_name("a/b"));
    }

    #[test]
    fn expand_home_works() {
        let home = Path::new("/Users/x");
        assert_eq!(
            expand_home("~/Documents", home),
            PathBuf::from("/Users/x/Documents")
        );
        assert_eq!(expand_home("~", home), PathBuf::from("/Users/x"));
        assert_eq!(expand_home("/tmp/a", home), PathBuf::from("/tmp/a"));
    }

    #[test]
    fn allowlist_root_validation() {
        let f = fixture();
        let home = f.base.clone();
        assert!(validate_allowlist_root(&f.allowed, &home).is_ok());
        assert!(validate_allowlist_root(&home, &home).is_err());
        assert!(validate_allowlist_root(Path::new("/"), &home).is_err());
    }
}
