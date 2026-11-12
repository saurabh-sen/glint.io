//! System info: device hash, RAM, chip, OS version.
//!
//! The only external process anywhere in the app is the fixed `ioreg` query below (absolute path, fixed args)
//! to read the IOPlatformUUID. Everything else uses `sysctlbyname`. There is no generic shell execution.

use serde::Serialize;
use sha2::{Digest, Sha256};

/// App salt for the device hash (the server never sees the raw hardware UUID).
const DEVICE_SALT: &str = "glint-device-v1";

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub device_hash: String,
    pub ram_gb: u32,
    pub chip: String,
    pub apple_silicon: bool,
    pub os_version: String,
    pub app_version: String,
}

/// Extract the UUID from `ioreg -rd1 -c IOPlatformExpertDevice` output.
pub fn parse_platform_uuid(output: &str) -> Option<String> {
    output
        .lines()
        .find(|l| l.contains("\"IOPlatformUUID\""))
        .and_then(|l| l.split('=').nth(1))
        .map(|v| v.trim().trim_matches('"').to_string())
        .filter(|v| !v.is_empty())
}

pub fn hash_device(uuid: &str) -> String {
    let mut h = Sha256::new();
    h.update(DEVICE_SALT.as_bytes());
    h.update(b":");
    h.update(uuid.as_bytes());
    hex::encode(h.finalize())
}

#[cfg(target_os = "macos")]
fn platform_uuid() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .ok()?;
    parse_platform_uuid(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(not(target_os = "macos"))]
fn platform_uuid() -> Option<String> {
    None
}

pub fn device_hash() -> Result<String, String> {
    platform_uuid()
        .map(|u| hash_device(&u))
        .ok_or_else(|| "could not read the hardware UUID".to_string())
}

#[cfg(target_os = "macos")]
fn sysctl_u64(name: &str) -> Option<u64> {
    let cname = std::ffi::CString::new(name).ok()?;
    let mut value: u64 = 0;
    let mut size = std::mem::size_of::<u64>();
    // SAFETY: we pass a valid C string, a pointer to a u64 and its size.
    let rc = unsafe {
        libc::sysctlbyname(
            cname.as_ptr(),
            &mut value as *mut u64 as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    (rc == 0).then_some(value)
}

#[cfg(target_os = "macos")]
fn sysctl_string(name: &str) -> Option<String> {
    let cname = std::ffi::CString::new(name).ok()?;
    let mut buf = vec![0u8; 256];
    let mut size = buf.len();
    // SAFETY: buffer pointer and size describe a valid writable region.
    let rc = unsafe {
        libc::sysctlbyname(
            cname.as_ptr(),
            buf.as_mut_ptr() as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 {
        return None;
    }
    buf.truncate(size);
    while buf.last() == Some(&0) {
        buf.pop();
    }
    String::from_utf8(buf).ok()
}

#[cfg(not(target_os = "macos"))]
fn sysctl_u64(_: &str) -> Option<u64> {
    None
}
#[cfg(not(target_os = "macos"))]
fn sysctl_string(_: &str) -> Option<String> {
    None
}

pub fn ram_gb() -> u32 {
    sysctl_u64("hw.memsize")
        .map(|b| (b / (1024 * 1024 * 1024)) as u32)
        .unwrap_or(0)
}

pub fn system_info(app_version: &str) -> Result<SystemInfo, String> {
    let chip = sysctl_string("machdep.cpu.brand_string").unwrap_or_else(|| "unknown".into());
    // hw.optional.arm64 is 1 on Apple Silicon even when running under Rosetta.
    let apple_silicon = sysctl_u64("hw.optional.arm64").map(|v| v == 1).unwrap_or(false)
        || cfg!(target_arch = "aarch64");
    Ok(SystemInfo {
        device_hash: device_hash()?,
        ram_gb: ram_gb(),
        chip,
        apple_silicon,
        os_version: sysctl_string("kern.osproductversion").unwrap_or_default(),
        app_version: app_version.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"+-o J516sAP  <class IOPlatformExpertDevice, id 0x100000201, registered, matched, active, busy 0 (2 ms), retain 30>
    {
      "IOPolledInterface" = "AppleARMWatchdogTimerHibernateHandler is not serializable"
      "IOPlatformSerialNumber" = "ABCD1234"
      "IOPlatformUUID" = "11111111-2222-3333-4444-555555555555"
      "manufacturer" = <"Apple Inc.">
    }"#;

    #[test]
    fn parses_uuid() {
        assert_eq!(
            parse_platform_uuid(SAMPLE).as_deref(),
            Some("11111111-2222-3333-4444-555555555555")
        );
        assert_eq!(parse_platform_uuid("nothing here"), None);
    }

    #[test]
    fn hash_is_salted_hex_sha256() {
        let h = hash_device("11111111-2222-3333-4444-555555555555");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(h, hash_device("other"));
        assert_eq!(h, hash_device("11111111-2222-3333-4444-555555555555"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_ram() {
        assert!(ram_gb() >= 1);
    }
}
