fn main() {
    #[cfg(target_os = "macos")]
    build_swift_speech();
    tauri_build::build()
}

/// Compile swift/GlintSpeech.swift (Apple's SpeechAnalyzer, Swift-only API) into a static library and link it,
/// plus the Swift runtime. The runtime ships with macOS; the compatibility shims come from the toolchain.
#[cfg(target_os = "macos")]
fn build_swift_speech() {
    use std::path::PathBuf;
    use std::process::Command;

    let src = "swift/GlintSpeech.swift";
    println!("cargo:rerun-if-changed={src}");
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let target = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86_64") => "x86_64-apple-macos13.0",
        _ => "arm64-apple-macos13.0",
    };
    let status = Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-library", "-static", "-O", "-swift-version", "5"])
        .args(["-module-name", "GlintSpeech", "-target", target, src, "-o"])
        .arg(out.join("libglintspeech.a"))
        .arg("-module-cache-path")
        .arg(out.join("swift-module-cache"))
        .status()
        .expect("xcrun swiftc (install the Xcode Command Line Tools)");
    assert!(status.success(), "compiling {src} failed");

    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=glintspeech");

    // Swift runtime: in the OS at /usr/lib/swift; shims in the toolchain's lib/swift/macosx.
    let swiftc = Command::new("xcrun").args(["--find", "swiftc"]).output().expect("xcrun --find swiftc");
    let swiftc = PathBuf::from(String::from_utf8_lossy(&swiftc.stdout).trim());
    if let Some(toolchain) = swiftc.parent().and_then(|bin| bin.parent()) {
        println!("cargo:rustc-link-search=native={}", toolchain.join("lib/swift/macosx").display());
    }
    let sdk = Command::new("xcrun").args(["--show-sdk-path"]).output().expect("xcrun --show-sdk-path");
    println!("cargo:rustc-link-search=native={}/usr/lib/swift", String::from_utf8_lossy(&sdk.stdout).trim());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    for fw in ["Speech", "AVFAudio", "AVFoundation", "Foundation", "CoreMedia"] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
}
