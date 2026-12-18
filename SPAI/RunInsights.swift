//
//  RunInsights.swift
//  SPAI
//
//  Turns the record of a run into the few things worth telling a student:
//  where their time went, and how this run compares with their own last one
//  and their best. Everything here is worked out on the headset from runs it
//  has already seen, so it shows offline and needs no AI service.
//

import Foundation

struct StationTime: Equatable, Identifiable {
    let step: SterileStep
    let seconds: Int
    var id: Int { step.rawValue }
}

enum RunInsights {

    // MARK: - Where the time went

    /// Seconds from each station's first start to its completion, in
    /// station order. A station that was started more than once (redo, or
    /// a tray sent back) counts all of its time, because all of it was
    /// spent there.
    static func stationTimes(from events: [RunEvent]) -> [StationTime] {
        let parser = ISO8601DateFormatter()
        var open: [String: Date] = [:]
        var totals: [String: Int] = [:]

        for event in events {
            guard let station = event.station, let at = parser.date(from: event.at) else { continue }
            switch event.kind {
            case "station_start":
                if open[station] == nil { open[station] = at }
            case "station_complete", "send_back", "redo":
                guard let started = open.removeValue(forKey: station) else { continue }
                totals[station, default: 0] += max(0, Int(at.timeIntervalSince(started).rounded()))
            default:
                continue
            }
        }

        return SterileStep.allCases.compactMap { step in
            totals[step.backendName].map { StationTime(step: step, seconds: $0) }
        }
    }

    static func stationSeconds(from events: [RunEvent]) -> [String: Int] {
        Dictionary(uniqueKeysWithValues: stationTimes(from: events).map { ($0.step.backendName, $0.seconds) })
    }

    // MARK: - Compared with their own runs

    /// One-line comparisons with the learner's earlier runs on this headset.
    /// `previous` is newest first and must not include the run itself.
    static func comparison(score: Int, durationSeconds: Int, completed: Bool,
                           previous: [SessionRecord]) -> [String] {
        guard completed else { return [] }
        let scored = previous.filter { $0.score != nil }
        guard let last = scored.first, let lastScore = last.score else {
            return previous.isEmpty ? ["First run on record. Your next one will be compared with this."] : []
        }

        var lines: [String] = []
        let best = scored.compactMap(\.score).max() ?? lastScore
        if score > best {
            lines.append("New personal best. Up from \(best).")
        } else if score > lastScore {
            lines.append("Up \(score - lastScore) points on your last run.")
        } else if score < lastScore {
            lines.append("Down \(lastScore - score) points on your last run (\(lastScore)).")
        } else {
            lines.append("Same score as your last run.")
        }

        let difference = last.durationSeconds - durationSeconds
        if abs(difference) >= 15 {
            lines.append(difference > 0
                         ? "\(duration(difference)) faster than last time."
                         : "\(duration(-difference)) slower than last time.")
        }
        return lines
    }

    /// The station this learner spends longest on, across their recent
    /// runs. Nil until there's enough to say something fair.
    static func slowestStation(in records: [SessionRecord], lookingAt count: Int = 5) -> SterileStep? {
        let recent = records.prefix(count).filter { !$0.stationSeconds.isEmpty }
        guard !recent.isEmpty else { return nil }
        var totals: [String: Int] = [:]
        for record in recent {
            for (station, seconds) in record.stationSeconds { totals[station, default: 0] += seconds }
        }
        guard let slowest = totals.max(by: { $0.value < $1.value }) else { return nil }
        return SterileStep.allCases.first { $0.backendName == slowest.key }
    }

    // MARK: - Welcome back

    /// What Pip says when a returning student opens the workspace: one
    /// thing from their own history, so the guide feels like it knows them.
    /// Nil for someone with no runs yet.
    static func welcomeBack(name: String, previous: [SessionRecord]) -> String? {
        guard let last = previous.first else { return nil }
        let first = name.split(separator: " ").first.map(String.init) ?? name

        if last.contaminationCount > 0 {
            return "Welcome back, \(first). Last time a bare hand stopped the run, so check your gloves before each station."
        }
        if let verdict = last.verdict, verdict == CompetencyResult.Verdict.needsPractice.rawValue,
           let slow = slowestStation(in: previous) {
            return "Welcome back, \(first). \(slow.title) has been taking you longest. Take it steady there."
        }
        if let score = last.score {
            let best = previous.compactMap(\.score).max() ?? score
            return score >= best
                ? "Welcome back, \(first). Your last run was your best yet, \(score). Let's keep it there."
                : "Welcome back, \(first). Your best is \(best). Let's beat it."
        }
        return "Welcome back, \(first)."
    }

    // MARK: - Formatting

    /// "45s", "2m 05s".
    static func duration(_ seconds: Int) -> String {
        let seconds = max(0, seconds)
        if seconds < 60 { return "\(seconds)s" }
        return String(format: "%dm %02ds", seconds / 60, seconds % 60)
    }
}
