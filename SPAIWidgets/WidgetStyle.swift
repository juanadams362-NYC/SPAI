//
//  WidgetStyle.swift
//  SPAIWidgets
//
//  The Graphite look for widgets, and the two choices people get when they
//  edit a widget: how see-through the glass is, and light or dark.
//
//  Colors mirror SPAI/DesignTokens.swift (the app's "Graphite" tokens). The
//  extension can't compile that file because its panel chrome needs AppModel,
//  so the few values widgets use are repeated here. Keep them in step.
//

import AppIntents
import SwiftUI
import WidgetKit

// MARK: - Choices on the widget's Edit sheet

enum WidgetGlass: String, AppEnum {
    case clear, tinted, solid

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Glass"
    static let caseDisplayRepresentations: [WidgetGlass: DisplayRepresentation] = [
        .clear:  DisplayRepresentation(title: "Clear", subtitle: "See-through, like the room's glass"),
        .tinted: DisplayRepresentation(title: "Tinted", subtitle: "A little darker, easier to read"),
        .solid:  DisplayRepresentation(title: "Solid", subtitle: "Opaque, for busy walls"),
    ]
}

enum WidgetAppearance: String, AppEnum {
    case matchSPAI, light, dark

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Appearance"
    static let caseDisplayRepresentations: [WidgetAppearance: DisplayRepresentation] = [
        .matchSPAI: DisplayRepresentation(title: "Adaptive", subtitle: "Matches SPAI, which follows the light in the room"),
        .light:     DisplayRepresentation(title: "Light"),
        .dark:      DisplayRepresentation(title: "Dark"),
    ]
}

struct WidgetStyleIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Widget style"
    static let description = IntentDescription("Choose the glass and the light or dark look.")

    @Parameter(title: "Glass", default: .clear)
    var glass: WidgetGlass

    @Parameter(title: "Appearance", default: .matchSPAI)
    var appearance: WidgetAppearance

    init() {}

    init(glass: WidgetGlass, appearance: WidgetAppearance) {
        self.glass = glass
        self.appearance = appearance
    }
}

// MARK: - Palette

/// Graphite, resolved for one color scheme.
struct WidgetPalette {
    let scheme: ColorScheme
    private var isLight: Bool { scheme == .light }

    private static func hex(_ value: UInt, _ opacity: Double = 1) -> Color {
        Color(.sRGB,
              red: Double((value >> 16) & 0xFF) / 255,
              green: Double((value >> 8) & 0xFF) / 255,
              blue: Double(value & 0xFF) / 255,
              opacity: opacity)
    }

    // Text (SPAIText)
    var primary: Color   { isLight ? Self.hex(0x1D1D1F) : Self.hex(0xFFFFFF) }
    var secondary: Color { isLight ? Self.hex(0x1D1D1F, 0.74) : Self.hex(0xFFFFFF, 0.78) }
    var tertiary: Color  { isLight ? Self.hex(0x1D1D1F, 0.62) : Self.hex(0xFFFFFF, 0.70) }

    // Strokes and quiet fills (SPAIColor.hairline / surface)
    var track: Color     { isLight ? Self.hex(0x000000, 0.10) : Self.hex(0xFFFFFF, 0.16) }
    var surface: Color   { isLight ? Self.hex(0x000000, 0.05) : Self.hex(0xFFFFFF, 0.07) }

    // Status, reserved for meaning (SPAIColor.safe / warning / critical)
    var safe: Color      { isLight ? Self.hex(0x248A3D) : Self.hex(0x30D158) }
    var warning: Color   { isLight ? Self.hex(0xA05A00) : Self.hex(0xFFD60A) }
    var critical: Color  { isLight ? Self.hex(0xD70015) : Self.hex(0xFF453A) }

    func verdictColor(_ verdict: String) -> Color {
        switch verdict {
        case "competent":      return safe
        case "needs_practice": return warning
        default:               return tertiary
        }
    }

    /// The fill behind the widget, over the system's glass.
    func background(_ glass: WidgetGlass) -> Color {
        switch (glass, isLight) {
        case (.clear, true):   return Self.hex(0xFAFAFC, 0.30)
        case (.clear, false):  return Self.hex(0x1C1C1E, 0.10)
        case (.tinted, true):  return Self.hex(0xF2F2F5, 0.72)
        case (.tinted, false): return Self.hex(0x000000, 0.45)
        case (.solid, true):   return Self.hex(0xFAFAFC)
        case (.solid, false):  return Self.hex(0x1C1C1E)
        }
    }
}

enum WidgetVerdict {
    static func label(_ verdict: String) -> String {
        switch verdict {
        case "competent":      return "Competent"
        case "needs_practice": return "Needs practice"
        default:               return "Incomplete"
        }
    }
}

// MARK: - Type

/// Type for widgets. Widgets are read from across a room, so sizes stay
/// generous and numbers use tabular digits so they don't jump as they change.
enum WidgetType {
    static let eyebrow = Font.system(size: 13, weight: .semibold)
    static let caption = Font.system(size: 13, weight: .regular)
    static let body = Font.system(size: 15, weight: .regular)
    static let bodyStrong = Font.system(size: 15, weight: .semibold)
    static let headline = Font.system(size: 19, weight: .semibold)
    static func metric(_ size: CGFloat) -> Font {
        .system(size: size, weight: .semibold, design: .default).monospacedDigit()
    }
}

// MARK: - Applying the style

struct SPAIWidgetChrome<Content: View>: View {
    let entry: SPAIEntry
    @ViewBuilder var content: (WidgetPalette) -> Content
    @Environment(\.colorScheme) private var systemScheme

    private var scheme: ColorScheme {
        switch entry.appearance {
        case .light: return .light
        case .dark:  return .dark
        case .matchSPAI:
            switch entry.snapshot.appAppearance {
            case "light": return .light
            case "dark":  return .dark
            default:      return systemScheme
            }
        }
    }

    var body: some View {
        let palette = WidgetPalette(scheme: scheme)
        content(palette)
            .foregroundStyle(palette.primary)
            .environment(\.colorScheme, scheme)
            .containerBackground(for: .widget) {
                palette.background(entry.glass)
            }
    }
}
