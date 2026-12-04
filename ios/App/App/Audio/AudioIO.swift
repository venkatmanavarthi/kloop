import AVFoundation
import Foundation

// The microphone and the interviewer's voice.

/// Opens the microphone, reports the input level, and records into one file at a time: each chunk of an
/// answer is a complete AAC file a transcription provider can decode on its own.
final class Microphone {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var file: AVAudioFile?
    private var fileURL: URL?
    private(set) var running = false

    /// Peak level of each buffer, 0 to 1, delivered on the main queue.
    var onLevel: ((Double) -> Void)?

    static func requestPermission() async -> Bool {
        await withCheckedContinuation { continuation in
            AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
        }
    }

    func start() throws {
        guard !running else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP, .allowBluetoothHFP])
        try session.setActive(true)
        let input = engine.inputNode
        // Echo cancellation, so the interviewer's own voice from the speaker isn't heard as an answer.
        try? input.setVoiceProcessingEnabled(true)
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw AppError("No microphone is available.") }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            self?.handle(buffer)
        }
        engine.prepare()
        try engine.start()
        running = true
    }

    func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        _ = finishChunk()
        running = false
    }

    private func handle(_ buffer: AVAudioPCMBuffer) {
        var peak: Float = 0
        if let channels = buffer.floatChannelData {
            let samples = channels[0]
            for i in 0..<Int(buffer.frameLength) { peak = max(peak, abs(samples[i])) }
        }
        lock.lock()
        try? file?.write(from: buffer)
        lock.unlock()
        let level = Double(min(1, peak))
        DispatchQueue.main.async { self.onLevel?(level) }
    }

    /// Starts recording a new chunk; the previous one, if any, is finished and returned.
    @discardableResult
    func startChunk() -> URL? {
        let format = engine.inputNode.outputFormat(forBus: 0)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("answer-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: format.sampleRate,
            AVNumberOfChannelsKey: format.channelCount,
            AVEncoderBitRateKey: 64000,
        ]
        let next = try? AVAudioFile(forWriting: url, settings: settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
        lock.lock()
        let previous = fileURL
        file = next
        fileURL = next == nil ? nil : url
        lock.unlock()
        return previous
    }

    /// Finishes the chunk being recorded (dropping the file closes it) and returns where it is.
    func finishChunk() -> URL? {
        lock.lock()
        let url = fileURL
        file = nil
        fileURL = nil
        lock.unlock()
        return url
    }
}

/// Plays the interviewer's voice: a provider's audio clip, or the device's own voice.
@MainActor
final class Voice: NSObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    private var player: AVAudioPlayer?
    private var playing: CheckedContinuation<Void, Never>?
    private let synthesizer = AVSpeechSynthesizer()
    private var speaking: CheckedContinuation<Void, Never>?
    private var utterance: AVSpeechUtterance?

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func play(_ clip: AudioClip) async {
        stopClip()
        guard let player = try? AVAudioPlayer(data: clip.data) else { return }
        self.player = player
        player.delegate = self
        await withCheckedContinuation { continuation in
            playing = continuation
            if !player.play() { finishClip() }
        }
    }

    func speakWithSystemVoice(_ text: String) async {
        await withCheckedContinuation { continuation in
            speaking?.resume()
            speaking = continuation
            let next = AVSpeechUtterance(string: text)
            next.voice = AVSpeechSynthesisVoice(language: Locale.preferredLanguages.first ?? "en-US")
            utterance = next
            synthesizer.speak(next)
        }
    }

    func stop() {
        stopClip()
        synthesizer.stopSpeaking(at: .immediate)
        utterance = nil
        speaking?.resume()
        speaking = nil
    }

    private func stopClip() {
        player?.stop()
        finishClip()
    }

    private func finishClip() {
        player = nil
        playing?.resume()
        playing = nil
    }

    // A late callback from a clip or utterance that was already stopped must not end the next one.
    private func finished(_ finished: AVAudioPlayer) {
        if finished === player { finishClip() }
    }

    private func finished(_ finished: AVSpeechUtterance) {
        guard finished === utterance else { return }
        utterance = nil
        speaking?.resume()
        speaking = nil
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.finished(player) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor in self.finished(player) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished(utterance) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished(utterance) }
    }
}
