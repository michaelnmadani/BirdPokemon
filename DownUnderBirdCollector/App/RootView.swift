import SwiftUI

struct RootView: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.scenePhase) private var scenePhase
    @State private var showSplash = RootView.showsSplash

    private static var showsSplash: Bool {
        #if DEBUG
        return DemoScreens.screen == nil
        #else
        return true
        #endif
    }

    /// Stretches the pauses in the opening and the hatching, to photograph them
    /// (`scripts/ios-screenshots.sh`). Always 1 in the released app.
    static let slowMotion: Double = {
        #if DEBUG
        return max(1, UserDefaults.standard.double(forKey: "slowMotion"))
        #else
        return 1
        #endif
    }()

    var body: some View {
        ZStack {
            tabs
            if let hatch = appState.hatch {
                HatchView(moment: hatch) {
                    appState.hatch = nil
                } onSeePage: {
                    appState.hatch = nil
                    appState.openSpecies = hatch.species
                }
                .id(hatch.id)
                .transition(.opacity)
                .zIndex(1)
            }
            if showSplash {
                SplashView { showSplash = false }
                    .zIndex(2)
            }
        }
        .animation(.easeOut(duration: 0.25), value: appState.hatch?.id)
        // Both are dark and fill the screen; the clock would be black on plum in light mode.
        .statusBarHidden(showSplash || appState.hatch != nil)
        .sheet(item: $appState.openSpecies) { species in
            NavigationStack {
                SpeciesDetailView(species: species)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { appState.openSpecies = nil }
                        }
                    }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { appState.becameActive() }
        }
    }
}

private extension RootView {
    @ViewBuilder
    var tabs: some View {
        #if DEBUG
        MainTabView().modifier(DemoScreens())
        #else
        MainTabView()
        #endif
    }
}

struct MainTabView: View {
    enum Tab: String, Hashable {
        case birds, sightings, capture, nearby, badges
    }

    @State private var selection: Tab = {
        #if DEBUG
        if let name = DemoScreens.screen, let tab = Tab(rawValue: name) { return tab }
        #endif
        return .birds
    }()

    var body: some View {
        TabView(selection: $selection) {
            BirdsView(showBadges: { selection = .badges }, capture: { selection = .capture })
                .tabItem { Label("Birds", systemImage: "bird") }
                .tag(Tab.birds)

            SightingsListView(capture: { selection = .capture })
                .tabItem { Label("Sightings", systemImage: "binoculars") }
                .tag(Tab.sightings)

            CaptureFlowView()
                .tabItem {
                    Label { Text("Capture") } icon: { Image(uiImage: Self.captureIcon) }
                }
                .tag(Tab.capture)

            NearbyView()
                .tabItem { Label("Nearby", systemImage: "mappin.and.ellipse") }
                .tag(Tab.nearby)

            BadgesView()
                .tabItem { Label("Badges", systemImage: "rosette") }
                .tag(Tab.badges)
        }
    }

    /// An egg with a plus, in the middle of the bar.
    private static let captureIcon: UIImage = {
        let size = CGSize(width: 28, height: 34)
        let image = UIGraphicsImageRenderer(size: size).image { renderer in
            let context = renderer.cgContext
            let scale = min(size.width / EggArt.size.width, size.height / EggArt.size.height)
            context.translateBy(x: (size.width - EggArt.size.width * scale) / 2, y: 0)
            context.scaleBy(x: scale, y: scale)
            context.addPath(EggArt.shell)
            context.setFillColor(UIColor(Color(hex: 0xc22d5b)).cgColor)
            context.fillPath()
            context.setStrokeColor(UIColor.white.cgColor)
            context.setLineWidth(11)
            context.setLineCap(.round)
            context.move(to: CGPoint(x: 50, y: 52))
            context.addLine(to: CGPoint(x: 50, y: 96))
            context.move(to: CGPoint(x: 28, y: 74))
            context.addLine(to: CGPoint(x: 72, y: 74))
            context.strokePath()
        }
        return image.withRenderingMode(.alwaysOriginal)
    }()
}
