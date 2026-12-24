import Foundation
import AVFoundation
import TensorFlowLiteC

/// BirdNET+ V3.0 sound identification, on device with TensorFlow Lite.
///
/// The model and labels are bundled when `scripts/birdnet/fetch-model.sh` has
/// been run before generating the project (CI always does). BirdNET: the
/// BirdNET Team, Cornell Lab of Ornithology & Chemnitz University of
/// Technology — models licensed Apache-2.0.
actor SoundIdentifier {
    enum SoundIDError: LocalizedError {
        case notBundled
        case modelFailed(String)
        case tooLong

        var errorDescription: String? {
            switch self {
            case .notBundled: return "Sound identification isn't included in this build."
            case .modelFailed(let step): return "The BirdNET model couldn't run (\(step))."
            case .tooLong: return "Recordings longer than 10 minutes aren't supported."
            }
        }
    }

    static let modelName = "BirdNET_V3.0"
    static let labelsName = "BirdNET_V3.0_Labels"
    /// How likely each bird is at a latitude, longitude and week of the year.
    static let placesName = "BirdNET_Geomodel_V4.0"
    static let maxFileSeconds = 10.0 * 60

    static var isAvailable: Bool {
        Bundle.main.url(forResource: modelName, withExtension: "tflite") != nil
            && Bundle.main.url(forResource: labelsName, withExtension: "txt") != nil
    }

    nonisolated let labels: [SoundLabel]
    /// Field-guide species code for each class (nil if not in the guide).
    nonisolated let codes: [String?]
    private let twins: [(extra: Int, first: Int)]
    private let interpreter: TFLiteInterpreter
    private let places: TFLiteInterpreter?

    /// Loads the model (about a second); call off the main thread.
    init(species: [Species], bundle: Bundle = .main) throws {
        guard let modelURL = bundle.url(forResource: Self.modelName, withExtension: "tflite"),
              let labelsURL = bundle.url(forResource: Self.labelsName, withExtension: "txt") else {
            throw SoundIDError.notBundled
        }
        let labels = SoundIDCore.parseLabels(try String(contentsOf: labelsURL, encoding: .utf8))
        self.labels = labels
        let codes = SoundIDCore.mapLabels(labels, to: species)
        self.codes = codes
        self.twins = SoundIDCore.findTwins(codes)
        self.interpreter = try TFLiteInterpreter(modelPath: modelURL.path, inputShape: [1, Int32(SoundIDCore.window)])
        self.places = bundle.url(forResource: Self.placesName, withExtension: "tflite").flatMap {
            try? TFLiteInterpreter(modelPath: $0.path)
        }
    }

    /// Each class's chance (0...1) of being at a place in a week (1...48), or
    /// nil if the place model isn't in this build. Classes that model doesn't
    /// know count as likely (1).
    func chances(latitude: Double, longitude: Double, week: Int) throws -> [Float]? {
        guard let all = try places?.run([Float(latitude), Float(longitude), Float(week)]) else { return nil }
        var chances = labels.map { label -> Float in
            guard let place = label.place, all.indices.contains(place) else { return 1 }
            return all[place]
        }
        SoundIDCore.mergeTwins(&chances, twins, empty: 1)
        return chances
    }

    /// One 3-second, 32 kHz mono window → logits, one per class.
    func classify(_ samples: [Float]) throws -> [Float] {
        // On pure digital silence BirdNET guesses at a few birds.
        if SoundIDCore.isSilent(samples) { return [Float](repeating: -.infinity, count: labels.count) }
        var logits = SoundIDCore.toLogits(try interpreter.run(samples))
        guard logits.count == labels.count else { throw SoundIDError.modelFailed("output size") }
        SoundIDCore.mergeTwins(&logits, twins, empty: -.infinity)
        return logits
    }

    /// Decode an audio file to 32 kHz mono. Core Audio reads WAV, AIFF, MP3,
    /// M4A/AAC, CAF and FLAC; AMR voice recordings (raw .amr, or inside .3gp)
    /// go through `AMRDecoder` since iOS can't decode them. `sourceRate` is the
    /// recording's own rate — 8 or 16 kHz for AMR.
    static func decode(url: URL) throws -> (samples: [Float], sourceRate: Double) {
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        if let amr = AMRDecoder.amrFile(from: data) {
            let (samples, rate) = try AMRDecoder.decode(amr)
            guard Double(samples.count) / rate <= maxFileSeconds else { throw SoundIDError.tooLong }
            return (SoundIDCore.resample(samples, from: rate), rate)
        }
        let file = try AVAudioFile(forReading: url)
        let format = file.processingFormat // deinterleaved Float32
        guard Double(file.length) / format.sampleRate <= maxFileSeconds else { throw SoundIDError.tooLong }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(file.length)) else {
            throw SoundIDError.modelFailed("audio buffer")
        }
        try file.read(into: buffer)
        guard let data = buffer.floatChannelData else { throw SoundIDError.modelFailed("audio format") }
        let frames = Int(buffer.frameLength)
        let channels = (0..<Int(format.channelCount)).map { Array(UnsafeBufferPointer(start: data[$0], count: frames)) }
        return (SoundIDCore.resample(SoundIDCore.mixToMono(channels), from: format.sampleRate), format.sampleRate)
    }
}

/// Minimal wrapper over the TensorFlow Lite C API for a model with one float
/// input, whose first output is wanted. Not thread-safe: `SoundIdentifier` serialises use.
final class TFLiteInterpreter {
    private let model: OpaquePointer
    private let options: OpaquePointer
    private let interpreter: OpaquePointer

    /// `inputShape` is for models that leave the size of their input open.
    init(modelPath: String, inputShape: [Int32]? = nil, threads: Int32 = 2) throws {
        guard let model = TfLiteModelCreateFromFile(modelPath) else {
            throw SoundIdentifier.SoundIDError.modelFailed("load")
        }
        guard let options = TfLiteInterpreterOptionsCreate() else {
            TfLiteModelDelete(model)
            throw SoundIdentifier.SoundIDError.modelFailed("options")
        }
        TfLiteInterpreterOptionsSetNumThreads(options, threads)
        guard let interpreter = TfLiteInterpreterCreate(model, options) else {
            TfLiteInterpreterOptionsDelete(options)
            TfLiteModelDelete(model)
            throw SoundIdentifier.SoundIDError.modelFailed("interpreter")
        }
        self.model = model
        self.options = options
        self.interpreter = interpreter
        if let inputShape {
            guard TfLiteInterpreterResizeInputTensor(interpreter, 0, inputShape, Int32(inputShape.count)) == kTfLiteOk else {
                throw SoundIdentifier.SoundIDError.modelFailed("resize")
            }
        }
        guard TfLiteInterpreterAllocateTensors(interpreter) == kTfLiteOk else {
            throw SoundIdentifier.SoundIDError.modelFailed("allocate")
        }
    }

    deinit {
        TfLiteInterpreterDelete(interpreter)
        TfLiteInterpreterOptionsDelete(options)
        TfLiteModelDelete(model)
    }

    func run(_ input: [Float]) throws -> [Float] {
        guard let inputTensor = TfLiteInterpreterGetInputTensor(interpreter, 0),
              TfLiteTensorByteSize(inputTensor) == input.count * MemoryLayout<Float>.stride else {
            throw SoundIdentifier.SoundIDError.modelFailed("input size")
        }
        let copied = input.withUnsafeBytes { TfLiteTensorCopyFromBuffer(inputTensor, $0.baseAddress, $0.count) }
        guard copied == kTfLiteOk else { throw SoundIdentifier.SoundIDError.modelFailed("input") }
        guard TfLiteInterpreterInvoke(interpreter) == kTfLiteOk else {
            throw SoundIdentifier.SoundIDError.modelFailed("invoke")
        }
        guard let outputTensor = TfLiteInterpreterGetOutputTensor(interpreter, 0),
              TfLiteTensorType(outputTensor) == kTfLiteFloat32 else {
            throw SoundIdentifier.SoundIDError.modelFailed("output")
        }
        var output = [Float](repeating: 0, count: Int(TfLiteTensorByteSize(outputTensor)) / MemoryLayout<Float>.stride)
        let status = output.withUnsafeMutableBytes { TfLiteTensorCopyToBuffer(outputTensor, $0.baseAddress, $0.count) }
        guard status == kTfLiteOk else { throw SoundIdentifier.SoundIDError.modelFailed("output") }
        return output
    }

    /// For quantized (uint8) models: raw input bytes in, raw output bytes out.
    func run(bytes input: [UInt8]) throws -> [UInt8] {
        guard let inputTensor = TfLiteInterpreterGetInputTensor(interpreter, 0),
              TfLiteTensorByteSize(inputTensor) == input.count else {
            throw SoundIdentifier.SoundIDError.modelFailed("input size")
        }
        let copied = input.withUnsafeBytes { TfLiteTensorCopyFromBuffer(inputTensor, $0.baseAddress, $0.count) }
        guard copied == kTfLiteOk else { throw SoundIdentifier.SoundIDError.modelFailed("input") }
        guard TfLiteInterpreterInvoke(interpreter) == kTfLiteOk else {
            throw SoundIdentifier.SoundIDError.modelFailed("invoke")
        }
        guard let outputTensor = TfLiteInterpreterGetOutputTensor(interpreter, 0) else {
            throw SoundIdentifier.SoundIDError.modelFailed("output")
        }
        var output = [UInt8](repeating: 0, count: Int(TfLiteTensorByteSize(outputTensor)))
        let status = output.withUnsafeMutableBytes { TfLiteTensorCopyToBuffer(outputTensor, $0.baseAddress, $0.count) }
        guard status == kTfLiteOk else { throw SoundIdentifier.SoundIDError.modelFailed("output") }
        return output
    }
}
