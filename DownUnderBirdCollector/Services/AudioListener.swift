import Foundation
import AVFoundation

/// Taps the microphone and hands over the last 3 seconds of audio every 1.5 s,
/// resampled to 32 kHz mono, for BirdNET. Windows that arrive while the previous one is
/// still being classified are skipped rather than queued.
final class AudioListener {
    enum ListenerError: LocalizedError {
        case permissionDenied
        case noInput

        var errorDescription: String? {
            switch self {
            case .permissionDenied: return "Microphone access is off. Allow it in Settings to identify birds by sound."
            case .noInput: return "No microphone is available."
            }
        }
    }

    private let engine = AVAudioEngine()
    private let queue = DispatchQueue(label: "AudioListener")
    private var pending: [Float] = []
    private var elapsed = 0.0
    private var busy = false
    /// Loudness of the sound coming in, 0…1, on the main thread. Quiet rooms
    /// read near 0; a bird close by, over a half. `silent`: the microphone is
    /// giving nothing at all, as when another app has hold of it.
    var onLevel: (@MainActor (_ level: Double, _ silent: Bool) -> Void)?
    /// The system took the microphone away, as for a call or Siri. No sound
    /// comes after this; `start` has to be called again.
    var onStop: (@MainActor () -> Void)?
    private var observers: [NSObjectProtocol] = []

    /// `onWindow(samples, startSeconds)` runs off the main thread.
    func start(onWindow: @escaping ([Float], Double) async -> Void) async throws {
        guard await AVAudioApplication.requestRecordPermission() else { throw ListenerError.permissionDenied }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true)

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw ListenerError.noInput }
        let rate = format.sampleRate
        let needed = Int(Double(SoundIDCore.window) / SoundIDCore.sampleRate * rate)
        let hop = Int(Double(SoundIDCore.hop) / SoundIDCore.sampleRate * rate)

        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            guard let self, let channel = buffer.floatChannelData?[0] else { return }
            let samples = Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
            self.queue.async { self.append(samples, needed: needed, hop: hop, rate: rate, onWindow: onWindow) }
        }
        engine.prepare()
        try engine.start()

        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                if type == AVAudioSession.InterruptionType.began.rawValue { self?.reportStop() }
            },
            // Another microphone was plugged in, say. The engine only stops for some of these changes.
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                if let self, !self.engine.isRunning { self.reportStop() }
            },
        ]
    }

    private func reportStop() {
        guard let onStop else { return }
        Task { @MainActor in onStop() }
    }

    func stop() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        queue.async {
            self.pending = []
            self.elapsed = 0
        }
    }

    // Runs on `queue`.
    private func append(_ samples: [Float], needed: Int, hop: Int, rate: Double,
                        onWindow: @escaping ([Float], Double) async -> Void) {
        pending.append(contentsOf: samples)
        if let onLevel, !samples.isEmpty {
            let power = samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(samples.count)
            // -60 dB…-10 dB across the meter
            let level = min(max((10 * log10(Double(power) + 1e-12) + 60) / 50, 0), 1)
            let silent = power < 1e-11 // even a quiet room has some noise
            Task { @MainActor in onLevel(level, silent) }
        }
        guard pending.count >= needed else { return }
        let chunk = Array(pending.prefix(needed))
        pending.removeFirst(hop)
        let startAt = elapsed
        elapsed += Double(SoundIDCore.hop) / SoundIDCore.sampleRate
        guard !busy else { return }
        busy = true
        Task.detached(priority: .userInitiated) {
            await onWindow(SoundIDCore.resample(chunk, from: rate), startAt)
            self.queue.async { self.busy = false }
        }
    }
}
