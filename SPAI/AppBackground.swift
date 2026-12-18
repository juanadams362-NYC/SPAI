//
//  AppBackground.swift
//  SPAI
//
//  A quiet graphite (or, in a bright room, frosted paper) wash behind the Home,
//  Settings and Upload windows. Sits on top of the window's native glass (see
//  `spaiWindowBackground`) so the room still reads through. No glows, no grid:
//  the content is the only thing asking to be looked at.
//

import SwiftUI

struct AppBackground: View {
    /// Kept for call-site compatibility; Graphite adds only a faint top sheen.
    var showsAurora: Bool = true

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let isLight = colorScheme == .light
        LinearGradient(
            colors: isLight
                ? [Color(hex: 0xFAFAFC), Color(hex: 0xF0F0F3)]
                : [Color(hex: 0x232326), Color(hex: 0x161618)],
            startPoint: .top, endPoint: .bottom
        )
        .opacity(isLight ? 0.9 : 0.78)
        .overlay(alignment: .top) {
            if showsAurora {
                LinearGradient(
                    colors: [Color.white.opacity(isLight ? 0.6 : 0.06), Color.white.opacity(0)],
                    startPoint: .top, endPoint: .bottom
                )
                .frame(height: 220)
            }
        }
        .animation(.easeInOut(duration: 0.6), value: isLight)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Evenly spaced horizontal and vertical lines.
struct GridPattern: Shape {
    var spacing: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard spacing > 0 else { return path }
        var x = rect.minX
        while x <= rect.maxX {
            path.move(to: CGPoint(x: x, y: rect.minY))
            path.addLine(to: CGPoint(x: x, y: rect.maxY))
            x += spacing
        }
        var y = rect.minY
        while y <= rect.maxY {
            path.move(to: CGPoint(x: rect.minX, y: y))
            path.addLine(to: CGPoint(x: rect.maxX, y: y))
            y += spacing
        }
        return path
    }
}

#Preview {
    AppBackground()
        .frame(width: 1000, height: 660)
}
