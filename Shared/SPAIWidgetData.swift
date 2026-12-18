//
//  SPAIWidgetData.swift
//  Shared between the SPAI app and the SPAIWidgets extension.
//
//  The app writes one small snapshot of "what the widgets should show" into
//  the shared App Group, and the widgets only ever read it. Nothing here
//  imports SwiftUI or touches the network, so it compiles in both targets
//  and can be unit-tested on its own.
//
//  Privacy: headsets are shared by a whole class, and a widget pinned to a
//  wall stays visible to whoever is in the room. So the snapshot never holds
//  a PIN, a token, or a full name. A learner is shown by first name only,
//  and a result is only shown to the person it belongs to.
//

import Foundation

nonisolated enum SPAIWidgetShared {
    /// The App Group both targets are signed with. Must match
    /// `com.apple.security.application-groups` in both entitlements files.
    static let appGroup = "group.juanbuildstech.SPAI"
    static let snapshotKey = "widgetSnapshot.v1"

    /// Widget kinds, used by `WidgetCenter.reloadTimelines(ofKind:)`.
    static let progressKind = "app.spai.widget.progress"
    static let classKind = "app.spai.widget.class"

    /// How many finished runs the headset remembers for the class widget.
    static let runHistoryLimit = 60

    /// The stations in order, as the student widget lists them. Kept here
    /// (not read from `SterileStep`) so the extension doesn't need AppModel.
    static let stationTitles = [
        "Decontamination", "Inspection", "Tray Assembly", "Packaging", "Seal Validation"
    ]
}

/// One finished run, as the widgets remember it.
nonisolated struct WidgetRun: Codable, Equatable, Identifiable {
    var id: String
    /// Roster id of the learner, or nil for a guest or practice run.
    var learnerID: String?
    /// Short display name ("Maria G."), or nil for a guest.
    var learnerShortName: String?
    var score: Int
    /// `competent`, `needs_practice` or `incomplete`.
    var verdict: String
    var assessed: Bool
    var endedAt: Date

    var passed: Bool { verdict == "competent" }
}

/// Everything the widgets need, written by the app whenever it changes.
nonisolated struct WidgetSnapshot: Codable, Equatable {
    enum Audience: String, Codable {
        /// A trainee or technician working through stations.
        case student
        /// A supervisor or observer: shows the class view first.
        case instructor
        /// Nobody signed in.
        case guest
    }

    enum RunPhase: String, Codable {
        /// Signed in, no station started yet.
        case ready
        /// A station is under way.
        case working
        /// Stopped for contamination; waiting for an acknowledgement.
        case halted
        /// All stations done.
        case complete
    }

    var updatedAt: Date
    var audience: Audience
    /// First name of whoever is signed in, never the full name.
    var firstName: String?
    /// Roster id of whoever is signed in (opaque, used to match runs).
    var learnerID: String?
    var schoolName: String?

    var phase: RunPhase
    /// Index into `SPAIWidgetShared.stationTitles` of the current station.
    var currentStation: Int
    var stationsCompleted: Int
    var practice: Bool

    /// Runs this headset has finished, newest first.
    var runs: [WidgetRun]
    /// Finished assessed runs still waiting to reach the server.
    var runsWaitingToSend: Int
    /// "light" or "dark": what SPAI's own panels are showing (Automatic
    /// follows the room's light). Widgets set to "Match SPAI" use it.
    var appAppearance: String? = nil

    static let empty = WidgetSnapshot(
        updatedAt: .distantPast, audience: .guest, firstName: nil, learnerID: nil,
        schoolName: nil, phase: .ready, currentStation: 0, stationsCompleted: 0,
        practice: true, runs: [], runsWaitingToSend: 0, appAppearance: nil
    )

    var stationCount: Int { SPAIWidgetShared.stationTitles.count }

    /// The station to do next, or nil once the run is complete.
    var nextStationTitle: String? {
        guard phase != .complete else { return nil }
        let titles = SPAIWidgetShared.stationTitles
        return titles[min(max(currentStation, 0), titles.count - 1)]
    }

    var progress: Double {
        guard stationCount > 0 else { return 0 }
        return min(1, Double(stationsCompleted) / Double(stationCount))
    }

    /// Runs that belong to whoever is signed in now. A guest only sees
    /// practice runs from this sign-in (none are kept), so a student never
    /// sees the person before them.
    var myRuns: [WidgetRun] {
        guard let learnerID else { return [] }
        return runs.filter { $0.learnerID == learnerID }
    }

    var myLastRun: WidgetRun? { myRuns.first }

    // MARK: - Class view

    /// Assessed runs from the last `days` days, as of `now`.
    func classRuns(within days: Int = 7, now: Date = Date()) -> [WidgetRun] {
        let cutoff = now.addingTimeInterval(-Double(days) * 86_400)
        return runs.filter { $0.assessed && $0.endedAt >= cutoff }
    }

    func classStats(within days: Int = 7, now: Date = Date(), calendar: Calendar = .current) -> ClassStats {
        ClassStats(runs: classRuns(within: days, now: now), now: now, calendar: calendar)
    }
}

/// Class numbers for the instructor widget, from runs on this headset.
nonisolated struct ClassStats: Equatable {
    var averageScore: Int?
    var passRate: Double?
    var runsToday: Int
    var learners: Int
    /// Most recent run per learner whose latest result needs a look.
    var needsAttention: [WidgetRun]

    init(runs: [WidgetRun], now: Date = Date(), calendar: Calendar = .current) {
        let scored = runs.filter { $0.verdict != "incomplete" }
        averageScore = scored.isEmpty ? nil
            : Int((Double(scored.map(\.score).reduce(0, +)) / Double(scored.count)).rounded())
        passRate = scored.isEmpty ? nil
            : Double(scored.filter(\.passed).count) / Double(scored.count)
        runsToday = runs.filter { calendar.isDate($0.endedAt, inSameDayAs: now) }.count

        var latest: [String: WidgetRun] = [:]
        for run in runs {
            let key = run.learnerID ?? run.id
            if let seen = latest[key], seen.endedAt >= run.endedAt { continue }
            latest[key] = run
        }
        learners = latest.count
        needsAttention = latest.values
            .filter { !$0.passed }
            .sorted { $0.endedAt > $1.endedAt }
    }
}

nonisolated enum WidgetNames {
    /// "Maria Gonzalez" → "Maria". Blank names come back nil.
    static func firstName(_ full: String?) -> String? {
        guard let parts = full?.split(whereSeparator: \.isWhitespace), let first = parts.first else { return nil }
        return String(first)
    }

    /// "Maria Gonzalez" → "Maria G.", "Maria" → "Maria".
    static func shortName(_ full: String?) -> String? {
        guard let parts = full?.split(whereSeparator: \.isWhitespace), let first = parts.first else { return nil }
        guard parts.count > 1, let initial = parts.last?.first else { return String(first) }
        return "\(first) \(initial)."
    }
}

/// Reads and writes the snapshot in the App Group's shared defaults.
nonisolated enum WidgetSnapshotStore {
    static var sharedDefaults: UserDefaults? { UserDefaults(suiteName: SPAIWidgetShared.appGroup) }

    static func load(from defaults: UserDefaults? = WidgetSnapshotStore.sharedDefaults) -> WidgetSnapshot {
        guard let data = defaults?.data(forKey: SPAIWidgetShared.snapshotKey),
              let snapshot = try? JSONDecoder.widget.decode(WidgetSnapshot.self, from: data)
        else { return .empty }
        return snapshot
    }

    @discardableResult
    static func save(_ snapshot: WidgetSnapshot, to defaults: UserDefaults? = WidgetSnapshotStore.sharedDefaults) -> Bool {
        guard let defaults, let data = try? JSONEncoder.widget.encode(snapshot) else { return false }
        defaults.set(data, forKey: SPAIWidgetShared.snapshotKey)
        return true
    }
}

extension JSONEncoder {
    nonisolated static var widget: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        return encoder
    }
}

extension JSONDecoder {
    nonisolated static var widget: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return decoder
    }
}
