import SwiftUI

/// Draws an egg in a 100 × 128 box (see `EggArt`).
struct EggView: View {
    let seed: String
    let colors: [BirdColor]
    /// Only the top or bottom of a broken shell.
    var half: EggArt.Half?
    /// How much of the crack shows, 0…1.
    var crack: Double = 0
    /// An unearned, unmarked egg.
    var plain = false

    var body: some View {
        let palette = EggColors(colors)
        let markings = plain ? nil : EggArt.markings(seed: seed)
        Canvas { context, size in
            let scale = min(size.width / EggArt.size.width, size.height / EggArt.size.height)
            context.translateBy(x: (size.width - EggArt.size.width * scale) / 2, y: (size.height - EggArt.size.height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            if let half { context.clip(to: Path(EggArt.region(half))) }
            let shell = Path(EggArt.shell)
            context.clip(to: shell)
            guard let markings else {
                context.fill(shell, with: .color(Theme.surface2))
                return
            }
            context.fill(shell, with: .color(Color(hex: palette.shell)))
            if markings.isStroked {
                context.stroke(Path(markings.path), with: .color(Color(hex: palette.mark)), style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
            } else {
                context.fill(Path(markings.path), with: .color(Color(hex: palette.mark)))
            }
            context.fill(Path(EggArt.shade), with: .color(Color(hex: palette.shade).opacity(0.45)))
            var shine = context
            shine.translateBy(x: 33, y: 36)
            shine.rotate(by: .degrees(24))
            shine.fill(Path(ellipseIn: CGRect(x: -9, y: -16, width: 18, height: 32)), with: .color(Color(hex: palette.light).opacity(0.85)))
            if crack > 0 {
                var line = Path()
                line.addLines(EggArt.crack)
                context.stroke(line.trimmedPath(from: 0, to: crack), with: .color(Color(hex: 0x2a1f38)),
                               style: StrokeStyle(lineWidth: 3, lineJoin: .round))
            }
        }
        .aspectRatio(EggArt.size.width / EggArt.size.height, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

extension EggView {
    init(species: Species, half: EggArt.Half? = nil, crack: Double = 0) {
        self.init(seed: species.ebirdCode, colors: species.primaryColors, half: half, crack: crack)
    }

    init(badge: Milestone, plain: Bool = false) {
        self.init(seed: badge.name, colors: badge.eggColors, plain: plain)
    }
}

/// The app's galah. Its wing flutters when asked to.
struct GalahView: View {
    var isFluttering = false
    @State private var raised = false

    var body: some View {
        ZStack {
            Image("ArtGalah").resizable().scaledToFit()
            Image("ArtGalahWing").resizable().scaledToFit()
                .rotationEffect(.degrees(raised ? -16 : 0), anchor: UnitPoint(x: 0.55, y: 0.46))
        }
        .onAppear {
            guard isFluttering else { return }
            withAnimation(.easeInOut(duration: 0.14).repeatCount(9, autoreverses: true)) { raised = true }
            withAnimation(.easeOut(duration: 0.2).delay(1.3)) { raised = false }
        }
        .accessibilityHidden(true)
    }
}

/// A nest with something sitting in it, behind the front rim.
struct NestView<Content: View>: View {
    var width: CGFloat = 240
    @ViewBuilder var content: Content

    var body: some View {
        ZStack(alignment: .bottom) {
            Image("ArtNestBack").resizable().scaledToFit().frame(width: width)
            content.padding(.bottom, width * 0.13)
            Image("ArtNestFront").resizable().scaledToFit().frame(width: width)
        }
        .accessibilityHidden(true)
    }
}

/// Feathers flying out from the middle, in the bird's colours.
struct FeatherBurst: View {
    let colors: [BirdColor]
    @State private var flown = false

    private struct Feather: Identifiable {
        let id: Int
        let angle: Double, distance: Double, turn: Double, size: Double, delay: Double
    }

    private let feathers: [Feather] = {
        var random = SeededRandom("feathers")
        return (0..<18).map { i in
            Feather(id: i, angle: Double(i) / 18 * 2 * .pi + random.next() * 0.3, distance: random.next(from: 140, spread: 170),
                    turn: random.next(from: -260, spread: 520), size: random.next(from: 14, spread: 14), delay: random.next() * 0.12)
        }
    }()

    var body: some View {
        ZStack {
            ForEach(feathers) { feather in
                let color = colors.isEmpty ? BirdColor.pink : colors[feather.id % colors.count]
                FeatherShape()
                    .fill(color.swiftUIColor)
                    .overlay(FeatherShape().stroke(.white.opacity(0.35), lineWidth: 1))
                    .frame(width: feather.size * 0.45, height: feather.size * 1.4)
                    .rotationEffect(.degrees(flown ? feather.turn : 0))
                    .offset(x: flown ? cos(feather.angle) * feather.distance : 0,
                            y: flown ? sin(feather.angle) * feather.distance + 120 : 0)
                    .opacity(flown ? 0 : 1)
                    .animation(.easeOut(duration: 1.6).delay(feather.delay), value: flown)
            }
        }
        .onAppear { flown = true }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct FeatherShape: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.midX, y: rect.minY))
        p.addQuadCurve(to: CGPoint(x: rect.midX, y: rect.maxY), control: CGPoint(x: rect.maxX * 1.5, y: rect.midY))
        p.addQuadCurve(to: CGPoint(x: rect.midX, y: rect.minY), control: CGPoint(x: -rect.maxX * 0.5, y: rect.midY))
        p.closeSubpath()
        return p
    }
}
