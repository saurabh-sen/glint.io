// Speech to text with Apple's SpeechAnalyzer + SpeechTranscriber (macOS 26+), on device.
// Compiled into a static library by build.rs and driven from Rust (src/speech.rs) through the C functions below.
// Everything reaches Rust through one callback: (kind, text, level).
//   kind 0 partial (all text so far) · 1 final · 2 mic level · 3 error ("code|message") · 4 ready (mic is live)
//   · 5 preparing (e.g. downloading the language model; text says what)

import AVFAudio
import Foundation
import Speech

public typealias GlintSpeechCallback = @convention(c) (Int32, UnsafePointer<CChar>?, Float) -> Void

private func send(_ cb: GlintSpeechCallback, _ kind: Int32, _ text: String = "", _ level: Float = 0) {
    text.withCString { cb(kind, $0, level) }
}

/// SpeechAnalyzer is usable here: macOS 26+ and the transcriber exists on this Mac.
@_cdecl("glint_sa_supported")
public func glintSaSupported() -> Bool {
    if #available(macOS 26, *) { return SpeechTranscriber.isAvailable }
    return false
}

@_cdecl("glint_sa_start")
public func glintSaStart(_ cb: GlintSpeechCallback) {
    if #available(macOS 26, *) { Dictation.shared.start(cb) } else { send(cb, 3, "unavailable|SpeechAnalyzer needs macOS 26.") }
}

/// Done talking: stop the mic, finish the transcript (a `final` follows).
@_cdecl("glint_sa_stop")
public func glintSaStop() {
    if #available(macOS 26, *) { Dictation.shared.stop() }
}

/// Throw the session away; nothing more is sent for it.
@_cdecl("glint_sa_cancel")
public func glintSaCancel() {
    if #available(macOS 26, *) { Dictation.shared.cancel() }
}

/// Mic level 0..1 from a buffer's RMS (-50 dB → 0, 0 dB → 1). Same scale as the Rust fallback.
private func meter(_ buf: AVAudioPCMBuffer) -> Float {
    guard let ch = buf.floatChannelData, buf.frameLength > 0 else { return 0 }
    let n = Int(buf.frameLength)
    var sum: Float = 0
    for i in 0..<n { sum += ch[0][i] * ch[0][i] }
    let db = 20 * log10(max(sqrt(sum / Float(n)), 1e-6))
    return min(max((db + 50) / 50, 0), 1)
}

private struct Failure: Error {
    let code: String
    let message: String
}

@available(macOS 26, *)
final class Dictation: @unchecked Sendable {
    static let shared = Dictation()

    private let lock = NSLock()
    /// Bumped by every start and cancel; a run whose generation is old stops sending.
    private var generation = 0
    private var engine: AVAudioEngine?
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzer: SpeechAnalyzer?

    private func alive(_ g: Int) -> Bool { lock.withLock { generation == g } }

    func start(_ cb: @escaping GlintSpeechCallback) {
        let g: Int = lock.withLock {
            generation += 1
            return generation
        }
        teardown(finish: false)
        Task.detached { await self.run(g, cb) }
    }

    func stop() {
        let a = teardown(finish: true)
        Task.detached { try? await a?.finalizeAndFinishThroughEndOfInput() }
    }

    func cancel() {
        lock.withLock { generation += 1 }
        let a = teardown(finish: true)
        Task.detached { await a?.cancelAndFinishNow() }
    }

    /// Stop the mic and end the audio input. Returns the analyzer so the caller can finish or cancel it.
    @discardableResult
    private func teardown(finish: Bool) -> SpeechAnalyzer? {
        let (e, i, a) = lock.withLock { () -> (AVAudioEngine?, AsyncStream<AnalyzerInput>.Continuation?, SpeechAnalyzer?) in
            defer { engine = nil; input = nil; analyzer = nil }
            return (engine, input, analyzer)
        }
        e?.stop()
        e?.inputNode.removeTap(onBus: 0)
        if finish { i?.finish() }
        return a
    }

    private func run(_ g: Int, _ cb: GlintSpeechCallback) async {
        do {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current) else {
                throw Failure(code: "unavailable", message: "On-device transcription doesn't support your Mac's language yet.")
            }
            let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            // First use of a language: macOS downloads its model once.
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                send(cb, 5, "Downloading the speech model (once)…")
                try await request.downloadAndInstall()
            }
            guard alive(g) else { return }

            let engine = AVAudioEngine()
            let node = engine.inputNode
            let micFormat = node.outputFormat(forBus: 0)
            guard micFormat.sampleRate > 0, micFormat.channelCount > 0 else {
                throw Failure(code: "failed", message: "No microphone found. Connect one, or pick an input in System Settings → Sound.")
            }
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: micFormat),
                  let converter = AVAudioConverter(from: micFormat, to: format)
            else {
                throw Failure(code: "failed", message: "The microphone's audio format isn't supported.")
            }
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            try await analyzer.prepareToAnalyze(in: format)
            let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()

            // Audio thread: meter + convert to the analyzer's format.
            node.installTap(onBus: 0, bufferSize: 4096, format: micFormat) { buf, _ in
                send(cb, 2, "", meter(buf))
                let cap = AVAudioFrameCount(Double(buf.frameLength) * format.sampleRate / micFormat.sampleRate) + 16
                guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: cap) else { return }
                var fed = false
                var err: NSError?
                converter.convert(to: out, error: &err) { _, status in
                    if fed {
                        status.pointee = .noDataNow
                        return nil
                    }
                    fed = true
                    status.pointee = .haveData
                    return buf
                }
                if err == nil, out.frameLength > 0 { input.yield(AnalyzerInput(buffer: out)) }
            }
            engine.prepare()
            try engine.start()
            try await analyzer.start(inputSequence: stream)

            let live: Bool = lock.withLock {
                guard generation == g else { return false }
                self.engine = engine
                self.input = input
                self.analyzer = analyzer
                return true
            }
            guard live else {
                engine.stop()
                node.removeTap(onBus: 0)
                input.finish()
                await analyzer.cancelAndFinishNow()
                return
            }
            send(cb, 4)

            // Finalized segments add up; the volatile (still changing) tail is shown after them.
            var done = ""
            for try await result in transcriber.results {
                guard alive(g) else { return }
                let text = String(result.text.characters)
                if result.isFinal {
                    done = join(done, text)
                    send(cb, 0, done)
                } else {
                    send(cb, 0, join(done, text))
                }
            }
            if alive(g) { send(cb, 1, done.trimmingCharacters(in: .whitespacesAndNewlines)) }
        } catch let f as Failure {
            if alive(g) { send(cb, 3, "\(f.code)|\(f.message)") }
            teardown(finish: true)
        } catch {
            if alive(g) { send(cb, 3, "failed|\(error.localizedDescription)") }
            teardown(finish: true)
        }
    }

    private func join(_ a: String, _ b: String) -> String {
        if a.isEmpty { return b }
        if b.isEmpty || b.first!.isWhitespace || a.last!.isWhitespace { return a + b }
        return a + " " + b
    }
}
