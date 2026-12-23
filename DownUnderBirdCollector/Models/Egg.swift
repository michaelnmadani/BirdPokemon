import CoreGraphics
import Foundation

/// A small repeatable random number generator seeded by a string: the same
/// numbers as `seeded` in `web/src/js/egg.js`, so both apps draw the same eggs.
struct SeededRandom {
    private var n: UInt32 = 2_166_136_261

    init(_ text: String) {
        for unit in text.utf16 { n = (n ^ UInt32(unit)) &* 16_777_619 }
    }

    /// 0 ..< 1
    mutating func next() -> Double {
        n = (n ^ (n >> 15)) &* 2_246_822_519 &+ 0x6d2b_79f5
        return Double(n ^ (n >> 13)) / 4_294_967_296
    }

    mutating func next(from low: Double, spread: Double) -> Double { low + next() * spread }
}

/// Shell and marking colours for a bird's plumage (most prominent colour first).
struct EggColors: Equatable {
    let shell: UInt32
    let mark: UInt32
    let shade: UInt32
    let light: UInt32

    init(_ colors: [BirdColor]) {
        let first = colors.first ?? .pink
        let second = colors.count > 1 ? colors[1] : first
        let plain: [BirdColor: UInt32] = [.white: 0xf3ead9, .black: 0x8d93ab, .gray: 0xaab2c8, .brown: 0xd9b48c]
        let ink: UInt32 = 0x2a1f38
        shell = plain[first] ?? Self.mix(first.hex, 0xffffff, 0.45)
        mark = second == first || second == .white
            ? Self.mix(first == .white ? 0x8c5a2e : first.hex, ink, 0.45)
            : Self.mix(second.hex, ink, 0.2)
        shade = Self.mix(shell, ink, 0.28)
        light = Self.mix(shell, 0xffffff, 0.55)
    }

    static func mix(_ a: UInt32, _ b: UInt32, _ amount: Double) -> UInt32 {
        [16, 8, 0].reduce(UInt32(0)) { out, shift in
            let x = Double((a >> UInt32(shift)) & 0xff), y = Double((b >> UInt32(shift)) & 0xff)
            return out | UInt32((x + (y - x) * amount).rounded()) << UInt32(shift)
        }
    }
}

/// Every species has its own egg: shell colour from its plumage, and markings
/// drawn from its code, so the same bird always hatches from the same egg.
/// Coordinates are in a 100 × 128 box. Mirrors `web/src/js/egg.js`.
enum EggArt {
    static let size = CGSize(width: 100, height: 128)

    static let shell: CGPath = {
        let p = CGMutablePath()
        p.move(to: CGPoint(x: 50, y: 3))
        p.addCurve(to: CGPoint(x: 95, y: 77), control1: CGPoint(x: 74, y: 3), control2: CGPoint(x: 95, y: 45))
        p.addCurve(to: CGPoint(x: 50, y: 125), control1: CGPoint(x: 95, y: 105), control2: CGPoint(x: 75, y: 125))
        p.addCurve(to: CGPoint(x: 5, y: 77), control1: CGPoint(x: 25, y: 125), control2: CGPoint(x: 5, y: 105))
        p.addCurve(to: CGPoint(x: 50, y: 3), control1: CGPoint(x: 5, y: 45), control2: CGPoint(x: 26, y: 3))
        p.closeSubpath()
        return p
    }()

    /// The shaded underside.
    static let shade: CGPath = {
        let p = CGMutablePath()
        p.move(to: CGPoint(x: 95, y: 60))
        p.addCurve(to: CGPoint(x: 49, y: 126), control1: CGPoint(x: 99, y: 100), control2: CGPoint(x: 79, y: 126))
        p.addCurve(to: CGPoint(x: 7, y: 96), control1: CGPoint(x: 27, y: 126), control2: CGPoint(x: 13, y: 114))
        p.addCurve(to: CGPoint(x: 95, y: 60), control1: CGPoint(x: 37, y: 118), control2: CGPoint(x: 79, y: 110))
        p.closeSubpath()
        return p
    }()

    /// Where the shell breaks, left to right across its middle.
    static let crack: [CGPoint] = [(0, 62), (14, 52), (26, 68), (38, 50), (52, 70), (64, 52), (78, 68), (88, 54), (100, 64)]
        .map { CGPoint(x: $0.0, y: $0.1) }

    enum Half { case top, bottom }

    /// The part of the box above or below the crack.
    static func region(_ half: Half) -> CGPath {
        let edge: CGFloat = half == .top ? 0 : size.height
        let p = CGMutablePath()
        p.addLines(between: [CGPoint(x: 0, y: edge)] + crack + [CGPoint(x: 100, y: edge)])
        p.closeSubpath()
        return p
    }

    struct Markings {
        let path: CGPath
        /// Scribbles are drawn as lines, everything else is filled.
        let isStroked: Bool
    }

    static func markings(seed: String) -> Markings {
        var random = SeededRandom(seed)
        let p = CGMutablePath()
        func spot(_ x: Double, _ y: Double, _ rx: Double, _ ry: Double) {
            p.addEllipse(in: CGRect(x: x - rx, y: y - ry, width: rx * 2, height: ry * 2))
        }
        let kind = Int(random.next() * 4)
        switch kind {
        case 0: // a wreath of blotches round the top, a few strays below
            for _ in 0..<26 {
                let x = random.next(from: 4, spread: 92), y = random.next(from: 34, spread: 16), r = random.next(from: 2, spread: 4)
                spot(x, y, r, r)
            }
            for _ in 0..<9 {
                let x = random.next(from: 8, spread: 84), y = random.next(from: 60, spread: 56), r = random.next(from: 1, spread: 2)
                spot(x, y, r, r)
            }
        case 1: // big soft spots
            for _ in 0..<11 {
                let x = random.next(from: 8, spread: 84), y = random.next(from: 16, spread: 100), r = random.next(from: 4, spread: 6)
                spot(x, y, r, r)
            }
        case 2: // speckles, thicker towards the round end, like most real eggs
            for _ in 0..<46 {
                let x = random.next(from: 6, spread: 88), y = 12 + random.next().squareRoot() * 108
                let rx = random.next(from: 1, spread: 3), ry = random.next(from: 1, spread: 2.4)
                spot(x, y, rx, ry)
            }
        default: // scribbles, like a bowerbird's egg
            for _ in 0..<8 {
                let x = random.next() * 80, y = random.next(from: 18, spread: 88)
                let control = CGPoint(x: x + random.next(from: 8, spread: 8), y: y + random.next(from: -12, spread: 6))
                let middle = CGPoint(x: x + random.next(from: 14, spread: 8), y: y + random.next() * 6)
                let end = CGPoint(x: middle.x + random.next(from: 12, spread: 8), y: middle.y + random.next(from: -4, spread: 8))
                p.move(to: CGPoint(x: x, y: y))
                p.addQuadCurve(to: middle, control: control)
                p.addQuadCurve(to: end, control: CGPoint(x: middle.x * 2 - control.x, y: middle.y * 2 - control.y))
            }
        }
        return Markings(path: p, isStroked: kind >= 3)
    }
}
