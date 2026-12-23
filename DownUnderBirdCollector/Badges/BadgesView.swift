import SwiftUI

/// Milestones, rarity counts and completed bird groups.
/// Mirrors `web/src/js/views/badges.js`.
struct BadgesView: View {
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore

    var body: some View {
        let species = catalog.species(in: appState.selectedRegion)
        let have = species.filter(store.isCaptured).count
        let next = Rewards.next(have: have, total: species.count)
        let groups = Rewards.groupProgress(catalog.groups(in: appState.selectedRegion), isCollected: store.isCaptured)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(next.map { "\(have) species collected — \($0.count - have) more for “\($0.name)”." }
                         ?? "All \(species.count) species collected. Extraordinary!")
                        .foregroundStyle(Theme.muted)

                    Heading("Milestones")
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 10, alignment: .top)], spacing: 10) {
                        ForEach(Rewards.milestones(total: species.count)) { milestone in
                            badge(milestone, have: have, isNext: milestone == next)
                        }
                    }

                    if !catalog.rarity.isEmpty { rarityTiles(species) }

                    Heading("Bird groups completed (\(groups.filter(\.isComplete).count) of \(groups.count))")
                    ForEach(groups) { progress in
                        NavigationLink { GroupDetailView(group: progress.group) } label: { groupRow(progress) }
                            .buttonStyle(.plain)
                    }
                    Text("Badges are worked out from your sightings, so deleting a sighting can take one away.")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
                .padding()
            }
            .background(Theme.background)
            .navigationTitle("Badges")
        }
    }

    private func badge(_ milestone: Milestone, have: Int, isNext: Bool) -> some View {
        let reached = have >= milestone.count
        return VStack(spacing: 6) {
            EggView(badge: milestone, plain: !reached)
                .frame(height: 74)
                .overlay {
                    if !reached { Text("\(milestone.count)").font(Theme.display(20)).foregroundStyle(Theme.muted).offset(y: 8) }
                }
            Text(milestone.name).font(.subheadline.weight(.bold)).multilineTextAlignment(.center)
            Text(reached ? "✓ \(milestone.count) species" : isNext ? "\(milestone.count - have) to go" : "\(milestone.count) species")
                .font(.caption).foregroundStyle(Theme.muted)
        }
        .padding(10)
        .frame(maxWidth: .infinity, minHeight: 150, alignment: .top)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .overlay {
            if isNext {
                RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                    .strokeBorder(Theme.gold, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(milestone.name), \(milestone.count) species")
        .accessibilityValue(reached ? "Earned" : "\(milestone.count - have) to go")
    }

    @ViewBuilder
    private func rarityTiles(_ species: [Species]) -> some View {
        let byTier = Dictionary(grouping: species) { catalog.rarity(of: $0) }
        Heading("By rarity")
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible())], spacing: 10) {
            ForEach(Rarity.allCases) { tier in
                let birds = byTier[tier] ?? []
                let have = birds.filter(store.isCaptured).count
                VStack(alignment: .leading, spacing: 4) {
                    Text(tier.label).font(.subheadline.weight(.bold))
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text("\(have)").font(Theme.display(28))
                        Text("/ \(birds.count)").font(.footnote).foregroundStyle(Theme.muted)
                    }
                    ProgressView(value: Double(have), total: Double(max(birds.count, 1))).tint(tier.color)
                    Text(tier.note).font(.caption).foregroundStyle(Theme.muted)
                }
                .panel()
                .overlay(alignment: .leading) {
                    UnevenRoundedRectangle(topLeadingRadius: Theme.radius, bottomLeadingRadius: Theme.radius, style: .continuous)
                        .fill(tier.color).frame(width: 6)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(tier.label): \(have) of \(birds.count) collected. \(tier.note).")
            }
        }
    }

    private func groupRow(_ progress: GroupProgress) -> some View {
        let cover = progress.group.species.first(where: store.isCaptured) ?? catalog.cover(of: progress.group)
        return HStack(spacing: 12) {
            AsyncRemoteImage(url: catalog.picture(for: cover))
                .frame(width: 56, height: 56)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(alignment: .topTrailing) { if progress.isComplete { CapturedBadgeView().offset(x: 6, y: -6) } }
            VStack(alignment: .leading, spacing: 5) {
                Text(progress.group.name).font(.body.weight(.bold))
                ProgressView(value: Double(progress.have), total: Double(max(progress.total, 1)))
                Text("\(progress.have) of \(progress.total)").font(.caption).foregroundStyle(Theme.muted)
            }
        }
        .panel(padding: 10)
        .accessibilityElement(children: .combine)
    }
}
