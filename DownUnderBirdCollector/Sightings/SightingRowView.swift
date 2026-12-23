import SwiftUI

struct SightingRowView: View {
    let sighting: Sighting
    /// Leads with the date, for lists that are all one species.
    var isTitledByDate = false
    /// This sighting added its species to the collection.
    var isFirstFind = false

    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var catalog: SpeciesCatalog

    private var date: String { sighting.capturedAt.formatted(date: .abbreviated, time: .shortened) }

    /// "Heard · Swooped the dog…": what's worth knowing at a glance.
    private var note: String {
        var parts: [String] = []
        if sighting.identifiedBy == .sound {
            parts.append("Heard")
        } else if sighting.photoElsewhere == true {
            parts.append("Photo on another device")
        } else if !sighting.hasPhoto {
            parts.append("No photo")
        }
        if let notes = sighting.notes { parts.append(notes) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 12) {
            // Sightings logged without a photo show the field guide picture.
            RowPicture(url: store.thumbnailURL(for: sighting) ?? catalog.picture(for: catalog.species(code: sighting.speciesCode)), size: 64)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(isTitledByDate ? date : sighting.speciesCommonName).font(.body.weight(.bold))
                    if isFirstFind { Pill(text: "First find", fill: Theme.accentSoft) }
                }
                if !isTitledByDate { Text(date).font(.caption).foregroundStyle(Theme.muted) }
                if !note.isEmpty { Text(note).font(.caption).foregroundStyle(Theme.muted).lineLimit(1) }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
