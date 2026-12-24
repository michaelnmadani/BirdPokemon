import SwiftUI
import CoreLocation
import UniformTypeIdentifiers

/// How loud the microphone's sound is. Kept apart from the results so a
/// moving meter doesn't redraw the whole list.
@MainActor
final class SoundLevel: ObservableObject {
    @Published private(set) var level = 0.0
    /// The microphone has given no sound at all for a few seconds.
    @Published private(set) var isSilent = false
    private var quietSince: Date?

    func update(_ level: Double, silent: Bool, now: Date = Date()) {
        self.level = max(level, self.level * 0.8) // falls gently
        guard silent else {
            quietSince = nil
            if isSilent { isSilent = false }
            return
        }
        if let quietSince {
            if !isSilent, now.timeIntervalSince(quietSince) > 4 { isSilent = true }
        } else {
            quietSince = now
        }
    }

    func reset() {
        level = 0
        isSilent = false
        quietSince = nil
    }
}

/// "Identify by sound": listen through the microphone (or analyse a
/// recording) with BirdNET and list the birds heard, ready to log.
@MainActor
final class ListenViewModel: ObservableObject {
    enum Mode: Equatable {
        case idle, loading, listening
        case analysing(progress: Double)
    }

    @Published private(set) var mode: Mode = .idle
    /// Where birds are weighed for: here, or where the last sighting was logged.
    enum Place { case here, lastSighting, unknown }

    /// Birds heard, best first, before the field-guide filter.
    @Published private(set) var ranked: [SoundResult] = []
    /// Birds dropped only because they aren't found here at this time of year.
    @Published private(set) var leftOut: [Int] = []
    @Published private(set) var place: Place?
    @Published private(set) var secondsDone = 0.0
    @Published private(set) var source: String?
    @Published var fieldGuideOnly = true
    /// Weigh birds by how likely they are here at this time of year.
    @Published var byPlace = true { didSet { rerank() } }
    @Published var errorMessage: String?
    /// e.g. a warning that the recording is too low quality for many birds
    @Published private(set) var note: String?
    /// Length of the analysed recording (nil when listening live).
    @Published private(set) var fileSeconds: Double?

    /// Loaded once and kept for the app's lifetime (the model is ~50 MB).
    private static var sharedIdentifier: SoundIdentifier?
    private(set) var identifier: SoundIdentifier?
    private var listener: AudioListener?
    /// False once the person has left or stopped, also while it is still getting ready.
    private var isWanted = false
    let sound = SoundLevel()
    /// What each window heard, unweighed (see `SoundIDCore.rank`).
    private var heard: [Int: [SoundHearing]] = [:]
    /// Each class's chance of being here now, once the location is known.
    private var chances: [Float]?

    var isBusy: Bool {
        switch mode {
        case .loading, .analysing: return true
        case .idle, .listening: return false
        }
    }

    /// Birds heard, best first, honouring the field-guide filter.
    var results: [SoundResult] { ranked.filter { isShown($0.index) && $0.confidence >= SoundIDCore.minConfidence } }

    /// Faint or brief birds, worth another listen.
    var possible: [SoundResult] { ranked.filter { isShown($0.index) && $0.confidence < SoundIDCore.minConfidence } }

    var leftOutCount: Int { leftOut.filter { isShown($0) }.count }

    private func isShown(_ index: Int) -> Bool {
        !fieldGuideOnly || identifier?.codes[index] != nil
    }

    /// Birds heard that the field-guide filter is hiding.
    var hiddenCount: Int {
        guard fieldGuideOnly, let identifier else { return 0 }
        return ranked.filter { identifier.codes[$0.index] == nil }.count
    }

    func startListening(species: [Species], findPlace: @escaping () async -> (CLLocationCoordinate2D, Place)?) async {
        isWanted = true
        do {
            let identifier = try await load(species: species)
            guard isWanted else { return mode = .idle }
            begin(source: nil)
            Task { await weighByPlace(findPlace, with: identifier) } // doesn't hold up listening
            let listener = AudioListener()
            self.listener = listener
            sound.reset()
            listener.onLevel = { [weak self] level, silent in self?.sound.update(level, silent: silent) }
            listener.onStop = { [weak self] in
                self?.stopListening()
                self?.errorMessage = "Listening stopped, because something else needed the microphone."
            }
            try await listener.start { [weak self] samples, at in
                await self?.process(samples, at: at, with: identifier)
            }
            guard isWanted else {
                listener.stop()
                return mode = .idle
            }
            mode = .listening
            UIApplication.shared.isIdleTimerDisabled = true // a locked iPhone stops the microphone
        } catch {
            stopListening()
            mode = .idle
            errorMessage = error.localizedDescription
        }
    }

    func stopListening() {
        isWanted = false
        listener?.stop()
        listener = nil
        sound.reset()
        UIApplication.shared.isIdleTimerDisabled = false
        if mode == .listening { mode = .idle }
    }

    func analyse(fileAt url: URL, species: [Species], findPlace: @escaping () async -> (CLLocationCoordinate2D, Place)?) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let identifier = try await load(species: species)
            begin(source: url.lastPathComponent)
            Task { await weighByPlace(findPlace, with: identifier) }
            mode = .analysing(progress: 0)
            let (samples, sourceRate) = try await Task.detached(priority: .userInitiated) {
                try SoundIdentifier.decode(url: url)
            }.value
            note = SoundIDCore.lowQualityNote(sourceRate: sourceRate)
            fileSeconds = Double(samples.count) / SoundIDCore.sampleRate
            let chunks = SoundIDCore.windows(samples)
            for (i, chunk) in chunks.enumerated() {
                await process(chunk.samples, at: Double(chunk.start) / SoundIDCore.sampleRate, with: identifier)
                mode = .analysing(progress: Double(i + 1) / Double(chunks.count))
            }
            mode = .idle
            if ranked.isEmpty && leftOut.isEmpty { errorMessage = "No birds recognised in that recording." }
        } catch {
            mode = .idle
            errorMessage = "Couldn't analyse \(url.lastPathComponent): use a WAV, MP3, M4A/AAC, FLAC or AMR recording. (\(error.localizedDescription))"
        }
    }

    private func load(species: [Species]) async throws -> SoundIdentifier {
        if let identifier = identifier ?? Self.sharedIdentifier {
            self.identifier = identifier
            return identifier
        }
        mode = .loading
        let loaded = try await Task.detached(priority: .userInitiated) { try SoundIdentifier(species: species) }.value
        Self.sharedIdentifier = loaded
        identifier = loaded
        return loaded
    }

    private func begin(source: String?) {
        heard = [:]
        secondsDone = 0
        rerank()
        errorMessage = nil
        note = nil
        fileSeconds = nil
        self.source = source
    }

    private func process(_ samples: [Float], at seconds: Double, with identifier: SoundIdentifier) async {
        do {
            let logits = try await identifier.classify(samples)
            // Keep every bird; the filters apply when showing results.
            SoundIDCore.noteWindow(&heard, logits, at: seconds)
            secondsDone = max(secondsDone, seconds + Double(SoundIDCore.window) / SoundIDCore.sampleRate)
            rerank()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Works out each bird's chance of being here now, then re-ranks the results.
    private func weighByPlace(_ findPlace: () async -> (CLLocationCoordinate2D, Place)?, with identifier: SoundIdentifier) async {
        let found = await findPlace()
        chances = nil
        if let (coordinate, _) = found {
            chances = try? await identifier.chances(latitude: coordinate.latitude, longitude: coordinate.longitude,
                                                    week: SoundIDCore.week48(Date()))
        }
        place = chances == nil ? .unknown : found?.1
        rerank()
    }

    private func rerank() {
        let weights = byPlace ? chances : nil
        ranked = SoundIDCore.rank(heard, chances: weights, min: SoundIDCore.possibleConfidence)
        let listed = Set(ranked.map(\.index))
        leftOut = weights == nil ? [] : SoundIDCore.rank(heard).map(\.index).filter { !listed.contains($0) }
    }
}

struct ListenView: View {
    /// Log a sighting of `species`, heard with `confidence`.
    let onLog: (Species, Double) -> Void

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var location: LocationService
    @StateObject private var model = ListenViewModel()
    @State private var showImporter = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ListenOrb(sound: model.sound, isLive: model.mode == .listening) {
                    Task {
                        model.stopListening()
                        await listen()
                    }
                }
                if model.mode == .listening {
                    Button { model.stopListening() } label: { Label("Stop listening", systemImage: "stop.fill") }
                        .buttonStyle(PrimaryButtonStyle())
                } else {
                    Button { Task { await listen() } } label: { Label("Start listening", systemImage: "mic.fill") }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(model.isBusy)
                }
                status
                if let error = model.errorMessage {
                    Text(error).font(.subheadline).foregroundStyle(Theme.danger).panel()
                }
                if let note = model.note, !model.isBusy {
                    Label(note, systemImage: "exclamationmark.triangle").font(.footnote).panel()
                }

                heard

                Button("Analyse a recording") { showImporter = true }
                    .buttonStyle(SecondaryButtonStyle())
                    .disabled(model.isBusy || model.mode == .listening)
                VStack(spacing: 10) {
                    Toggle("Only birds in the field guide", isOn: $model.fieldGuideOnly)
                    Toggle("Favour birds found here at this time of year", isOn: $model.byPlace)
                }
                .font(.subheadline)
                .panel()
                Text(placeNote + "Sound is analysed on your phone by BirdNET (Cornell Lab of Ornithology & Chemnitz University of Technology) and is never uploaded or saved.")
                    .font(.footnote).foregroundStyle(Theme.muted)
            }
            .padding()
        }
        .background(Theme.background)
        .navigationTitle("Identify by sound")
        .navigationBarTitleDisplayMode(.inline)
        .fileImporter(isPresented: $showImporter, allowedContentTypes: Self.recordingTypes) { result in
            if case .success(let url) = result {
                Task { await model.analyse(fileAt: url, species: catalogSpecies, findPlace: findPlace) }
            }
        }
        .onDisappear { model.stopListening() }
        // iOS stops the microphone in the background, so don't go on saying "Listening".
        .onChange(of: scenePhase) { _, phase in if phase == .background { model.stopListening() } }
    }

    private func listen() async {
        await model.startListening(species: catalogSpecies, findPlace: findPlace)
    }

    @ViewBuilder
    private var heard: some View {
        let results = model.results
        let possible = model.possible
        if !results.isEmpty {
            Heading("Heard")
            ForEach(results, id: \.index) { row($0).panel(padding: 10) }
        }
        if !possible.isEmpty {
            Heading("Possibly heard")
            Text("Faint or brief — BirdNET isn't sure. Get closer or keep listening to confirm.")
                .font(.footnote).foregroundStyle(Theme.muted)
            ForEach(possible, id: \.index) { row($0).panel(padding: 10) }
        }
        if results.isEmpty && possible.isEmpty && model.hiddenCount > 0 {
            Text("No field-guide birds heard. \(model.hiddenCount) other \(model.hiddenCount == 1 ? "bird" : "birds") — turn off “Only birds in the field guide” to see \(model.hiddenCount == 1 ? "it" : "them").")
                .font(.footnote).foregroundStyle(Theme.muted)
        }
        if model.leftOutCount > 0 {
            Text("\(model.leftOutCount) possible \(model.leftOutCount == 1 ? "match" : "matches") left out: rarely found here at this time of year. Turn off “Favour birds found here at this time of year” to see \(model.leftOutCount == 1 ? "it" : "them").")
                .font(.footnote).foregroundStyle(Theme.muted)
        }
    }

    /// Audio files, plus voice-recorder formats some apps don't label as audio.
    static let recordingTypes: [UTType] = [.audio]
        + ["amr", "awb", "3gp", "3ga"].compactMap { UTType(filenameExtension: $0) }

    private var catalogSpecies: [Species] {
        catalog.species(in: appState.selectedRegion)
    }

    /// Here, else where the last sighting was logged. The location stays on the phone.
    private func findPlace() async -> (CLLocationCoordinate2D, ListenViewModel.Place)? {
        // A rough, recent fix is plenty: birds don't change from one suburb to the next.
        if let here = try? await location.currentLocation(timeout: 10, maxAge: 60 * 60) {
            return (here.coordinate, .here)
        }
        let placed = store.sightings.filter { $0.coordinate != nil }
        guard let last = placed.max(by: { $0.capturedAt < $1.capturedAt })?.coordinate else { return nil }
        return (last, .lastSighting)
    }

    private var placeNote: String {
        guard model.byPlace else { return "" }
        switch model.place {
        case .lastSighting: return "Using the place of your last sighting, as your location isn't available. "
        case .unknown: return "Your location isn't available, so every bird counts as equally likely. "
        case .here, nil: return ""
        }
    }

    @ViewBuilder
    private var status: some View {
        switch model.mode {
        case .loading:
            HStack { ProgressView(); Text("Loading BirdNET…").foregroundStyle(Theme.muted) }
        case .listening:
            Label("Listening… \(Int(model.secondsDone.rounded()))s analysed", systemImage: "waveform")
                .symbolEffect(.variableColor.iterative)
                .foregroundStyle(Color.accentColor)
        case .analysing(let progress):
            ProgressView(value: progress) {
                Text("Analysing \(model.source ?? "recording")…")
            }
        case .idle:
            if model.secondsDone > 0 {
                Text(model.source.map { "\(SoundIDCore.durationText(model.fileSeconds ?? model.secondsDone)) of audio analysed from \($0)." }
                     ?? "\(Int(model.secondsDone.rounded()))s of audio analysed.")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
            } else {
                Text("Hold your phone towards the bird and tap Start listening.")
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
            }
        }
    }

    @ViewBuilder
    private func row(_ entry: SoundResult) -> some View {
        if let identifier = model.identifier {
            let label = identifier.labels[entry.index]
            let species = identifier.codes[entry.index].flatMap { catalog.species(code: $0) }
            let percent = Int((entry.confidence * 100).rounded())
            HStack(spacing: 12) {
                RowPicture(url: catalog.picture(for: species), isCollected: species.map(store.isCaptured) ?? false)
                VStack(alignment: .leading, spacing: 3) {
                    Text(species?.commonName ?? label.commonName).font(.body.weight(.bold))
                    Text(label.scientificName).font(.footnote).italic().foregroundStyle(Theme.muted)
                    Text("\(percent)% · heard \(entry.count)× · at \(Self.timestamp(entry.lastAt))")
                        .font(.caption)
                        .foregroundStyle(Theme.muted)
                    if entry.unusual {
                        Text("Rarely found here at this time of year").font(.caption).foregroundStyle(Theme.muted)
                    }
                    if species == nil {
                        Text("Not in the field guide").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                Spacer(minLength: 0)
                if let species {
                    Button("Log it") { onLog(species, entry.confidence) }
                        .buttonStyle(PrimaryButtonStyle(wide: false))
                }
            }
        }
    }

    static func timestamp(_ seconds: Double) -> String {
        let s = Int(seconds)
        return String(format: "%d:%02d", s / 60, s % 60)
    }
}

/// Rings that grow with the sound coming in, and a word on how loud it is.
private struct ListenOrb: View {
    @ObservedObject var sound: SoundLevel
    let isLive: Bool
    let restart: () -> Void

    private var loudness: String {
        sound.level < 0.3 ? "Quiet" : sound.level < 0.6 ? "Hearing sound" : "Loud and clear"
    }

    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                ForEach(1..<4) { ring in
                    Circle()
                        .stroke(Color.accentColor.opacity(0.5 / Double(ring)), lineWidth: 3)
                        .frame(width: 96, height: 96)
                        .scaleEffect(1 + (isLive ? 0.12 + sound.level * 0.75 : 0.14) * Double(ring) / 2)
                }
                Circle().fill(isLive ? Color.accentColor : Theme.surface2).frame(width: 96, height: 96)
                Image(systemName: "mic.fill").font(.system(size: 36)).foregroundStyle(isLive ? Theme.onAccent : Theme.muted)
            }
            .frame(height: 200)
            .animation(.easeOut(duration: 0.15), value: sound.level)
            if isLive { Text(loudness).font(.footnote.weight(.semibold)).foregroundStyle(Theme.muted) }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement()
        .accessibilityLabel(isLive ? "Microphone: \(loudness)" : "Microphone off")
        if isLive && sound.isSilent {
            VStack(alignment: .leading, spacing: 8) {
                Text("No sound is reaching the app from the microphone.").font(.headline)
                Text("If it stays silent, close other apps that use the microphone (calls, voice recorders, video), then try again.")
                    .font(.subheadline)
                Button("Restart the microphone", action: restart).fontWeight(.bold)
            }
            .panel()
        }
    }
}
