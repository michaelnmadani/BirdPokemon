import SwiftUI

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }

    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { UIColor(Color(hex: $0.userInterfaceStyle == .dark ? dark : light)) })
    }
}

/// The app's look: galah pink over an outback dusk. The same colours as the
/// web app (`web/src/css/app.css`).
enum Theme {
    static let background = Color(light: 0xeef0f5, dark: 0x17121f)
    static let surface = Color(light: 0xffffff, dark: 0x251e32)
    static let surface2 = Color(light: 0xe0e4ee, dark: 0x352c45)
    static let text = Color(light: 0x251d33, dark: 0xf4eff9)
    static let muted = Color(light: 0x625c74, dark: 0xb1a8c2)
    static let line = Color(light: 0xd2d7e4, dark: 0x3e354f)
    static let accentSoft = Color(light: 0xfbdde6, dark: 0x4b2038)
    /// Text on the accent colour, which is light in dark mode.
    static let onAccent = Color(light: 0xffffff, dark: 0x2a1020)
    static let gold = Color(hex: 0xf6b93b)
    static let plum = Color(hex: 0x3b2a5e)
    static let danger = Color(light: 0xb3261e, dark: 0xff8a80)
    static let radius: CGFloat = 18

    static let dusk = LinearGradient(
        colors: [Color(light: 0x3b2a5e, dark: 0x221737), Color(light: 0x6b3478, dark: 0x45265c), Color(light: 0xc5477a, dark: 0x8b3463)],
        startPoint: .top, endPoint: .bottom
    )

    /// Lilita One, for headings.
    static func display(_ size: CGFloat, relativeTo style: Font.TextStyle = .title) -> Font {
        .custom("LilitaOne", size: size, relativeTo: style)
    }
}

extension Rarity {
    var color: Color {
        switch self {
        case .common: return Color(light: 0x3b8a68, dark: 0x6cc39a)
        case .uncommon: return Color(light: 0x2f74c9, dark: 0x6faaf0)
        case .rare: return Color(light: 0x8646cf, dark: 0xb98af2)
        case .veryRare: return Color(light: 0xd08a00, dark: 0xf0b43c)
        }
    }

    /// Brighter, for the dark hatching screen.
    var glow: Color {
        switch self {
        case .common: return Color(hex: 0x7fd0a8)
        case .uncommon: return Color(hex: 0x6faaf0)
        case .rare: return Color(hex: 0xbb8bf5)
        case .veryRare: return Color(hex: 0xf6b93b)
        }
    }
}

/// The main button: filled, rounded and slightly raised.
struct PrimaryButtonStyle: ButtonStyle {
    var wide = true
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.bold))
            .foregroundStyle(Theme.onAccent)
            .padding(.horizontal, 18)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 48)
            .background {
                // The shadow is on the shape, not the whole button, or the words would cast one too.
                RoundedRectangle(cornerRadius: 15, style: .continuous)
                    .fill(Color.accentColor)
                    .shadow(color: .black.opacity(configuration.isPressed ? 0 : 0.18), radius: 0, y: configuration.isPressed ? 0 : 3)
            }
            .offset(y: configuration.isPressed ? 2 : 0)
            .opacity(isEnabled ? 1 : 0.5)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.text)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(configuration.isPressed ? Theme.line : Theme.surface2, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .opacity(isEnabled ? 1 : 0.5)
    }
}

/// A small rounded label.
struct Pill: View {
    let text: String
    var fill: Color = Theme.surface2
    var ink: Color = Theme.text

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(fill, in: Capsule())
            .foregroundStyle(ink)
    }
}

struct RarityPill: View {
    let rarity: Rarity

    var body: some View {
        Pill(text: rarity.label, fill: rarity.color.opacity(0.2))
            .overlay(Capsule().stroke(rarity.color, lineWidth: 1.5))
            .accessibilityLabel("\(rarity.label): \(rarity.note)")
    }
}

/// 1 to 4 dots: how rare a bird is.
struct RarityPips: View {
    let rarity: Rarity

    var body: some View {
        HStack(spacing: 2) {
            ForEach(0..<rarity.rawValue, id: \.self) { _ in
                Circle().fill(rarity.color).frame(width: 5, height: 5)
            }
        }
        .accessibilityHidden(true)
    }
}

/// A heading in the display font.
struct Heading: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(Theme.display(21, relativeTo: .title3))
            .foregroundStyle(Theme.text)
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// A white (or dark plum) panel.
    func panel(padding: CGFloat = 14) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
    }

    /// Lists and forms on the app's own background.
    func themedList() -> some View {
        scrollContentBackground(.hidden).background(Theme.background)
    }
}
