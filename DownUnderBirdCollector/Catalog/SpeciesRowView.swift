import SwiftUI

struct SpeciesRowView: View {
    let species: Species
    let isCaptured: Bool
    @EnvironmentObject private var catalog: SpeciesCatalog

    private var details: String {
        [species.familyDisplayName, species.sizeCategory.displayName, species.primaryColors.first?.displayName]
            .compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 12) {
            RowPicture(url: catalog.picture(for: species), isCollected: isCaptured)
            VStack(alignment: .leading, spacing: 3) {
                Text(species.commonName).font(.body.weight(.bold))
                Text(species.scientificName).font(.footnote).italic().foregroundStyle(Theme.muted)
                Text(details).font(.caption).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
            if let rarity = catalog.rarity(of: species) { RarityPips(rarity: rarity) }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(isCaptured ? "Collected" : "Not collected yet")
    }
}

/// The square picture at the start of a row, ticked once collected.
struct RowPicture: View {
    let url: URL?
    var isCollected = false
    var size: CGFloat = 58

    var body: some View {
        AsyncRemoteImage(url: url)
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(alignment: .topTrailing) {
                if isCollected { CapturedBadgeView().scaleEffect(0.85).offset(x: 7, y: -7) }
            }
    }
}
