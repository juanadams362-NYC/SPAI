//
//  DesignTokens.swift
//  SPAI
//
//  The SPAI design system — "Graphite".
//
//  Every window and spatial panel pulls its color, type, spacing and chrome from
//  here so the product reads as one system. The brand lives in neutrals: white,
//  graphite and greys on native visionOS glass. Color is reserved for meaning —
//  green passes, amber asks for a second look, red stops the work — so when
//  something turns red it always means contamination, never decoration.
//
//  Every color here is adaptive. Panels render dark in a dim room and light in a
//  bright one (see AppearanceManager), and each token resolves to a shade that
//  keeps body text above 7:1 contrast and status colors above 4.5:1 in both.
//  Token names are kept from the earlier palette so views don't need to change.
//

import SwiftUI
import UIKit

// MARK: - Color

extension Color {
    /// sRGB hex literal, e.g. `Color(hex: 0x1D1D1F)`.
    init(hex: UInt, opacity: Double = 1) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }

    /// A color that resolves differently on light and dark panels.
    static func adaptive(light: UInt, dark: UInt, lightOpacity: Double = 1, darkOpacity: Double = 1) -> Color {
        Color(uiColor: UIColor { traits in
            let isLight = traits.userInterfaceStyle == .light
            let hex = isLight ? light : dark
            return UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: isLight ? lightOpacity : darkOpacity
            )
        })
    }

    /// Foreground ink at an opacity: white on dark panels, near-black on light ones.
    static func ink(_ opacity: Double) -> Color {
        .adaptive(light: 0x1D1D1F, dark: 0xFFFFFF, lightOpacity: opacity, darkOpacity: opacity)
    }
}

enum SPAIColor {
    // Brand — neutral. `primary` is the ink of the interface: icons, strokes,
    // progress, focus and the fill of the one primary button in a view.
    static let primary       = Color.adaptive(light: 0x1D1D1F, dark: 0xF5F5F7)
    static let primaryBright = Color.adaptive(light: 0x000000, dark: 0xFFFFFF)
    /// Quiet partner for the brand ink (secondary strokes, inactive progress).
    static let teal          = Color.adaptive(light: 0x6E6E73, dark: 0xAEAEB2)
    /// Anything AI or model-driven. Deliberately neutral: the sparkle icon says
    /// "AI", so the color doesn't have to.
    static let secondary     = Color.adaptive(light: 0x48484A, dark: 0xD1D1D6)
    static let secondaryDeep = Color.adaptive(light: 0x3A3A3C, dark: 0xAEAEB2)
    /// Informational accents that shouldn't compete with the brand.
    static let accent        = Color.adaptive(light: 0x636366, dark: 0xC7C7CC)

    // Status (reserved for meaning, never decoration). Deeper shades on light panels.
    static let safe          = Color.adaptive(light: 0x248A3D, dark: 0x30D158)
    static let warning       = Color.adaptive(light: 0xA05A00, dark: 0xFFD60A)
    static let critical      = Color.adaptive(light: 0xD70015, dark: 0xFF453A)
    static let criticalDeep  = Color.adaptive(light: 0xA50011, dark: 0xFF3B30)

    // Neutrals
    /// Glass tint behind panels.
    static let ink           = Color.adaptive(light: 0xF5F5F7, dark: 0x1C1C1E)
    /// Text and icons placed on solid fills (primary / success / danger buttons).
    static let onFill        = Color.adaptive(light: 0xFFFFFF, dark: 0x1D1D1F)
    static let neutralLight  = Color.adaptive(light: 0x3A3A3C, dark: 0xE5E5EA)
    static let neutralMid    = Color.adaptive(light: 0x6E6E73, dark: 0x8E8E93)
    static let neutralDark   = Color.adaptive(light: 0xE5E5EA, dark: 0x1C1C1E)

    // Text on glass
    static let textPrimary   = SPAIText.primary
    static let textSecondary = SPAIText.secondary
    static let textTertiary  = SPAIText.tertiary

    // Surfaces inside panels
    static let surface        = Color.adaptive(light: 0x000000, dark: 0xFFFFFF, lightOpacity: 0.05, darkOpacity: 0.07)
    static let surfaceStrong  = Color.adaptive(light: 0x000000, dark: 0xFFFFFF, lightOpacity: 0.08, darkOpacity: 0.11)
    static let hairline       = Color.adaptive(light: 0x000000, dark: 0xFFFFFF, lightOpacity: 0.09, darkOpacity: 0.12)
    static let hairlineStrong = Color.adaptive(light: 0x000000, dark: 0xFFFFFF, lightOpacity: 0.16, darkOpacity: 0.20)
}

/// Fills. Graphite is mostly flat; each "gradient" is a whisper of depth on one
/// color, kept as a gradient type so existing call sites still compile.
enum SPAIGradient {
    private static func flat(_ top: Color, _ bottom: Color) -> LinearGradient {
        LinearGradient(colors: [top, bottom], startPoint: .top, endPoint: .bottom)
    }

    /// Primary action fill.
    static let brand = flat(SPAIColor.primaryBright, SPAIColor.primary)
    /// Logo and headline accents.
    static let aurora = flat(SPAIColor.primaryBright, SPAIColor.teal)
    /// Ask SPAI / AI moments.
    static let ai = flat(SPAIColor.secondary, SPAIColor.secondaryDeep)
    static let success = flat(SPAIColor.safe, SPAIColor.safe)
    static let danger = flat(SPAIColor.critical, SPAIColor.critical)
    static let warning = flat(SPAIColor.warning, SPAIColor.warning)
}

// MARK: - Type

/// Type sizes. Panels float a metre or more away, so nothing a user is meant to read is
/// set below 13pt, and secondary text is never dimmed below 0.7. The instruction is the
/// largest text in view. Sizes scale with the user's Dynamic Type setting.
enum SPAIFont {
    private static func scaled(_ size: CGFloat, _ style: UIFont.TextStyle) -> CGFloat {
        UIFontMetrics(forTextStyle: style).scaledValue(for: size)
    }

    /// Panel section label, e.g. "Detection" (used through `spaiEyebrow()`).
    static var eyebrow: Font { .system(size: scaled(14, .footnote), weight: .semibold) }
    /// The one thing a panel is telling you.
    static var headline: Font { .system(size: scaled(21, .headline), weight: .semibold) }
    /// Spoken-length instructions — the most important words in the room.
    static var instruction: Font { .system(size: scaled(24, .title2), weight: .semibold) }
    static var body: Font { .system(size: scaled(17, .body)) }
    static var bodyStrong: Font { .system(size: scaled(17, .body), weight: .semibold) }
    static var bodyMedium: Font { .system(size: scaled(17, .body), weight: .medium) }
    static var label: Font { .system(size: scaled(15, .subheadline), weight: .medium) }
    static var callout: Font { .system(size: scaled(15, .callout)) }
    static var calloutMedium: Font { .system(size: scaled(15, .callout), weight: .medium) }
    static var caption: Font { .system(size: scaled(13, .caption1)) }
    /// Numbers that change in place: timers, counts, percentages.
    static var value: Font { .system(size: scaled(16, .callout), weight: .semibold).monospacedDigit() }
    static var button: Font { .system(size: scaled(16, .callout), weight: .semibold) }
    static var title: Font { .system(size: scaled(28, .title1), weight: .bold) }
    static var mono: Font { .system(size: scaled(13, .caption1), weight: .medium, design: .monospaced) }

    static func display(_ size: CGFloat, weight: Font.Weight = .bold) -> Font {
        .system(size: scaled(size, .largeTitle), weight: weight)
    }
    /// Big numbers: risk %, KPIs.
    static func metric(_ size: CGFloat) -> Font {
        .system(size: scaled(size, .largeTitle), weight: .bold).monospacedDigit()
    }
}

enum SPAIText {
    static let primary = Color.ink(1)
    static let secondary = Color.adaptive(light: 0x1D1D1F, dark: 0xFFFFFF, lightOpacity: 0.74, darkOpacity: 0.78)
    static let tertiary = Color.adaptive(light: 0x1D1D1F, dark: 0xFFFFFF, lightOpacity: 0.62, darkOpacity: 0.7)
}

// MARK: - Shape & space

enum SPAIRadius {
    static let xsmall: CGFloat  = 8
    static let small: CGFloat   = 12
    static let medium: CGFloat  = 18
    static let large: CGFloat   = 28
    static let window: CGFloat  = 44
    static let pill: CGFloat    = 999
}

enum SPAISpacing {
    static let xs: CGFloat  = 4
    static let s: CGFloat   = 8
    static let m: CGFloat   = 16
    static let l: CGFloat   = 24
    static let xl: CGFloat  = 32
    static let xxl: CGFloat = 40
}

// MARK: - Glass & panel chrome

struct SPAIGlass: ViewModifier {
    enum Mode { case light, dark }
    let mode: Mode
    let radius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(mode == .light ? SPAIColor.surfaceStrong : SPAIColor.surface, in: shape)
            .overlay {
                shape.strokeBorder(mode == .light ? SPAIColor.hairlineStrong : SPAIColor.hairline, lineWidth: 1)
            }
    }
}

extension View {
    /// Inset card used inside windows and panels.
    func spaiGlass(_ mode: SPAIGlass.Mode = .dark, radius: CGFloat = SPAIRadius.large) -> some View {
        modifier(SPAIGlass(mode: mode, radius: radius))
    }

    /// Guarantees a control meets the platform minimum hit-target size and shows a visible
    /// gaze-hover highlight, regardless of how small its visual content is. The extra hit area
    /// is invisible — it only widens what counts as "on" the control, it doesn't resize it.
    func spaiHitTarget(minSize: CGFloat = 44, cornerRadius: CGFloat = SPAIRadius.small) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return self
            .frame(minWidth: minSize, minHeight: minSize)
            .contentShape(shape)
            .contentShape(.hoverEffect, shape)
            .hoverEffect(.highlight)
    }

    /// Spatial panel: native visionOS glass with a graphite tint on dark panels or a
    /// frosted-paper tint on light ones. `opacity` is the user's Panel opacity setting:
    /// more tint means steadier legibility over a busy room.
    func spaiPanelBackground(opacity: Double, cornerRadius: CGFloat = SPAIRadius.large) -> some View {
        modifier(SPAIPanelBackground(opacity: opacity, cornerRadius: cornerRadius))
    }

    /// Full-window chrome for the Home, Settings and Upload windows.
    func spaiWindowBackground(cornerRadius: CGFloat = SPAIRadius.window, aurora: Bool = true) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return self
            .background { AppBackground(showsAurora: aurora) }
            .clipShape(shape)
            .glassBackgroundEffect(in: shape)
    }

    /// Small sentence-case label that sits above a section or value.
    func spaiEyebrow(_ color: Color = SPAIText.secondary) -> some View {
        self
            .font(SPAIFont.eyebrow)
            .foregroundStyle(color)
    }

    /// Standard chrome for a panel in the immersive space: glass, edge light, and the
    /// guide's spotlight.
    ///
    /// - Parameters:
    ///   - id: The panel's `PanelID`, so Pip can point at it. Pass nil for panels the
    ///     guide never targets.
    ///   - border: The panel's own alert state. Leave `.normal` unless the panel has
    ///     something urgent to say.
    func spaiPanel(_ id: String? = nil, border: BorderState = .normal) -> some View {
        modifier(SPAIPanelChrome(id: id, border: border))
    }
}

/// Glass tint for panels, resolved for the current light or dark appearance.
struct SPAIPanelBackground: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    @State private var appearance = AppearanceManager.shared
    let opacity: Double
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let isLight = colorScheme == .light
        let opacity = self.opacity * appearance.glassStyle.tintScale
        return content
            .background {
                ZStack {
                    if isLight {
                        // Frosted paper: opaque enough that dark text holds 7:1 over a bright room.
                        shape.fill(Color(hex: 0xFAFAFC).opacity(0.55 + opacity * 0.4))
                        shape.strokeBorder(Color.white.opacity(0.7), lineWidth: 1)
                    } else {
                        shape.fill(Color(hex: 0x1C1C1E).opacity(opacity * 0.62))
                        shape.fill(
                            LinearGradient(
                                colors: [Color.white.opacity(0.05), Color.white.opacity(0)],
                                startPoint: .top, endPoint: .center
                            )
                        )
                        shape.strokeBorder(Color.white.opacity(0.12), lineWidth: 1)
                    }
                }
                .animation(.easeInOut(duration: 0.6), value: isLight)
            }
            .glassBackgroundEffect(in: shape)
    }
}

/// The shared look of every immersive panel, and the one place the guide's spotlight is
/// drawn. When Pip points at a panel, that panel's edge lights up and it lifts slightly;
/// during the tour every other panel fades back, so exactly one thing in the room is
/// asking to be looked at.
struct SPAIPanelChrome: ViewModifier {
    @Environment(AppModel.self) private var appModel
    let id: String?
    let border: BorderState

    private var isSpotlit: Bool {
        guard let id else { return false }
        return appModel.spotlightPanel == id
    }

    private var isDimmed: Bool {
        appModel.isTourActive && appModel.spotlightPanel != nil && !isSpotlit
    }

    func body(content: Content) -> some View {
        content
            .spaiPanelBackground(opacity: appModel.panelOpacity)
            // A panel's own warning outranks the guide's highlight.
            .ledBorder(border == .normal && isSpotlit ? .attention : border,
                       cornerRadius: SPAIRadius.large,
                       lineWidth: isSpotlit ? 3 : 1.5)
            .scaleEffect(isSpotlit ? 1.04 : 1)
            .opacity(isDimmed ? 0.3 : 1)
            .animation(.spring(response: 0.45, dampingFraction: 0.75), value: isSpotlit)
            .animation(.easeInOut(duration: 0.35), value: isDimmed)
    }
}

// MARK: - Buttons

/// The one button style for the app.
///
/// Bright fills (`primary`, `success`, `danger`) carry dark ink text for maximum contrast and
/// are reserved for the single most important action in a view. `tinted` and `glass` are for
/// everything else, so the primary action always stands out.
struct SPAIButtonStyle: ButtonStyle {
    enum Variant {
        case primary
        case success
        case danger
        case tinted(Color)
        case glass
        case ghost
    }

    enum Size {
        case small, regular, large
    }

    var variant: Variant = .primary
    var size: Size = .regular
    var fullWidth: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        SPAIButtonBody(configuration: configuration, variant: variant, size: size, fullWidth: fullWidth)
    }
}

private struct SPAIButtonBody: View {
    let configuration: ButtonStyleConfiguration
    let variant: SPAIButtonStyle.Variant
    let size: SPAIButtonStyle.Size
    let fullWidth: Bool

    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        configuration.label
            .labelStyle(SPAIButtonLabelStyle(iconColor: iconColor, spacing: size == .large ? 12 : 8))
            .font(font)
            .lineLimit(1)
            .foregroundStyle(foreground)
            .padding(.horizontal, horizontalPadding)
            .frame(maxWidth: fullWidth ? CGFloat.infinity : nil, minHeight: height)
            .background(fill, in: shape)
            .overlay { shape.strokeBorder(stroke, lineWidth: 1) }
            .shadow(color: glow, radius: size == .large ? 18 : 10, y: 4)
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.7), value: configuration.isPressed)
            .contentShape(shape)
            .contentShape(.hoverEffect, shape)
            .hoverEffect(.highlight)
    }

    /// Bright variants fall back to quiet glass while disabled so they never look tappable.
    private var isBright: Bool {
        switch variant {
        case .primary, .success, .danger: return true
        default: return false
        }
    }

    private var fill: AnyShapeStyle {
        guard isEnabled || !isBright else { return AnyShapeStyle(SPAIColor.surface) }
        switch variant {
        case .primary:          return AnyShapeStyle(SPAIGradient.brand)
        case .success:          return AnyShapeStyle(SPAIGradient.success)
        case .danger:           return AnyShapeStyle(SPAIGradient.danger)
        case .tinted(let tint): return AnyShapeStyle(tint.opacity(isEnabled ? 0.14 : 0.06))
        case .glass:            return AnyShapeStyle(SPAIColor.surfaceStrong)
        case .ghost:            return AnyShapeStyle(Color.clear)
        }
    }

    private var stroke: Color {
        if !isEnabled { return SPAIColor.hairline }
        switch variant {
        case .primary, .success, .danger: return Color.clear
        case .tinted(let tint):           return tint.opacity(0.35)
        case .glass:                      return SPAIColor.hairlineStrong
        case .ghost:                      return Color.clear
        }
    }

    private var foreground: Color {
        if !isEnabled { return SPAIColor.textTertiary }
        return isBright ? SPAIColor.onFill : SPAIColor.textPrimary
    }

    private var iconColor: Color {
        if !isEnabled { return SPAIColor.textTertiary }
        switch variant {
        case .primary, .success, .danger: return SPAIColor.onFill
        case .tinted(let tint):           return tint
        case .glass:                      return SPAIColor.textPrimary
        case .ghost:                      return SPAIColor.primary
        }
    }

    private var glow: Color {
        guard isEnabled else { return .clear }
        switch variant {
        // Graphite buttons sit flat on the glass; only a stop action keeps a soft halo.
        case .danger:  return SPAIColor.critical.opacity(0.25)
        default:       return .clear
        }
    }

    private var font: Font {
        switch size {
        case .small:   return SPAIFont.label.weight(.semibold)
        case .regular: return SPAIFont.button
        case .large:   return .system(size: UIFontMetrics(forTextStyle: .title3).scaledValue(for: 20), weight: .semibold)
        }
    }

    private var height: CGFloat {
        switch size {
        case .small:   return 44
        case .regular: return 50
        case .large:   return 64
        }
    }

    private var horizontalPadding: CGFloat {
        switch size {
        case .small:   return 12
        case .regular: return 18
        case .large:   return 30
        }
    }

    private var radius: CGFloat {
        switch size {
        // Capsules, as on visionOS.
        case .small:   return 22
        case .regular: return 25
        case .large:   return 32
        }
    }
}

/// Lets a button color its SF Symbol independently of its title.
struct SPAIButtonLabelStyle: LabelStyle {
    var iconColor: Color
    var spacing: CGFloat = 8

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: spacing) {
            configuration.icon
                .foregroundStyle(iconColor)
            configuration.title
        }
    }
}

/// Circular icon-only button used in docks, wrist menus and the chat bar.
struct SPAIIconButtonStyle: ButtonStyle {
    var tint: Color = SPAIColor.primary
    var size: CGFloat = 44
    var filled: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        SPAIIconButtonBody(configuration: configuration, tint: tint, size: size, filled: filled)
    }
}

private struct SPAIIconButtonBody: View {
    let configuration: ButtonStyleConfiguration
    let tint: Color
    let size: CGFloat
    let filled: Bool

    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        configuration.label
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(isEnabled ? (filled ? SPAIColor.onFill : tint) : SPAIColor.textTertiary)
            .frame(width: size, height: size)
            .background(fill, in: Circle())
            .overlay { Circle().strokeBorder(filled ? Color.clear : SPAIColor.hairline, lineWidth: 1) }
            .shadow(color: (filled && isEnabled) ? Color.black.opacity(0.15) : .clear, radius: 6, y: 2)
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.7), value: configuration.isPressed)
            .contentShape(Circle())
            .contentShape(.hoverEffect, Circle())
            .hoverEffect(.highlight)
    }

    private var fill: AnyShapeStyle {
        guard isEnabled else { return AnyShapeStyle(SPAIColor.surface) }
        return filled ? AnyShapeStyle(tint) : AnyShapeStyle(SPAIColor.surfaceStrong)
    }
}

extension ButtonStyle where Self == SPAIButtonStyle {
    static func spai(
        _ variant: SPAIButtonStyle.Variant = .primary,
        size: SPAIButtonStyle.Size = .regular,
        fullWidth: Bool = false
    ) -> SPAIButtonStyle {
        SPAIButtonStyle(variant: variant, size: size, fullWidth: fullWidth)
    }
}

extension ButtonStyle where Self == SPAIIconButtonStyle {
    static func spaiIcon(tint: Color = SPAIColor.primary, size: CGFloat = 44, filled: Bool = false) -> SPAIIconButtonStyle {
        SPAIIconButtonStyle(tint: tint, size: size, filled: filled)
    }
}

// MARK: - Building blocks

/// Consistent panel header: quiet icon tile, sentence-case title, optional trailing accessory.
struct PanelHeader<Trailing: View>: View {
    let title: String
    let icon: String
    let tint: Color
    let trailing: Trailing

    init(_ title: String, icon: String, tint: Color = SPAIColor.primary, @ViewBuilder trailing: () -> Trailing) {
        self.title = title
        self.icon = icon
        self.tint = tint
        self.trailing = trailing()
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 32, height: 32)
                .background(SPAIColor.surfaceStrong, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            Text(title)
                .font(SPAIFont.label.weight(.semibold))
                .foregroundStyle(SPAIText.secondary)
                .lineLimit(1)
            Spacer(minLength: 8)
            trailing
        }
    }
}

extension PanelHeader where Trailing == EmptyView {
    init(_ title: String, icon: String, tint: Color = SPAIColor.primary) {
        self.init(title, icon: icon, tint: tint) { EmptyView() }
    }
}

/// Capsule status chip. `live` swaps the icon for a pulsing dot.
struct SPAIChip: View {
    let text: String
    var icon: String? = nil
    var tint: Color = SPAIColor.primary
    var live: Bool = false

    var body: some View {
        HStack(spacing: 6) {
            if live {
                LiveDot(color: tint, size: 7)
            } else if let icon {
                Image(systemName: icon)
                    .font(.system(size: 11, weight: .bold))
            }
            Text(text)
                .font(SPAIFont.caption.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 11)
        .padding(.vertical, 6)
        .background(SPAIColor.surfaceStrong, in: Capsule())
    }
}

/// A status dot with a soft radar pulse — used anywhere something is "live".
struct LiveDot: View {
    var color: Color
    var size: CGFloat = 8
    var animating: Bool = true

    @State private var pulse = false

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: size, height: size)
            .background {
                Circle()
                    .fill(color.opacity(0.5))
                    .scaleEffect(pulse ? 2.6 : 1)
                    .opacity(pulse ? 0 : 0.9)
            }
            .onAppear {
                guard animating, !UIAccessibility.isReduceMotionEnabled else { return }
                withAnimation(.easeOut(duration: 1.6).repeatForever(autoreverses: false)) {
                    pulse = true
                }
            }
            .accessibilityHidden(true)
    }
}

/// Compact labelled value used for environment readings and report stats.
struct MetricTile: View {
    let label: String
    let value: String
    var icon: String? = nil
    var tint: Color = SPAIColor.primary
    var valueColor: Color = SPAIColor.textPrimary
    var status: Color? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(tint)
                }
                Text(label)
                    .font(SPAIFont.caption.weight(.medium))
                    .foregroundStyle(SPAIColor.textTertiary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let status {
                    Circle()
                        .fill(status)
                        .frame(width: 7, height: 7)
                }
            }
            Text(value)
                .font(.system(size: UIFontMetrics(forTextStyle: .headline).scaledValue(for: 19), weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(valueColor)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SPAIColor.surface, in: RoundedRectangle(cornerRadius: SPAIRadius.small, style: .continuous))
    }
}

/// Hairline separator.
struct SPAIDivider: View {
    var vertical: Bool = false

    var body: some View {
        if vertical {
            Rectangle().fill(SPAIColor.hairlineStrong).frame(width: 1, height: 32)
        } else {
            Rectangle().fill(SPAIColor.hairline).frame(height: 1)
        }
    }
}

/// Three dots that breathe while SPAI is thinking.
struct TypingDots: View {
    var color: Color = SPAIColor.secondary

    @State private var animate = false

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(color)
                    .frame(width: 7, height: 7)
                    .scaleEffect(animate ? 1 : 0.55)
                    .opacity(animate ? 1 : 0.35)
                    .animation(
                        .easeInOut(duration: 0.55)
                            .repeatForever(autoreverses: true)
                            .delay(Double(index) * 0.18),
                        value: animate
                    )
            }
        }
        .onAppear { animate = true }
        .accessibilityHidden(true)
    }
}

/// Thin capsule meter for detection confidence.
struct ConfidenceBar: View {
    let value: Double
    let color: Color

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(SPAIColor.surfaceStrong)
                Capsule()
                    .fill(color)
                    .frame(width: max(6, proxy.size.width * CGFloat(min(max(value, 0), 1))))
            }
        }
        .frame(height: 6)
    }
}

// MARK: - Workflow presentation

extension SterileStep {
    /// SF Symbol shown for this station across the UI.
    var icon: String {
        switch self {
        case .decontamination: return "bubbles.and.sparkles.fill"
        case .inspection:      return "magnifyingglass"
        case .trayAssembly:    return "tray.full.fill"
        case .packaging:       return "shippingbox.fill"
        case .sealValidation:  return "checkmark.seal.fill"
        }
    }

    /// One-line description used in onboarding and the station picker.
    var summary: String {
        switch self {
        case .decontamination: return "Remove visible soil"
        case .inspection:      return "Check for damage"
        case .trayAssembly:    return "Organize instruments"
        case .packaging:       return "Prepare for sterilization"
        case .sealValidation:  return "Verify packaging integrity"
        }
    }
}
