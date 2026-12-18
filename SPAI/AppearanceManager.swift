//
//  AppearanceManager.swift
//  SPAI
//
//  Decides whether SPAI's panels and windows are dark or light.
//
//  Glass that reads well in a dim room turns muddy against a bright, white
//  wall, and the reverse. So in Automatic mode SPAI samples the headset's main
//  camera every couple of seconds and switches panels to the light appearance
//  when the room is bright, and back to dark when it dims. A wide band between
//  the two thresholds keeps panels from flickering when the light is borderline.
//
//  When the camera isn't available (Simulator, no enterprise license, camera
//  not started yet) Automatic stays dark, which is the visionOS default.
//

import SwiftUI
import CoreImage
import CoreVideo

enum SPAIAppearanceMode: String, CaseIterable, Identifiable {
    case automatic, light, dark

    var id: String { rawValue }

    var title: String {
        switch self {
        case .automatic: return "Automatic"
        case .light:     return "Light"
        case .dark:      return "Dark"
        }
    }

    var detail: String {
        switch self {
        case .automatic: return "Follows the light in the room"
        case .light:     return "Best in bright rooms"
        case .dark:      return "Best in dim rooms"
        }
    }
}

/// How much the glass is tinted, like the Clear / Tinted choice on Apple's own
/// platforms. Clear lets more of the room through; Tinted is steadier to read.
enum SPAIGlassStyle: String, CaseIterable, Identifiable {
    case clear, tinted

    var id: String { rawValue }
    var title: String { self == .clear ? "Clear" : "Tinted" }

    /// Multiplier on the panel tint.
    var tintScale: Double { self == .clear ? 0.55 : 1 }
}

@MainActor
@Observable
final class AppearanceManager {
    static let shared = AppearanceManager()

    private static let modeKey = "spaiAppearanceMode"
    private static let glassKey = "spaiGlassStyle"

    /// Clear or tinted glass, chosen in Settings.
    var glassStyle: SPAIGlassStyle {
        didSet { UserDefaults.standard.set(glassStyle.rawValue, forKey: Self.glassKey) }
    }

    /// The user's choice in Settings.
    var mode: SPAIAppearanceMode {
        didSet { UserDefaults.standard.set(mode.rawValue, forKey: Self.modeKey) }
    }

    /// Average scene brightness, 0 (black) to 1 (white), from the last camera sample.
    private(set) var roomBrightness: Double?

    /// Automatic mode's current verdict.
    private(set) var roomIsBright = false

    /// Above this the room counts as bright; below `darkBelow` it counts as dim again.
    private let brightAbove = 0.58
    private let darkBelow = 0.42
    private let sampleInterval: TimeInterval = 2
    private var lastSample: Date = .distantPast
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false, .cacheIntermediates: false])

    private init() {
        let stored = UserDefaults.standard.string(forKey: Self.modeKey)
        mode = stored.flatMap(SPAIAppearanceMode.init(rawValue:)) ?? .automatic
        glassStyle = UserDefaults.standard.string(forKey: Self.glassKey)
            .flatMap(SPAIGlassStyle.init(rawValue:)) ?? .tinted
    }

    /// The scheme every SPAI panel and window renders in.
    var colorScheme: ColorScheme {
        switch mode {
        case .light:     return .light
        case .dark:      return .dark
        case .automatic: return roomIsBright ? .light : .dark
        }
    }

    /// Feed camera frames here; it samples at most every couple of seconds.
    func observe(_ buffer: CVReadOnlyPixelBuffer) {
        let now = Date()
        guard now.timeIntervalSince(lastSample) >= sampleInterval else { return }
        lastSample = now

        let luma = buffer.withUnsafeBuffer { pixelBuffer in
            averageLuma(of: CIImage(cvPixelBuffer: pixelBuffer))
        }
        guard let luma else { return }
        update(brightness: luma)
    }

    /// Exposed for tests and previews.
    func update(brightness: Double) {
        roomBrightness = brightness
        if roomIsBright, brightness < darkBelow {
            withAnimation(.easeInOut(duration: 0.6)) { roomIsBright = false }
        } else if !roomIsBright, brightness > brightAbove {
            withAnimation(.easeInOut(duration: 0.6)) { roomIsBright = true }
        }
    }

    private func averageLuma(of image: CIImage) -> Double? {
        guard let filter = CIFilter(name: "CIAreaAverage") else { return nil }
        filter.setValue(image, forKey: kCIInputImageKey)
        filter.setValue(CIVector(cgRect: image.extent), forKey: kCIInputExtentKey)
        guard let output = filter.outputImage else { return nil }

        var pixel = [UInt8](repeating: 0, count: 4)
        ciContext.render(output,
                         toBitmap: &pixel,
                         rowBytes: 4,
                         bounds: CGRect(x: 0, y: 0, width: 1, height: 1),
                         format: .RGBA8,
                         colorSpace: CGColorSpaceCreateDeviceRGB())
        // Rec. 709 luma.
        let r = Double(pixel[0]) / 255, g = Double(pixel[1]) / 255, b = Double(pixel[2]) / 255
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
}

extension View {
    /// Renders this view, and everything inside it, in SPAI's current light or
    /// dark appearance.
    func spaiAppearance() -> some View {
        modifier(SPAIAppearanceModifier())
    }
}

private struct SPAIAppearanceModifier: ViewModifier {
    @State private var appearance = AppearanceManager.shared

    func body(content: Content) -> some View {
        content.environment(\.colorScheme, appearance.colorScheme)
    }
}

/// The Appearance choice, ready to drop into Settings.
struct AppearanceSettingsSection: View {
    @State private var appearance = AppearanceManager.shared

    var body: some View {
        VStack(alignment: .leading, spacing: SPAISpacing.s) {
            Text("Appearance")
                .font(SPAIFont.label)
                .foregroundStyle(SPAIText.primary)
            Picker("Appearance", selection: $appearance.mode) {
                ForEach(SPAIAppearanceMode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            Text(appearance.mode.detail)
                .font(SPAIFont.caption)
                .foregroundStyle(SPAIText.secondary)

            Text("Glass")
                .font(SPAIFont.label)
                .foregroundStyle(SPAIText.primary)
                .padding(.top, SPAISpacing.s)
            Picker("Glass", selection: $appearance.glassStyle) {
                ForEach(SPAIGlassStyle.allCases) { style in
                    Text(style.title).tag(style)
                }
            }
            .pickerStyle(.segmented)
            Text(appearance.glassStyle == .clear
                 ? "Panels let more of the room show through"
                 : "Panels are darker or lighter for steadier reading")
                .font(SPAIFont.caption)
                .foregroundStyle(SPAIText.secondary)
        }
    }
}
