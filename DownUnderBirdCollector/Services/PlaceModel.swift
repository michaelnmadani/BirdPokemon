import Foundation

/// How likely each field-guide bird is at a place in a week of the year: the
/// place model that comes with BirdNET, on its own. Photo ID weighs its
/// suggestions by it (sound ID loads its own with the sound model).
/// Mirrors `placeChances` in `web/src/js/soundid.js`.
actor PlaceModel {
    static var isAvailable: Bool {
        Bundle.main.url(forResource: SoundIdentifier.placesName, withExtension: "tflite") != nil
            && Bundle.main.url(forResource: SoundIdentifier.labelsName, withExtension: "txt") != nil
    }

    private let interpreter: TFLiteInterpreter
    private let codes: [String?]

    /// Loads the model (10 MB); call off the main thread.
    init(species: [Species], bundle: Bundle = .main) throws {
        guard let modelURL = bundle.url(forResource: SoundIdentifier.placesName, withExtension: "tflite"),
              let labelsURL = bundle.url(forResource: SoundIdentifier.labelsName, withExtension: "txt") else {
            throw SoundIdentifier.SoundIDError.notBundled
        }
        let labels = SoundIDCore.parseLabels(try String(contentsOf: labelsURL, encoding: .utf8))
        codes = SoundIDCore.mapLabels(labels, to: species)
        interpreter = try TFLiteInterpreter(modelPath: modelURL.path, outputCount: labels.count)
    }

    /// The chance (0...1) of each bird the model covers being at a place on a
    /// date, by species code.
    func chances(latitude: Double, longitude: Double, date: Date) throws -> [String: Double] {
        let output = try interpreter.run([Float(latitude), Float(longitude), Float(SoundIDCore.week48(date))])
        var byCode: [String: Double] = [:]
        for (code, chance) in zip(codes, output) {
            guard let code else { continue }
            byCode[code] = max(byCode[code] ?? 0, Double(chance))
        }
        return byCode
    }
}
