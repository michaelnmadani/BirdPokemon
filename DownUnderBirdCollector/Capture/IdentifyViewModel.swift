import Foundation
import UIKit
import CoreLocation

@MainActor
final class IdentifyViewModel: ObservableObject {
    enum State: Equatable {
        case idle
        case classifying
        /// No model bundled for this region: the user picks the species.
        case noModel
        case done(PredictionDecision)
        case failed(message: String)
    }

    @Published private(set) var state: State = .idle
    @Published private(set) var predictions: [Prediction] = []
    /// The photo identifier's best guess wasn't a field-guide bird, so it may
    /// not know this one: suggestions are shown as "possible matches".
    @Published private(set) var unsure = false
    /// The suggestions were weighed by where and when the photo was taken.
    @Published private(set) var byPlace = false

    private let classifier = MLClassifier()
    /// The bundled iNaturalist bird model, loaded once.
    private static var photoIdentifier: PhotoIdentifier?
    /// BirdNET's place model, loaded once, the first time a photo has a place.
    private static var placeModel: PlaceModel?

    /// The model's best guess, recorded on the sighting so we can measure
    /// how often people override it.
    var topPrediction: Prediction? { predictions.first }

    var canIdentify: Bool { state != .noModel }

    /// `whereNow` gives the phone's place, for a photo that doesn't carry its own
    /// (one just taken with the camera).
    func classify(_ photo: CapturedPhoto, region: Region, catalog: SpeciesCatalog,
                  whereNow: (() async -> CLLocationCoordinate2D?)? = nil) async {
        predictions = []
        unsure = false
        byPlace = false
        // A region-specific Core ML model (scripts/train-model) wins when bundled.
        guard MLClassifier.isModelAvailable(for: region) else {
            guard PhotoIdentifier.isAvailable else {
                state = .noModel
                return
            }
            await suggest(photo, species: catalog.species(in: region), catalog: catalog, whereNow: whereNow)
            return
        }
        state = .classifying
        do {
            let raw = try await classifier.classify(image: photo.image, region: region)
            let enriched = raw.map { prediction in
                guard let species = catalog.species(code: prediction.speciesCode) else { return prediction }
                return Prediction(speciesCode: species.ebirdCode, commonName: species.commonName, confidence: prediction.confidence)
            }
            predictions = Prediction.ranked(enriched)
            state = .done(PredictionDecision.decide(from: predictions))
        } catch {
            state = .failed(message: "Couldn't identify that photo: \(error.localizedDescription)")
        }
    }

    private func suggest(_ photo: CapturedPhoto, species: [Species], catalog: SpeciesCatalog,
                         whereNow: (() async -> CLLocationCoordinate2D?)?) async {
        state = .classifying
        do {
            let found = try await Self.suggestions(for: photo, species: species, catalog: catalog, whereNow: whereNow)
            byPlace = found.byPlace
            predictions = found.predictions
            unsure = found.unsure
            // Never claim a confident match when the model itself isn't sure.
            state = .done(unsure ? .ambiguous(top: predictions) : PredictionDecision.decide(from: predictions))
        } catch {
            state = .failed(message: "Couldn't identify that photo: \(error.localizedDescription)")
        }
    }

    /// What the bundled photo model suggests for a photo, best first.
    struct Suggestions {
        var predictions: [Prediction]
        var unsure: Bool
        var byPlace: Bool
    }

    /// Also used when importing several photos (`ImportViewModel`).
    static func suggestions(for photo: CapturedPhoto, species: [Species], catalog: SpeciesCatalog,
                            whereNow: (() async -> CLLocationCoordinate2D?)? = nil) async throws -> Suggestions {
        let identifier: PhotoIdentifier
        if let loaded = photoIdentifier {
            identifier = loaded
        } else {
            identifier = try await Task.detached(priority: .userInitiated) { try PhotoIdentifier(species: species) }.value
            photoIdentifier = identifier
        }
        var place = photo.coordinate
        if place == nil { place = await whereNow?() }
        let chances = await Self.chances(at: place, on: photo.takenAt ?? Date(), species: species)
        let result = try await identifier.identify(photo.image, chances: chances)
        let predictions = result.suggestions.compactMap { suggestion in
            catalog.species(code: suggestion.code).map {
                Prediction(speciesCode: $0.ebirdCode, commonName: $0.commonName, confidence: suggestion.confidence)
            }
        }
        return Suggestions(predictions: predictions, unsure: result.unsure, byPlace: chances != nil)
    }

    /// Each bird's chance of being at a place on a date, or nil when the place
    /// isn't known or the place model isn't in this build.
    private static func chances(at place: CLLocationCoordinate2D?, on date: Date, species: [Species]) async -> [String: Double]? {
        guard let place, PlaceModel.isAvailable else { return nil }
        do {
            let model: PlaceModel
            if let loaded = placeModel {
                model = loaded
            } else {
                model = try await Task.detached(priority: .userInitiated) { try PlaceModel(species: species) }.value
                placeModel = model
            }
            return try await model.chances(latitude: place.latitude, longitude: place.longitude, date: date)
        } catch {
            return nil
        }
    }

    func reset() {
        state = .idle
        predictions = []
        unsure = false
        byPlace = false
    }
}
