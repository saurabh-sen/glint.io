//! Speech to text, **on device only**: audio never leaves the Mac. Partial and final transcripts go to the UI as
//! `glint://speech` events, tagged with the window that started the session (`owner`).
//!
//! Two engines, same events:
//! - **SpeechAnalyzer** (macOS 26+, `swift/GlintSpeech.swift`, Swift-only API compiled by build.rs). Preferred:
//!   newer models, long-form audio, downloads its language model itself, and needs only the Microphone permission.
//! - **SFSpeechRecognizer** (`imp` below) with `requiresOnDeviceRecognition`, for older macOS. Also needs the
//!   Speech Recognition permission.
//!
//! - One session at a time. Starting a new one cancels the old one (its owner gets `stopped`).
//! - Permissions (Microphone, Speech Recognition) are asked on first use, never at startup. The usage strings
//!   live in `Info.plist`; without them macOS kills the app the moment it asks.
//! - All AppKit/AVFoundation objects are created, kept and torn down on the main thread (`thread_local!`).
//!   Only the audio tap (audio thread) and the result handler touch them elsewhere, through their own retains.

use serde::Serialize;

pub const EVENT: &str = "glint://speech";

/// What the UI gets on `glint://speech`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeechEvent {
    pub session: u32,
    /// Window label that started the session; other windows ignore the event.
    pub owner: String,
    /// `partial` (text so far), `final` (done, text is the result), `level` (mic level 0..1), `error`, `stopped`.
    pub kind: &'static str,
    pub text: String,
    pub level: f32,
}

/// Why a session could not start. `code` lets the UI offer the right fix (e.g. open the privacy pane).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SpeechError {
    /// `mic-denied`, `speech-denied`, `no-on-device`, `unavailable`, `failed`
    pub code: &'static str,
    pub message: String,
}

impl SpeechError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

/// Speech framework errors that just mean "nothing was said" (not worth an error message).
/// 1110 = no speech detected, 203 = retry/no result, 216 / 301 = the request was cancelled or ended.
pub fn is_quiet_error(domain: &str, code: isize) -> bool {
    matches!((domain, code), ("kAFAssistantErrorDomain", 1110 | 203 | 216) | ("kLSRErrorDomain", 301))
}

/// Root-mean-square of a buffer, scaled to a 0..1 meter (speech sits around 0.2-0.7).
pub fn level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let rms = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
    // ~ -50 dB → 0, 0 dB → 1
    let db = 20.0 * rms.max(1e-6).log10();
    ((db + 50.0) / 50.0).clamp(0.0, 1.0)
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{EVENT, SpeechError, SpeechEvent, is_quiet_error, level};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::AnyThread;
    use objc2::runtime::{AnyClass, Bool};
    use objc2_avf_audio::{AVAudioApplication, AVAudioApplicationRecordPermission, AVAudioEngine, AVAudioPCMBuffer, AVAudioTime};
    use objc2_foundation::{NSError, NSOperationQueue};
    use objc2_speech::{
        SFSpeechAudioBufferRecognitionRequest, SFSpeechRecognitionResult, SFSpeechRecognitionTask, SFSpeechRecognizer,
        SFSpeechRecognizerAuthorizationStatus,
    };
    use std::cell::RefCell;
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Runtime};

    struct Session {
        id: u32,
        owner: String,
        engine: Retained<AVAudioEngine>,
        request: Retained<SFSpeechAudioBufferRecognitionRequest>,
        task: Retained<SFSpeechRecognitionTask>,
        _recognizer: Retained<SFSpeechRecognizer>,
    }

    thread_local! {
        /// Main thread only.
        static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    }
    static NEXT_ID: AtomicU32 = AtomicU32::new(1);
    /// The session the user cancelled: its late results are dropped, not delivered.
    static CANCELLED: AtomicU32 = AtomicU32::new(0);

    fn emit<R: Runtime>(app: &AppHandle<R>, session: u32, owner: &str, kind: &'static str, text: String, level: f32) {
        app.emit(EVENT, SpeechEvent { session, owner: owner.to_string(), kind, text, level }).ok();
    }

    /// Ask macOS for Speech Recognition access (prompts only the first time). Blocks while the user answers, so
    /// call it off the main thread. Only the SFSpeechRecognizer engine needs it.
    pub fn ensure_speech_permission() -> Result<(), SpeechError> {
        // SAFETY: class methods with no preconditions; the completion block only sends on a channel.
        unsafe {
            match SFSpeechRecognizer::authorizationStatus() {
                SFSpeechRecognizerAuthorizationStatus::Authorized => {}
                SFSpeechRecognizerAuthorizationStatus::NotDetermined => {
                    let (tx, rx) = mpsc::channel();
                    let block = RcBlock::new(move |s: SFSpeechRecognizerAuthorizationStatus| {
                        tx.send(s).ok();
                    });
                    SFSpeechRecognizer::requestAuthorization(&block);
                    let s = rx.recv_timeout(Duration::from_secs(120)).unwrap_or(SFSpeechRecognizerAuthorizationStatus::NotDetermined);
                    if s != SFSpeechRecognizerAuthorizationStatus::Authorized {
                        return Err(speech_denied());
                    }
                }
                _ => return Err(speech_denied()),
            }
        }
        Ok(())
    }

    /// Ask macOS for Microphone access (prompts only the first time). Blocks while the user answers.
    pub fn ensure_mic_permission() -> Result<(), SpeechError> {
        // SAFETY: class methods with no preconditions; the completion block only sends on a channel.
        unsafe {
            // AVAudioApplication is macOS 14+. On older systems starting the engine shows the prompt itself.
            if AnyClass::get(c"AVAudioApplication").is_some() {
                let audio = AVAudioApplication::sharedInstance();
                let p = audio.recordPermission();
                if p == AVAudioApplicationRecordPermission::Denied {
                    return Err(mic_denied());
                }
                if p != AVAudioApplicationRecordPermission::Granted {
                    let (tx, rx) = mpsc::channel();
                    let block = RcBlock::new(move |granted: Bool| {
                        tx.send(granted.as_bool()).ok();
                    });
                    AVAudioApplication::requestRecordPermissionWithCompletionHandler(&block);
                    if !rx.recv_timeout(Duration::from_secs(120)).unwrap_or(false) {
                        return Err(mic_denied());
                    }
                }
            }
        }
        Ok(())
    }

    fn speech_denied() -> SpeechError {
        SpeechError::new(
            "speech-denied",
            "Glint isn't allowed to use Speech Recognition. Allow it in System Settings → Privacy & Security → Speech Recognition.",
        )
    }
    fn mic_denied() -> SpeechError {
        SpeechError::new("mic-denied", "Glint isn't allowed to use the microphone. Allow it in System Settings → Privacy & Security → Microphone.")
    }

    fn ns_error_text(e: &NSError) -> String {
        e.localizedDescription().to_string()
    }

    /// Stop the microphone and drop the session (main thread). Keeps the recognition task alive long enough to
    /// deliver its final result: the result handler holds its own retains.
    fn teardown(s: &Session) {
        // SAFETY: main-thread objects of this session; stopping twice is harmless.
        unsafe {
            s.engine.stop();
            s.engine.inputNode().removeTapOnBus(0);
        }
    }

    /// Start listening (main thread). Returns the session id.
    pub fn start_on_main<R: Runtime>(app: AppHandle<R>, owner: String) -> Result<u32, SpeechError> {
        cancel_on_main(&app);
        // SAFETY: every call below is on the main thread with live objects; blocks keep their own retains.
        unsafe {
            // `init` (not `new`): it returns nil when the user's language has no recognizer at all.
            let Some(recognizer) = SFSpeechRecognizer::init(SFSpeechRecognizer::alloc()) else {
                return Err(SpeechError::new("unavailable", "Speech recognition doesn't support your Mac's language yet."));
            };
            if !recognizer.supportsOnDeviceRecognition() {
                return Err(SpeechError::new(
                    "no-on-device",
                    "On-device speech recognition isn't ready for your language. Turn on Dictation in System Settings → Keyboard so macOS downloads it, then try again.",
                ));
            }
            if !recognizer.isAvailable() {
                return Err(SpeechError::new("unavailable", "Speech recognition isn't available right now. Try again in a moment."));
            }
            recognizer.setQueue(&NSOperationQueue::mainQueue());

            let request = SFSpeechAudioBufferRecognitionRequest::new();
            request.setShouldReportPartialResults(true);
            request.setRequiresOnDeviceRecognition(true);
            request.setAddsPunctuation(true);

            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let engine = AVAudioEngine::new();
            let input = engine.inputNode();
            let format = input.outputFormatForBus(0);
            // No input device (or it's busy): AVFoundation would throw on the tap below.
            if format.sampleRate() <= 0.0 || format.channelCount() == 0 {
                return Err(SpeechError::new("failed", "No microphone found. Connect one, or pick an input in System Settings → Sound."));
            }

            // Audio thread: feed the recognizer and report a mic level for the UI.
            let tap = {
                let (request, app, owner) = (request.clone(), app.clone(), owner.clone());
                RcBlock::new(move |buf: NonNull<AVAudioPCMBuffer>, _when: NonNull<AVAudioTime>| {
                    let buf = buf.as_ref();
                    request.appendAudioPCMBuffer(buf);
                    let data = buf.floatChannelData();
                    if !data.is_null() {
                        let samples = std::slice::from_raw_parts((*data).as_ptr(), buf.frameLength() as usize);
                        emit(&app, id, &owner, "level", String::new(), level(samples));
                    }
                })
            };
            // 4096 frames ≈ 85 ms at 48 kHz: often enough for a lively meter, few events.
            input.installTapOnBus_bufferSize_format_block(0, 4096, Some(&format), RcBlock::as_ptr(&tap));

            // Main queue (set above): partial and final transcripts.
            let handler = {
                let (app, owner) = (app.clone(), owner.clone());
                RcBlock::new(move |result: *mut SFSpeechRecognitionResult, error: *mut NSError| {
                    if CANCELLED.load(Ordering::Relaxed) == id {
                        return;
                    }
                    let text = result.as_ref().map(|r| r.bestTranscription().formattedString().to_string());
                    let is_final = result.as_ref().is_some_and(|r| r.isFinal());
                    if let Some(e) = error.as_ref() {
                        finish_on_main(id);
                        if is_quiet_error(&e.domain().to_string(), e.code()) {
                            emit(&app, id, &owner, "final", text.unwrap_or_default(), 0.0);
                        } else {
                            emit(&app, id, &owner, "error", ns_error_text(e), 0.0);
                        }
                        return;
                    }
                    if is_final {
                        finish_on_main(id);
                        emit(&app, id, &owner, "final", text.unwrap_or_default(), 0.0);
                    } else if let Some(t) = text {
                        emit(&app, id, &owner, "partial", t, 0.0);
                    }
                })
            };
            let task = recognizer.recognitionTaskWithRequest_resultHandler(&request, &handler);

            engine.prepare();
            if let Err(e) = engine.startAndReturnError() {
                task.cancel();
                input.removeTapOnBus(0);
                return Err(SpeechError::new("failed", format!("Couldn't start the microphone: {}", ns_error_text(&e))));
            }
            SESSION.with(|s| *s.borrow_mut() = Some(Session { id, owner, engine, request, task, _recognizer: recognizer }));
            Ok(id)
        }
    }

    /// The session ended on its own (final result or error): release the microphone.
    fn finish_on_main(id: u32) {
        SESSION.with(|cell| {
            let mut slot = cell.borrow_mut();
            if slot.as_ref().is_some_and(|s| s.id == id)
                && let Some(s) = slot.take()
            {
                teardown(&s);
            }
        });
    }

    /// The user is done talking: stop the mic and let the recognizer deliver its final result.
    pub fn stop_on_main() {
        SESSION.with(|cell| {
            if let Some(s) = cell.borrow().as_ref() {
                teardown(s);
                // SAFETY: live request of the running session (main thread).
                unsafe { s.request.endAudio() };
            }
        });
    }

    /// Throw the session away without a result.
    pub fn cancel_on_main<R: Runtime>(app: &AppHandle<R>) {
        let old = SESSION.with(|cell| cell.borrow_mut().take());
        if let Some(s) = old {
            CANCELLED.store(s.id, Ordering::Relaxed);
            teardown(&s);
            // SAFETY: live task of the old session (main thread).
            unsafe { s.task.cancel() };
            emit(app, s.id, &s.owner, "stopped", String::new(), 0.0);
        }
    }
}

/* ---------------- SpeechAnalyzer engine (Swift) ---------------- */

/// Map a Swift callback kind to the UI event kind. 4 (ready) is internal.
pub fn analyzer_kind(kind: i32) -> Option<&'static str> {
    Some(match kind {
        0 => "partial",
        1 => "final",
        2 => "level",
        3 => "error",
        5 => "preparing",
        _ => return None,
    })
}

/// Swift errors come as "code|message".
pub fn analyzer_error(text: &str) -> SpeechError {
    let (code, message) = text.split_once('|').unwrap_or(("failed", text));
    let code = match code {
        "mic-denied" => "mic-denied",
        "no-on-device" => "no-on-device",
        "unavailable" => "unavailable",
        _ => "failed",
    };
    SpeechError::new(code, message)
}

#[cfg(target_os = "macos")]
mod analyzer {
    use super::{SpeechError, SpeechEvent, analyzer_error, analyzer_kind};
    use std::ffi::{CStr, c_char};
    use std::sync::Mutex;
    use std::sync::mpsc::Sender;

    unsafe extern "C" {
        fn glint_sa_supported() -> bool;
        fn glint_sa_start(cb: extern "C" fn(i32, *const c_char, f32));
        fn glint_sa_stop();
        fn glint_sa_cancel();
    }

    /// Where the running session's events go.
    pub struct Sink {
        pub session: u32,
        pub owner: String,
        pub emit: Box<dyn Fn(SpeechEvent) + Send>,
        /// Until the mic is live: start() waits on this.
        pub ready: Option<Sender<Result<(), SpeechError>>>,
    }

    pub static SINK: Mutex<Option<Sink>> = Mutex::new(None);

    pub fn supported() -> bool {
        // SAFETY: no arguments; checks the OS version and the transcriber.
        unsafe { glint_sa_supported() }
    }

    extern "C" fn on_event(kind: i32, text: *const c_char, level: f32) {
        // SAFETY: Swift passes a NUL-terminated string valid for this call (or null).
        let text = if text.is_null() { String::new() } else { unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned() };
        let Ok(mut guard) = SINK.lock() else { return };
        let Some(sink) = guard.as_mut() else { return };
        if kind == 4 {
            if let Some(tx) = sink.ready.take() {
                tx.send(Ok(())).ok();
            }
            return;
        }
        if kind == 3
            && let Some(tx) = sink.ready.take()
        {
            // Failed before the mic went live: start() reports it.
            tx.send(Err(analyzer_error(&text))).ok();
            *guard = None;
            return;
        }
        let Some(k) = analyzer_kind(kind) else { return };
        let message = if kind == 3 { analyzer_error(&text).message } else { text };
        (sink.emit)(SpeechEvent { session: sink.session, owner: sink.owner.clone(), kind: k, text: message, level });
        if kind == 1 || kind == 3 {
            *guard = None;
        }
    }

    pub fn start(sink: Sink) {
        if let Ok(mut g) = SINK.lock() {
            *g = Some(sink);
        }
        // SAFETY: `on_event` matches the C callback type and lives for the whole program.
        unsafe { glint_sa_start(on_event) };
    }

    /// True when a session was running.
    pub fn stop() -> bool {
        let (running, live) = SINK.lock().map(|g| (g.is_some(), g.as_ref().is_some_and(|s| s.ready.is_none()))).unwrap_or((false, false));
        if running && !live {
            // Still starting (permission prompt, model download): nothing to transcribe yet.
            return cancel();
        }
        if running {
            // SAFETY: plain call; Swift ignores it when idle.
            unsafe { glint_sa_stop() };
        }
        running
    }

    /// Cancel the running session; its owner gets `stopped`. True when one was running.
    pub fn cancel() -> bool {
        let old = SINK.lock().ok().and_then(|mut g| g.take());
        // SAFETY: plain call; Swift ignores it when idle.
        unsafe { glint_sa_cancel() };
        match old {
            Some(s) => {
                if let Some(tx) = s.ready {
                    tx.send(Err(SpeechError::new("failed", "Cancelled."))).ok();
                }
                (s.emit)(SpeechEvent { session: s.session, owner: s.owner, kind: "stopped", text: String::new(), level: 0.0 });
                true
            }
            None => false,
        }
    }
}

#[cfg(target_os = "macos")]
static NEXT_SESSION: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1_000_000);

/* ---------------- public API (any thread) ---------------- */

/// Ask for permissions (first use), then start listening for `owner`'s window. Blocks: call from a worker thread.
pub fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>, owner: String) -> Result<u32, SpeechError> {
    #[cfg(target_os = "macos")]
    {
        imp::ensure_mic_permission()?;
        // Only one session across both engines.
        analyzer::cancel();
        if analyzer::supported() {
            {
                let h = app.clone();
                app.run_on_main_thread(move || imp::cancel_on_main(&h)).ok();
            }
            let session = NEXT_SESSION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let (tx, rx) = std::sync::mpsc::channel();
            let handle = app.clone();
            analyzer::start(analyzer::Sink {
                session,
                owner,
                emit: Box::new(move |e| {
                    use tauri::Emitter;
                    handle.emit(EVENT, e).ok();
                }),
                ready: Some(tx),
            });
            // The first use of a language downloads its model, which can take a while.
            return match rx.recv_timeout(std::time::Duration::from_secs(600)) {
                Ok(Ok(())) => Ok(session),
                Ok(Err(e)) => Err(e),
                Err(_) => {
                    analyzer::cancel();
                    Err(SpeechError::new("failed", "The microphone didn't start in time."))
                }
            };
        }
        imp::ensure_speech_permission()?;
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            tx.send(imp::start_on_main(handle, owner)).ok();
        })
        .map_err(|e| SpeechError::new("failed", e.to_string()))?;
        rx.recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| SpeechError::new("failed", "The microphone didn't start in time."))?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, owner);
        Err(SpeechError::new("unavailable", "Speech to text needs macOS."))
    }
}

/// Stop listening; the final transcript arrives as a `final` event.
pub fn stop<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(target_os = "macos")]
    if !analyzer::stop() {
        app.run_on_main_thread(imp::stop_on_main).ok();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Stop listening and discard the transcript (the owner gets `stopped`).
pub fn cancel<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(target_os = "macos")]
    if !analyzer::cancel() {
        let handle = app.clone();
        app.run_on_main_thread(move || imp::cancel_on_main(&handle)).ok();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn level_maps_silence_and_loud() {
        assert_eq!(level(&[]), 0.0);
        assert_eq!(level(&[0.0; 64]), 0.0);
        assert!((level(&[1.0; 64]) - 1.0).abs() < 1e-6);
        let mid = level(&[0.05; 64]);
        assert!(mid > 0.3 && mid < 0.8, "{mid}");
    }

    #[test]
    fn analyzer_events_map() {
        assert_eq!(analyzer_kind(0), Some("partial"));
        assert_eq!(analyzer_kind(5), Some("preparing"));
        assert_eq!(analyzer_kind(4), None);
        assert_eq!(analyzer_error("no-on-device|Get the model"), SpeechError::new("no-on-device", "Get the model"));
        assert_eq!(analyzer_error("weird|x").code, "failed");
        assert_eq!(analyzer_error("plain text").message, "plain text");
    }

    #[test]
    fn quiet_errors() {
        assert!(is_quiet_error("kAFAssistantErrorDomain", 1110));
        assert!(is_quiet_error("kLSRErrorDomain", 301));
        assert!(!is_quiet_error("kAFAssistantErrorDomain", 1700));
        assert!(!is_quiet_error("NSOSStatusErrorDomain", 1110));
    }
}
