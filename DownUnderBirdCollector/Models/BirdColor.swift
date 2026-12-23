import Foundation
import SwiftUI

/// Must stay in sync with `COLORS` in `scripts/seed-ebird/lib/bundle.ts`
/// and `web/src/js/model.js`.
enum BirdColor: String, CaseIterable, Codable, Identifiable {
    case red
    case orange
    case yellow
    case green
    case blue
    case brown
    case black
    case white
    case gray
    case pink
    case purple

    var id: String { rawValue }

    var displayName: String { self == .gray ? "Grey" : rawValue.capitalized }

    /// The same shades as the web app (`COLORS` in `web/src/js/model.js`).
    var hex: UInt32 {
        switch self {
        case .red: return 0xd93a2b
        case .orange: return 0xef8a1f
        case .yellow: return 0xf4cf2f
        case .green: return 0x3a9b4a
        case .blue: return 0x2f6fd6
        case .brown: return 0x8c5a2e
        case .black: return 0x1b1b1d
        case .white: return 0xffffff
        case .gray: return 0x9a9a9f
        case .pink: return 0xec7fb0
        case .purple: return 0x8a4fc0
        }
    }

    var swiftUIColor: Color { Color(hex: hex) }

    /// Accepts field-guide plumage words ("rufous", "grey") and folds them onto
    /// the app's palette. Returns nil for words that aren't colours at all.
    init?(lenient value: String) {
        let key = value.trimmingCharacters(in: .whitespaces).lowercased()
        if let exact = BirdColor(rawValue: key) {
            self = exact
        } else if let mapped = Self.aliases[key] {
            self = mapped
        } else {
            return nil
        }
    }

    /// Mirrors `COLOR_ALIASES` in `scripts/seed-ebird/lib/bundle.ts`.
    static let aliases: [String: BirdColor] = [
        "grey": .gray,
        "buff": .brown,
        "rufous": .orange,
        "chestnut": .brown,
        "tawny": .brown,
        "cinnamon": .brown,
        "olive": .green,
        "bronze": .green,
        "crimson": .red,
        "scarlet": .red,
        "gold": .yellow,
        "plum": .purple,
        "violet": .purple,
    ]
}
