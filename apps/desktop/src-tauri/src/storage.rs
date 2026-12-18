//! Local storage placeholders (SQLite later):
//! - Named JSON documents (`settings`, `tasks`, `licence`, `allowlist`) in the app data dir.
//! - A placeholder secret file (mode 0600) for the BYOK key.
//!   TODO(keychain): replace with the macOS Keychain (security-framework crate). Values are never logged.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const DOCS: [&str; 6] = ["settings", "tasks", "licence", "allowlist", "chats", "recipes"];

pub fn doc_path(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !DOCS.contains(&name) {
        return Err(format!("unknown store {name}"));
    }
    Ok(dir.join(format!("{name}.json")))
}

fn write_atomic(path: &Path, bytes: &[u8], private: bool) -> Result<(), String> {
    let dir = path.parent().ok_or("bad path")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        if private {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        #[cfg(not(unix))]
        let _ = private;
        let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.sync_all().ok();
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Write a file atomically (temp file + rename), creating its folder.
pub fn write_file_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic(path, bytes, false)
}

pub fn read_doc(dir: &Path, name: &str) -> Result<Option<serde_json::Value>, String> {
    let p = doc_path(dir, name)?;
    match fs::read(&p) {
        Ok(b) => Ok(serde_json::from_slice(&b).ok()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn write_doc(dir: &Path, name: &str, value: &serde_json::Value) -> Result<(), String> {
    let p = doc_path(dir, name)?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    write_atomic(&p, &bytes, false)
}

fn valid_account(account: &str) -> bool {
    !account.is_empty()
        && account.len() <= 64
        && account
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn secrets_path(dir: &Path) -> PathBuf {
    dir.join("secrets.json")
}

fn read_secrets(dir: &Path) -> BTreeMap<String, String> {
    fs::read(secrets_path(dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn secret_get(dir: &Path, account: &str) -> Result<Option<String>, String> {
    if !valid_account(account) {
        return Err("invalid account".into());
    }
    Ok(read_secrets(dir).get(account).cloned())
}

pub fn secret_set(dir: &Path, account: &str, value: Option<&str>) -> Result<(), String> {
    if !valid_account(account) {
        return Err("invalid account".into());
    }
    let mut all = read_secrets(dir);
    match value {
        Some(v) => {
            all.insert(account.to_string(), v.to_string());
        }
        None => {
            all.remove(account);
        }
    }
    let bytes = serde_json::to_vec(&all).map_err(|e| e.to_string())?;
    write_atomic(&secrets_path(dir), &bytes, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docs_roundtrip_and_reject_unknown() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(read_doc(t.path(), "settings").unwrap(), None);
        write_doc(t.path(), "settings", &serde_json::json!({"a": 1})).unwrap();
        assert_eq!(
            read_doc(t.path(), "settings").unwrap(),
            Some(serde_json::json!({"a": 1}))
        );
        assert!(read_doc(t.path(), "../etc").is_err());
    }

    #[test]
    fn secrets_are_private() {
        let t = tempfile::tempdir().unwrap();
        secret_set(t.path(), "byok.anthropic", Some("sk-test")).unwrap();
        assert_eq!(
            secret_get(t.path(), "byok.anthropic").unwrap().as_deref(),
            Some("sk-test")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(secrets_path(t.path())).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        secret_set(t.path(), "byok.anthropic", None).unwrap();
        assert_eq!(secret_get(t.path(), "byok.anthropic").unwrap(), None);
        assert!(secret_get(t.path(), "../x").is_err());
    }
}
