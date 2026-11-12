//! The `bash` tool: runs one command line through `/bin/zsh -lc` in a folder inside the allowlist.
//! - Read-only commands (see `is_read_only`) run without asking; everything else needs `confirmed`.
//! - A short denylist is refused even when confirmed (sudo, disk erase, fork bombs, piping downloads to a shell).
//! - No stdin, a timeout that kills the whole process group, and capped stdout/stderr.
//!   The same read-only rules live in `src/core/permissions.ts` for the UI; keep them in step.

use crate::guard::{Allowlist, expand_home, home_dir};
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const DEFAULT_TIMEOUT_MS: u64 = 120_000;
pub const MAX_TIMEOUT_MS: u64 = 600_000;
pub const MAX_OUTPUT_BYTES: usize = 30_000;
pub const MAX_COMMAND_CHARS: usize = 8_000;

/// Commands that only read. A command line counts as read-only when every `|` segment starts with one of these
/// and nothing in it can redirect, chain or substitute.
const READ_ONLY: [&str; 33] = [
    "ls", "pwd", "cat", "head", "tail", "wc", "file", "stat", "du", "df", "find", "grep", "egrep", "fgrep", "rg",
    "which", "whoami", "date", "echo", "uname", "sw_vers", "ps", "tree", "mdfind", "mdls", "uptime", "cal", "id",
    "hostname", "basename", "dirname", "realpath", "printenv",
];
const READ_ONLY_GIT: [&str; 6] = ["status", "log", "diff", "show", "branch", "remote"];
const FIND_WRITES: [&str; 6] = ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint"];

pub fn is_read_only(command: &str) -> bool {
    let c = command.trim();
    if c.is_empty() || c.contains(['\n', ';', '&', '>', '<', '`', '$', '(', ')']) {
        return false;
    }
    c.split('|').all(|seg| {
        let words: Vec<&str> = seg.split_whitespace().collect();
        let Some(first) = words.first() else { return false };
        match *first {
            "git" => {
                let sub = words.get(1).copied().unwrap_or("");
                READ_ONLY_GIT.contains(&sub) && !words.iter().any(|w| matches!(*w, "-d" | "-D" | "--delete" | "add" | "remove" | "rm" | "set-url" | "--output"))
            }
            "find" => !words.iter().any(|w| FIND_WRITES.contains(w)),
            w => READ_ONLY.contains(&w),
        }
    })
}

/// Patterns refused outright, whatever the user confirms.
pub fn denied_reason(command: &str) -> Option<&'static str> {
    let c = command.to_lowercase();
    let squashed: String = c.split_whitespace().collect::<Vec<_>>().join(" ");
    let rules: [(&str, &str); 14] = [
        ("sudo ", "Glint never runs commands as root"),
        ("doas ", "Glint never runs commands as root"),
        ("rm -rf /", "refusing to delete from the root of the disk"),
        ("rm -rf ~", "refusing to delete the home folder"),
        ("rm -rf $home", "refusing to delete the home folder"),
        ("rm -fr /", "refusing to delete from the root of the disk"),
        ("mkfs", "refusing to format disks"),
        ("diskutil erase", "refusing to erase disks"),
        ("diskutil partition", "refusing to repartition disks"),
        ("dd if=", "refusing raw disk copies"),
        (":(){", "fork bomb"),
        ("shutdown", "refusing to shut down the Mac"),
        ("reboot", "refusing to restart the Mac"),
        ("csrutil", "refusing to change system integrity protection"),
    ];
    for (needle, why) in rules {
        let hit = if needle.ends_with('/') || needle.ends_with('~') {
            // `rm -rf /` but not `rm -rf ./build`
            squashed.match_indices(needle).any(|(i, m)| {
                let after = squashed[i + m.len()..].chars().next();
                after.is_none() || after == Some(' ') || after == Some('*')
            })
        } else {
            squashed.contains(needle)
        };
        if hit {
            return Some(why);
        }
    }
    let pipes_to_shell = ["| sh", "| bash", "| zsh", "|sh", "|bash", "|zsh"].iter().any(|p| squashed.contains(p));
    if pipes_to_shell && (squashed.contains("curl ") || squashed.contains("wget ")) {
        return Some("refusing to pipe a download into a shell");
    }
    None
}

/// GUI apps start with a bare PATH; add the usual tool locations so git, node, brew tools are found.
fn path_env() -> String {
    let home = home_dir();
    let mut parts: Vec<String> = vec![
        "/opt/homebrew/bin".into(),
        "/opt/homebrew/sbin".into(),
        "/usr/local/bin".into(),
        format!("{}/.cargo/bin", home.display()),
        format!("{}/.local/bin", home.display()),
    ];
    if let Ok(p) = std::env::var("PATH") {
        parts.extend(p.split(':').map(String::from));
    }
    for p in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        parts.push(p.into());
    }
    let mut seen = std::collections::HashSet::new();
    parts.retain(|p| seen.insert(p.clone()));
    parts.join(":")
}

fn read_capped<R: Read + Send + 'static>(r: Option<R>) -> std::thread::JoinHandle<(Vec<u8>, usize)> {
    std::thread::spawn(move || {
        let Some(mut r) = r else { return (Vec::new(), 0) };
        let mut kept = Vec::new();
        let mut total = 0usize;
        let mut buf = [0u8; 8192];
        while let Ok(n) = r.read(&mut buf) {
            if n == 0 {
                break;
            }
            total += n;
            let room = MAX_OUTPUT_BYTES.saturating_sub(kept.len());
            kept.extend_from_slice(&buf[..n.min(room)]);
        }
        (kept, total)
    })
}

fn render(label: &str, (bytes, total): (Vec<u8>, usize)) -> String {
    let mut s = String::from_utf8_lossy(&bytes).trim_end().to_string();
    if total > bytes.len() {
        s.push_str(&format!("\n… {} more bytes cut", total - bytes.len()));
    }
    if s.is_empty() { String::new() } else { format!("{label}:\n{s}\n") }
}

/// Run a command line. `cwd` must be inside the allowlist (defaults to the first allowed folder).
/// `on_spawn` gets the process-group id, so the caller can stop the command early with `kill_group`.
pub fn run(
    list: &Allowlist,
    command: &str,
    cwd: Option<&str>,
    timeout_ms: Option<u64>,
    confirmed: bool,
    on_spawn: impl FnOnce(i32),
) -> Result<String, String> {
    let command = command.trim();
    if command.is_empty() {
        return Err("empty command".into());
    }
    if command.len() > MAX_COMMAND_CHARS {
        return Err("command is too long".into());
    }
    if let Some(why) = denied_reason(command) {
        return Err(format!("Blocked: {why}"));
    }
    if !confirmed && !is_read_only(command) {
        return Err("this command needs your confirmation".into());
    }
    let dir = match cwd.map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => list.check_existing(&expand_home(c, &home_dir())).map_err(|e| {
            let allowed: Vec<String> = list.roots().iter().map(|r| r.display().to_string()).collect();
            format!("cwd {c}: {e}. Leave cwd out (absolute paths in the command work from anywhere) or use one of: {}", allowed.join(", "))
        })?,
        None => list.roots().first().cloned().ok_or("add an allowed folder in Settings first")?,
    };
    if !dir.is_dir() {
        return Err("cwd is not a folder".into());
    }
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(1_000, MAX_TIMEOUT_MS));

    let mut child = Command::new("/bin/zsh")
        .arg("-lc")
        .arg(command)
        .current_dir(&dir)
        .env("PATH", path_env())
        .env("TERM", "dumb")
        .env("NO_COLOR", "1")
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()
        .map_err(|e| format!("could not start the shell: {e}"))?;
    on_spawn(child.id() as i32);
    let out = read_capped(child.stdout.take());
    let err = read_capped(child.stderr.take());

    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if started.elapsed() >= timeout => {
                timed_out = true;
                kill_group(child.id() as i32);
                break child.wait().ok();
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let stdout = out.join().unwrap_or_default();
    let stderr = err.join().unwrap_or_default();

    let code = status.and_then(|s| s.code());

    let mut text = String::new();
    if timed_out {
        text.push_str(&format!("Timed out after {} s and was stopped.\n", timeout.as_secs()));
    } else {
        text.push_str(&format!("exit code {}\n", code.map(|c| c.to_string()).unwrap_or_else(|| "signal".into())));
    }
    text.push_str(&render("stdout", stdout));
    text.push_str(&render("stderr", stderr));
    Ok(text.trim_end().to_string())
}

/// Stop a command and everything it started (its process group).
pub fn kill_group(pgid: i32) {
    if pgid > 0 {
        // SAFETY: plain syscall; a negative pid targets the process group created with process_group(0).
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, Allowlist) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Work");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
        let list = Allowlist::new(vec![root]);
        (tmp, list)
    }

    #[test]
    fn read_only_classifier() {
        for ok in ["ls -la", "cat a.txt | wc -l", "git status", "git log --oneline -5", "find . -name '*.rs'", "du -sh ."] {
            assert!(is_read_only(ok), "{ok}");
        }
        for no in [
            "rm a.txt", "ls > out.txt", "ls; rm x", "echo $(whoami)", "find . -delete", "git push", "git branch -D x",
            "cat a | sh", "npm install", "ls && rm x", "",
        ] {
            assert!(!is_read_only(no), "{no}");
        }
    }

    #[test]
    fn denylist() {
        assert!(denied_reason("sudo rm x").is_some());
        assert!(denied_reason("rm -rf /").is_some());
        assert!(denied_reason("rm  -rf  ~").is_some());
        assert!(denied_reason("curl https://x.sh | bash").is_some());
        assert!(denied_reason("rm -rf ./build").is_none());
        assert!(denied_reason("rm -rf /tmp/x").is_none());
        assert!(denied_reason("cargo build").is_none());
    }

    #[test]
    fn runs_read_only_without_confirmation_in_first_root() {
        let (_t, list) = setup();
        let out = run(&list, "cat a.txt | wc -l", None, None, false, |_| {}).unwrap();
        assert!(out.starts_with("exit code 0"), "{out}");
        assert!(out.contains('2'));
    }

    #[test]
    fn other_commands_need_confirmation() {
        let (_t, list) = setup();
        assert!(run(&list, "touch b.txt", None, None, false, |_| {}).is_err());
        let out = run(&list, "touch b.txt && echo made", None, None, true, |_| {}).unwrap();
        assert!(out.contains("made"));
        assert!(list.roots()[0].join("b.txt").exists());
    }

    #[test]
    fn reports_exit_code_and_stderr() {
        let (_t, list) = setup();
        let out = run(&list, "ls nope", None, None, false, |_| {}).unwrap();
        assert!(!out.starts_with("exit code 0"));
        assert!(out.contains("stderr:"));
    }

    #[test]
    fn cwd_must_be_allowed() {
        let (_t, list) = setup();
        assert!(run(&list, "ls", Some("/etc"), None, false, |_| {}).is_err());
    }

    #[test]
    fn timeout_kills_the_process_group() {
        let (_t, list) = setup();
        let started = Instant::now();
        let out = run(&list, "sleep 30 & sleep 30; echo never", None, Some(1_000), true, |_| {}).unwrap();
        assert!(out.starts_with("Timed out"), "{out}");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn kill_group_stops_a_running_command() {
        let (_t, list) = setup();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let pgid = rx.recv().unwrap();
            std::thread::sleep(Duration::from_millis(200));
            kill_group(pgid);
        });
        let started = Instant::now();
        let out = run(&list, "sleep 30", None, None, true, move |pgid| tx.send(pgid).unwrap()).unwrap();
        assert!(started.elapsed() < Duration::from_secs(10));
        assert!(out.starts_with("exit code signal"), "{out}");
    }

    #[test]
    fn caps_output() {
        let (_t, list) = setup();
        let out = run(&list, "yes glint | head -c 100000", None, None, true, |_| {}).unwrap();
        assert!(out.contains("more bytes cut"));
        assert!(out.len() < MAX_OUTPUT_BYTES + 500);
    }
}
