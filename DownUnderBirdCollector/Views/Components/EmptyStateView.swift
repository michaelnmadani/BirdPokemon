import SwiftUI

struct EmptyStateView: View {
    var systemImage: String = "bird"
    var title: String
    var message: String?
    var actionTitle: String?
    var action: (() -> Void)?

    var body: some View {
        VStack(spacing: 14) {
            if systemImage == "bird" {
                GalahView().frame(width: 130)
            } else {
                Image(systemName: systemImage).font(.system(size: 50)).foregroundStyle(Theme.muted)
            }
            Text(title)
                .font(Theme.display(22, relativeTo: .headline))
            if let message {
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
            }
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(PrimaryButtonStyle(wide: false))
            }
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
