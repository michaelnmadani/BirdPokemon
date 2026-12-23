import SwiftUI

/// Start-up: an egg drops into a nest at dusk and a galah hatches; then the
/// whole screen breaks open like an eggshell. A tap skips it, and with Reduce
/// Motion it's a still picture shown briefly. Mirrors `web/src/js/splash.js`.
struct SplashView: View {
    let onFinished: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scene = SplashScene.Moment.start
    @State private var isSplitting = false
    @State private var isOpen = false
    @State private var isLeaving = false

    var body: some View {
        GeometryReader { proxy in
            let height = proxy.size.height
            ZStack {
                if isSplitting {
                    SplashScene(moment: scene)
                        .clipShape(ScreenHalf(half: .bottom))
                        .offset(y: isOpen ? height * 0.7 : 0)
                    SplashScene(moment: scene)
                        .clipShape(ScreenHalf(half: .top))
                        .offset(y: isOpen ? -height * 0.7 : 0)
                } else {
                    SplashScene(moment: scene)
                }
            }
        }
        .ignoresSafeArea()
        .contentShape(Rectangle())
        .onTapGesture { leave() }
        .accessibilityElement()
        .accessibilityLabel("Down Under Bird Collector")
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Skips the opening")
        .task { await play() }
    }

    private func play() async {
        if reduceMotion {
            scene = .hatched
            await pause(0.8)
            return leave()
        }
        await pause(0.05)
        withAnimation(.interpolatingSpring(stiffness: 170, damping: 13)) { scene = .landed }
        for tilt in [SplashScene.Moment.left, .right, .left, .landed] {
            await pause(tilt == .left && scene == .landed ? 0.6 : 0.13)
            withAnimation(.easeInOut(duration: 0.13)) { scene = tilt }
        }
        await pause(0.1)
        withAnimation(.spring(response: 0.45, dampingFraction: 0.55)) { scene = .hatched }
        await pause(1.1)
        leave()
    }

    private func pause(_ seconds: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(seconds * RootView.slowMotion * 1_000_000_000))
    }

    private func leave() {
        guard !isLeaving else { return }
        isLeaving = true
        guard !reduceMotion else { return onFinished() }
        isSplitting = true
        Task {
            await pause(0.03)
            withAnimation(.easeIn(duration: 0.5)) { isOpen = true }
            await pause(0.5)
            onFinished()
        }
    }
}

/// The screen above or below a crack across its middle.
private struct ScreenHalf: Shape {
    let half: EggArt.Half

    func path(in rect: CGRect) -> Path {
        let edge = half == .top ? rect.minY : rect.maxY
        let points = EggArt.crack.map { CGPoint(x: rect.width * $0.x / 100, y: rect.height * (0.5 + ($0.y - 60) / 300)) }
        var p = Path()
        p.addLines([CGPoint(x: rect.minX, y: edge)] + points + [CGPoint(x: rect.maxX, y: edge)])
        p.closeSubpath()
        return p
    }
}

private struct SplashScene: View {
    enum Moment { case start, landed, left, right, hatched }
    let moment: Moment

    private var isHatched: Bool { moment == .hatched }
    private var tilt: Double { moment == .left ? -11 : moment == .right ? 11 : 0 }

    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(hex: 0x3b2a5e), Color(hex: 0x6b3478), Color(hex: 0xd9527c), Color(hex: 0xf0935f)],
                           startPoint: .top, endPoint: .bottom)
            VStack {
                HStack(alignment: .top) {
                    Image("ArtGumleaves").resizable().scaledToFit().frame(width: 190)
                    Spacer()
                }
                Spacer()
            }
            VStack(spacing: 34) {
                ZStack {
                    Circle().fill(Theme.gold).frame(width: 250, height: 250).offset(y: -34)
                    NestView(width: 230) {
                        ZStack(alignment: .bottom) {
                            GalahView()
                                .frame(width: 172)
                                .scaleEffect(isHatched ? 1 : 0.2, anchor: .bottom)
                                .opacity(isHatched ? 1 : 0)
                            Group {
                                EggView(seed: "galah", colors: [.pink, .gray], half: .top)
                                    .offset(x: isHatched ? -70 : 0, y: isHatched ? -120 : 0)
                                    .rotationEffect(.degrees(isHatched ? -80 : 0))
                                EggView(seed: "galah", colors: [.pink, .gray], half: .bottom)
                            }
                            .frame(width: 96)
                            .opacity(isHatched ? 0 : 1)
                            .rotationEffect(.degrees(tilt), anchor: .bottom)
                            .offset(y: moment == .start ? -420 : 0)
                        }
                    }
                }
                VStack(spacing: 0) {
                    Text("Down Under").font(Theme.display(44, relativeTo: .largeTitle))
                    Text("Bird Collector").font(Theme.display(33, relativeTo: .largeTitle)).foregroundStyle(Color(hex: 0xffe3b0))
                }
                .foregroundStyle(.white)
                .shadow(color: Theme.plum, radius: 0, y: 3)
                .dynamicTypeSize(.large)
            }
        }
        .ignoresSafeArea()
    }
}
