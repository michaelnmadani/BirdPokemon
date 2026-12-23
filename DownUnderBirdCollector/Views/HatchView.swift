import SwiftUI

/// What happens when a sighting is saved. A new species: the picture shrinks
/// into the bird's egg, the egg drops into the nest, shakes three times,
/// cracks, and hatches the bird's card. A bird you already have, or with Reduce
/// Motion on: just the card. Mirrors `web/src/js/views/hatch.js`.
struct HatchView: View {
    let moment: HatchMoment
    let onClose: () -> Void
    let onSeePage: () -> Void

    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private enum Phase { case waiting, drop, shake, burst, card }

    @State private var phase: Phase = .waiting
    @State private var shakes = 0
    @State private var tilt = 0.0
    @State private var raysTurned = false
    @State private var timeline: Task<Void, Never>?
    @AccessibilityFocusState private var isCardFocused: Bool

    private var species: Species { moment.species }
    private var rarity: Rarity? { catalog.rarity(of: species) }
    private var glow: Color { (rarity ?? .common).glow }

    private var picture: URL? {
        store.photoURL(for: moment.sighting) ?? catalog.picture(for: species)
    }

    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(hex: 0x1d1430), Color(hex: 0x3b2a5e), Color(hex: 0x6b3478)], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
            if phase == .card {
                rays
                if moment.isNewSpecies && !reduceMotion { FeatherBurst(colors: species.primaryColors) }
                result.transition(.scale(scale: 0.6).combined(with: .opacity))
            } else {
                stage
            }
            Color.white.opacity(phase == .burst ? 0.9 : 0).ignoresSafeArea().allowsHitTesting(false)
        }
        .contentShape(Rectangle())
        .onTapGesture { if phase != .card { reveal() } }
        .onAppear(perform: play)
        .onDisappear { timeline?.cancel() }
        .accessibilityAddTraits(.isModal)
    }

    // MARK: - The egg

    private var stage: some View {
        VStack(spacing: 30) {
            ZStack {
                NestView(width: 260) {
                    EggView(species: species, crack: Double(shakes) / 3)
                        .frame(width: 130)
                        .rotationEffect(.degrees(tilt), anchor: .bottom)
                        .scaleEffect(phase == .burst ? 1.15 : 1)
                        .offset(y: phase == .waiting ? -380 : 0)
                }
                AsyncRemoteImage(url: picture)
                    .frame(width: 220, height: 220)
                    .clipShape(RoundedRectangle(cornerRadius: phase == .waiting ? 24 : 110, style: .continuous))
                    .scaleEffect(phase == .waiting ? 1 : 0.05)
                    .opacity(phase == .waiting ? 1 : 0)
                    .offset(y: phase == .waiting ? -60 : -30)
            }
            HStack(spacing: 10) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().fill(i < shakes ? glow : .white.opacity(0.25)).frame(width: 11, height: 11)
                }
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Hatching. Double tap to skip.")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { reveal() }
    }

    private func play() {
        guard moment.isNewSpecies, !reduceMotion else { return reveal() }
        timeline = Task {
            await pause(0.35)
            withAnimation(.spring(response: 0.55, dampingFraction: 0.62)) { phase = .drop }
            await pause(0.65)
            for i in 1...3 {
                guard !Task.isCancelled else { return }
                phase = .shake
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                withAnimation(.easeOut(duration: 0.2)) { shakes = i }
                for angle in [-14.0, 12, -8, 0] {
                    withAnimation(.easeInOut(duration: 0.09)) { tilt = angle }
                    await pause(0.09)
                }
                await pause(0.2)
            }
            guard !Task.isCancelled else { return }
            withAnimation(.easeIn(duration: 0.32)) { phase = .burst }
            await pause(0.36)
            guard !Task.isCancelled else { return }
            reveal()
        }
    }

    private func pause(_ seconds: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(seconds * RootView.slowMotion * 1_000_000_000))
    }

    private func reveal() {
        guard phase != .card else { return }
        timeline?.cancel()
        withAnimation(reduceMotion ? nil : .spring(response: 0.5, dampingFraction: 0.65)) { phase = .card }
        if moment.isNewSpecies { UINotificationFeedbackGenerator().notificationOccurred(.success) }
        isCardFocused = true
    }

    // MARK: - The card

    private var rays: some View {
        RaysShape()
            .fill(RadialGradient(colors: [glow.opacity(0.5), glow.opacity(0)], center: .center, startRadius: 20, endRadius: 420))
            .frame(width: 900, height: 900)
            .rotationEffect(.degrees(raysTurned ? 360 : 0))
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: 60).repeatForever(autoreverses: false)) { raysTurned = true }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private var title: String { moment.isNewSpecies ? "New species collected!" : "Sighting saved" }

    private var message: String {
        moment.isNewSpecies
            ? "\(species.commonName) is now in your collection — \(moment.have) of \(moment.total)."
            : "Another \(species.commonName) for your log."
    }

    private var result: some View {
        // Centred when it fits; scrolls when it doesn't (large text, small phones).
        ViewThatFits(in: .vertical) {
            resultContent
            ScrollView { resultContent }.scrollBounceBehavior(.basedOnSize)
        }
    }

    private var resultContent: some View {
        VStack(spacing: 14) {
            BirdCard(species: species, picture: picture)
                .frame(maxWidth: 270)
            VStack(spacing: 8) {
                Text(title).font(Theme.display(28)).accessibilityAddTraits(.isHeader).accessibilityFocused($isCardFocused)
                Text(message).font(.body)
                if moment.isNewSpecies, let rarity, rarity.rawValue >= 3 {
                    Text("\(rarity.label) bird — \(rarity.note.lowercased()).").font(.subheadline.weight(.semibold)).foregroundStyle(rarity.glow)
                }
            }
            .multilineTextAlignment(.center)
            if let badge = moment.badge {
                HStack(spacing: 10) {
                    EggView(badge: badge).frame(width: 34)
                    Text("Badge earned: \(badge.name)").font(.body.weight(.bold))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(.white.opacity(0.15), in: Capsule())
            }
            HStack(spacing: 10) {
                Button("See its page", action: onSeePage)
                    .buttonStyle(GhostButtonStyle())
                Button("Nice!", action: onClose)
                    .buttonStyle(PrimaryButtonStyle())
            }
            .padding(.top, 6)
        }
        .foregroundStyle(.white)
        .padding(24)
        .frame(maxWidth: 420)
        .frame(maxWidth: .infinity)
    }
}

private struct GhostButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(.white.opacity(configuration.isPressed ? 0.28 : 0.16), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
    }
}

private struct RaysShape: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        let center = CGPoint(x: rect.midX, y: rect.midY)
        for i in 0..<14 {
            let start = Angle.degrees(Double(i) * 360 / 14)
            p.move(to: center)
            p.addArc(center: center, radius: rect.width / 2, startAngle: start, endAngle: start + .degrees(12), clockwise: false)
            p.closeSubpath()
        }
        return p
    }
}

/// The collectable card for a species. It tilts under a finger, and its shine moves too.
struct BirdCard: View {
    let species: Species
    let picture: URL?

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Where the finger is, -0.5…0.5 each way; nil when lifted.
    @State private var touch: CGPoint?
    @State private var size = CGSize(width: 270, height: 370)

    var body: some View {
        let rarity = catalog.rarity(of: species)
        let frame = rarity?.glow ?? Theme.surface2
        VStack(spacing: 0) {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay { AsyncRemoteImage(url: picture) }
                .clipped()
                .overlay(alignment: .topLeading) {
                    if let number = catalog.number(of: species, in: appState.selectedRegion) {
                        Text(number).font(.caption.weight(.bold).monospacedDigit())
                            .padding(.horizontal, 9).padding(.vertical, 4)
                            .background(Theme.plum.opacity(0.85), in: Capsule())
                            .foregroundStyle(.white)
                            .padding(8)
                    }
                }
            VStack(spacing: 3) {
                Text(species.commonName).font(Theme.display(23)).multilineTextAlignment(.center)
                Text(species.scientificName).font(.footnote).italic().opacity(0.75)
                if let rarity {
                    Text(rarity.label).font(.caption.weight(.bold))
                        .padding(.horizontal, 12).padding(.vertical, 3)
                        .background(rarity.glow, in: Capsule())
                        .padding(.top, 4)
                }
            }
            .foregroundStyle(Color(hex: 0x251d33))
            .padding(12)
            .frame(maxWidth: .infinity)
        }
        // Behind the whole card and flattened, so the corners are cut once, not per layer.
        .background(Color.white)
        .overlay {
            LinearGradient(colors: [.clear, .white.opacity(0.45), .clear], startPoint: .topLeading, endPoint: .bottomTrailing)
                .offset(x: (touch?.x ?? -1.4) * size.width)
                .allowsHitTesting(false)
        }
        .compositingGroup()
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .padding(7)
        .background(frame.gradient, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .shadow(color: .black.opacity(0.35), radius: 18, y: 10)
        .background(GeometryReader { proxy in Color.clear.onAppear { size = proxy.size } })
        .rotation3DEffect(.degrees(Double(touch?.x ?? 0) * 20), axis: (x: 0, y: 1, z: 0))
        .rotation3DEffect(.degrees(Double(touch?.y ?? 0) * -16), axis: (x: 1, y: 0, z: 0))
        .simultaneousGesture(DragGesture(minimumDistance: 4).onChanged { value in
            guard !reduceMotion else { return }
            touch = CGPoint(x: min(max(value.location.x / size.width - 0.5, -0.5), 0.5),
                            y: min(max(value.location.y / size.height - 0.5, -0.5), 0.5))
        }.onEnded { _ in
            withAnimation(.spring(response: 0.4, dampingFraction: 0.5)) { touch = nil }
        })
        .accessibilityElement(children: .combine)
    }
}
