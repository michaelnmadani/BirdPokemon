import Foundation

/// Times as the web app writes them: UTC with exactly three decimals
/// ("2026-12-23T01:02:03.456Z"), so they compare correctly as text and the
/// same edit has the same stamp on every device.
enum ISOTime {
    private static let formatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    static func string(_ date: Date) -> String {
        let ms = Int64((date.timeIntervalSince1970 * 1000).rounded())
        let seconds = Int64((Double(ms) / 1000).rounded(.down))
        let base = formatter.string(from: Date(timeIntervalSince1970: Double(seconds)))
        return String(base.dropLast()) + String(format: ".%03dZ", Int(ms - seconds * 1000))
    }

    /// Accepts any number of decimals (or none) and any offset, as Postgres sends them.
    static func date(_ text: String) -> Date? {
        var whole = text
        var milliseconds = 0.0
        if let dot = text.firstIndex(of: ".") {
            let digits = text[text.index(after: dot)...].prefix { $0.isNumber }
            let three = String(digits.prefix(3)).padding(toLength: 3, withPad: "0", startingAt: 0)
            milliseconds = Double(three) ?? 0
            whole = String(text[..<dot]) + String(text[digits.endIndex...])
        }
        return formatter.date(from: whole).map { $0.addingTimeInterval(milliseconds / 1000) }
    }

    static func normalised(_ text: String?) -> String? {
        text.flatMap(date).map(string)
    }

    /// JSON as the web app reads and writes it.
    static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(string(date))
        }
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let text = try container.decode(String.self)
            guard let value = date(text) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "Not a date: \(text)")
            }
            return value
        }
        return decoder
    }
}

/// Decodes `T` if it can, otherwise stores nil instead of failing the whole list.
struct Failable<T: Decodable>: Decodable {
    let value: T?

    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}
