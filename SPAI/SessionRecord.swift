//
//  SessionRecord.swift
//  SPAI
//
//  Created by AVP Student on 7/15/26.
//

import Foundation

struct SessionRecord: Codable, Identifiable {
    let id: UUID
    let date: Date
    let passed: Bool
    let contaminationCount: Int
    let durationSeconds: Int
    let events: [String]
    let role: String
    /// Who ran it. Nil for a guest. Records saved before this field existed
    /// decode as guest runs, so they never show up under a student's name.
    var learnerID: String? = nil
    var learnerName: String? = nil
    /// The headset's score and verdict, so a student can be shown how this
    /// run compares with their last one and their best.
    var score: Int? = nil
    var verdict: String? = nil
    /// Seconds spent at each station, keyed by `SterileStep.backendName`.
    var stationSeconds: [String: Int] = [:]

    init(id: UUID = UUID(), date: Date = Date(), passed: Bool,
         contaminationCount: Int, durationSeconds: Int, events: [String],
         role: String = "Technician",
         learnerID: String? = nil, learnerName: String? = nil,
         score: Int? = nil, verdict: String? = nil,
         stationSeconds: [String: Int] = [:]) {
        self.id = id
        self.date = date
        self.passed = passed
        self.contaminationCount = contaminationCount
        self.durationSeconds = durationSeconds
        self.events = events
        self.role = role
        self.learnerID = learnerID
        self.learnerName = learnerName
        self.score = score
        self.verdict = verdict
        self.stationSeconds = stationSeconds
    }

    enum CodingKeys: String, CodingKey {
        case id, date, passed, contaminationCount, durationSeconds, events, role
        case learnerID, learnerName, score, verdict, stationSeconds
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id)
        date = try c.decode(Date.self, forKey: .date)
        passed = try c.decode(Bool.self, forKey: .passed)
        contaminationCount = try c.decode(Int.self, forKey: .contaminationCount)
        durationSeconds = try c.decode(Int.self, forKey: .durationSeconds)
        events = try c.decode([String].self, forKey: .events)
        role = (try? c.decode(String.self, forKey: .role)) ?? "Technician"
        learnerID = try c.decodeIfPresent(String.self, forKey: .learnerID)
        learnerName = try c.decodeIfPresent(String.self, forKey: .learnerName)
        score = try c.decodeIfPresent(Int.self, forKey: .score)
        verdict = try c.decodeIfPresent(String.self, forKey: .verdict)
        stationSeconds = (try? c.decode([String: Int].self, forKey: .stationSeconds)) ?? [:]
    }

    var durationText: String {
        String(format: "%02d:%02d", durationSeconds / 60, durationSeconds % 60)
    }

    var dateText: String {
        date.formatted(date: .abbreviated, time: .shortened)
    }
}

@MainActor
@Observable
final class SessionHistory {
    private let key = "sessionHistory"
    private(set) var records: [SessionRecord] = []

    init() { load() }

    /// How many runs a headset keeps. A shared classroom headset adds a few
    /// a day; this is months of them without the store growing forever.
    static let limit = 200

    func add(_ record: SessionRecord) {
        records.insert(record, at: 0)
        if records.count > Self.limit { records.removeLast(records.count - Self.limit) }
        save()
    }

    /// One person's runs, newest first. A guest (nil) sees only guest runs:
    /// on a shared headset, a student must never browse a classmate's
    /// results.
    func records(for learnerID: String?) -> [SessionRecord] {
        records.filter { $0.learnerID == learnerID }
    }

    var passRate: Double {
        guard !records.isEmpty else { return 0 }
        let passed = records.filter { $0.passed }.count
        return Double(passed) / Double(records.count)
    }

    private func load() {
        guard let data = UserDefaults.standard.data(forKey: key),
              let decoded = try? JSONDecoder().decode([SessionRecord].self, from: data)
        else { return }
        records = decoded
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(records) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }
}
