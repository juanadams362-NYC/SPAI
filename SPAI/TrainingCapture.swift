//
//  TrainingCapture.swift
//  SPAI
//
//  Saves camera frames the instrument model wasn't sure about, so they can
//  be labelled and used to train the next model.
//
//  The instrument model was trained on photos of a tray and synthetic
//  composites. It has never seen a real instrument in a gloved hand through
//  the headset camera, which is exactly where it is weakest. The frames it
//  hesitates on are the most useful training photos there are.
//
//  Off by default. Photos stay on this headset until someone shares them from
//  Settings (AirDrop to a Mac, for example). Nothing is uploaded.
//

import Foundation
import UIKit

@MainActor
@Observable
final class TrainingCapture {
    static let shared = TrainingCapture()

    static let enabledKey = "captureUnclearFrames"

    var isEnabled: Bool {
        didSet { UserDefaults.standard.set(isEnabled, forKey: Self.enabledKey) }
    }

    /// Photos saved so far.
    private(set) var savedCount = 0

    /// At most one photo this often, so one long hesitation isn't 100 copies
    /// of the same frame.
    var minimumInterval: TimeInterval = 3
    /// Stops saving at this many, so it can never fill the headset.
    var limit = 300

    @ObservationIgnored private var lastSaved: Date = .distantPast

    private init() {
        isEnabled = UserDefaults.standard.bool(forKey: Self.enabledKey)
        savedCount = Self.countSaved()
    }

    /// The folder photos go in: Documents/TrainingCaptures.
    static var folder: URL {
        URL.documentsDirectory.appendingPathComponent("TrainingCaptures", isDirectory: true)
    }

    // MARK: - Deciding

    /// Lowest confidence worth keeping: below this it's usually not an
    /// instrument at all.
    static let floor = 0.25

    /// True when the model saw something instrument-like but wasn't sure
    /// enough to name it. Pure, for tests.
    static func isUnclear(_ detections: [BackendDetection], identified: IdentifiedInstrument?) -> Bool {
        if let identified, !identified.certain { return true }
        return detections.contains {
            DetectionService.isInstrumentClass($0.className)
                && $0.confidence >= floor
                && $0.confidence < InstrumentCatalog.identifyThreshold
        }
    }

    // MARK: - Saving

    /// Looks at one frame and keeps it if it's a good training photo.
    func consider(image: UIImage, detections: [BackendDetection], identified: IdentifiedInstrument?,
                  station: String?, at now: Date = Date()) {
        guard isEnabled, savedCount < limit,
              now.timeIntervalSince(lastSaved) >= minimumInterval,
              Self.isUnclear(detections, identified: identified) else { return }
        lastSaved = now

        let stamp = Self.fileStamp(now)
        let sidecar = CaptureNote(
            capturedAt: ISO8601DateFormatter().string(from: now),
            station: station,
            imageWidth: Int(image.size.width * image.scale),
            imageHeight: Int(image.size.height * image.scale),
            detections: detections.map {
                CaptureNote.Box(label: $0.className, key: $0.key, confidence: $0.confidence, box: $0.box)
            }
        )
        guard let jpeg = image.jpegData(compressionQuality: 0.85),
              let json = try? JSONEncoder.pretty.encode(sidecar) else { return }
        savedCount += 1

        let folder = Self.folder
        Task.detached(priority: .utility) {
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try jpeg.write(to: folder.appendingPathComponent("\(stamp).jpg"), options: .atomic)
                try json.write(to: folder.appendingPathComponent("\(stamp).json"), options: .atomic)
            } catch {
                print("[TrainingCapture] couldn't save \(stamp): \(error)")
            }
        }
    }

    // MARK: - Sharing and clearing

    /// A zip of every saved photo and its note, ready to share. Nil if
    /// there's nothing to share.
    func makeArchive() -> URL? {
        guard Self.countSaved() > 0 else { return nil }
        var result: URL?
        var coordinationError: NSError?
        // Asking to read a folder "for uploading" makes the system zip it.
        NSFileCoordinator().coordinate(readingItemAt: Self.folder, options: [.forUploading],
                                       error: &coordinationError) { zipped in
            let destination = FileManager.default.temporaryDirectory
                .appendingPathComponent("SPAI-training-photos-\(Self.fileStamp(Date())).zip")
            try? FileManager.default.removeItem(at: destination)
            if (try? FileManager.default.copyItem(at: zipped, to: destination)) != nil {
                result = destination
            }
        }
        if let coordinationError { print("[TrainingCapture] zip failed: \(coordinationError)") }
        return result
    }

    func deleteAll() {
        try? FileManager.default.removeItem(at: Self.folder)
        savedCount = 0
    }

    private static func countSaved() -> Int {
        let files = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return files.filter { $0.hasSuffix(".jpg") }.count
    }

    private static func fileStamp(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyyMMdd-HHmmss-SSS"
        return formatter.string(from: date)
    }
}

/// Saved next to each photo: what the model thought it saw. The training
/// scripts read it to pre-fill labels.
struct CaptureNote: Codable {
    struct Box: Codable {
        let label: String
        let key: String?
        let confidence: Double
        /// [x1, y1, x2, y2] in image pixels.
        let box: [Int]
    }

    let capturedAt: String
    let station: String?
    let imageWidth: Int
    let imageHeight: Int
    let detections: [Box]

    enum CodingKeys: String, CodingKey {
        case station, detections
        case capturedAt = "captured_at"
        case imageWidth = "image_width"
        case imageHeight = "image_height"
    }
}

private extension JSONEncoder {
    static var pretty: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }
}
