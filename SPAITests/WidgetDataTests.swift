//
//  WidgetDataTests.swift
//  SPAI
//
//  The widgets' shared data: what they show, and what they must never show.
//

import XCTest
@testable import SPAI

@MainActor
final class WidgetDataTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func run(_ id: String, learner: String?, name: String? = nil, score: Int,
                     verdict: String, assessed: Bool = true, hoursAgo: Double = 1) -> WidgetRun {
        WidgetRun(id: id, learnerID: learner, learnerShortName: name, score: score, verdict: verdict,
                  assessed: assessed, endedAt: now.addingTimeInterval(-hoursAgo * 3600))
    }

    private func snapshot(learner: String?, runs: [WidgetRun]) -> WidgetSnapshot {
        var s = WidgetSnapshot.empty
        s.learnerID = learner
        s.runs = runs
        return s
    }

    // MARK: - Names

    func testNamesAreShortened() {
        XCTAssertEqual(WidgetNames.firstName("Maria Gonzalez"), "Maria")
        XCTAssertEqual(WidgetNames.shortName("Maria Gonzalez"), "Maria G.")
        XCTAssertEqual(WidgetNames.shortName("Maria de la Cruz"), "Maria C.")
        XCTAssertEqual(WidgetNames.shortName("Maria"), "Maria")
        XCTAssertNil(WidgetNames.firstName("   "))
        XCTAssertNil(WidgetNames.shortName(nil))
    }

    // MARK: - Privacy on a shared headset

    func testStudentOnlySeesTheirOwnRuns() {
        let runs = [
            run("a", learner: "sam", score: 50, verdict: "needs_practice"),
            run("b", learner: "maria", score: 90, verdict: "competent", hoursAgo: 2),
        ]
        let s = snapshot(learner: "maria", runs: runs)
        XCTAssertEqual(s.myRuns.map(\.id), ["b"])
        XCTAssertEqual(s.myLastRun?.score, 90)
    }

    func testGuestSeesNobodysRuns() {
        let s = snapshot(learner: nil, runs: [run("a", learner: "sam", score: 50, verdict: "needs_practice")])
        XCTAssertTrue(s.myRuns.isEmpty)
        XCTAssertNil(s.myLastRun)
    }

    // MARK: - Progress

    func testNextStationAndProgress() {
        var s = WidgetSnapshot.empty
        s.currentStation = 2
        s.stationsCompleted = 2
        XCTAssertEqual(s.nextStationTitle, "Tray Assembly")
        XCTAssertEqual(s.progress, 0.4, accuracy: 0.0001)

        s.phase = .complete
        XCTAssertNil(s.nextStationTitle)

        s.phase = .ready
        s.currentStation = 99
        XCTAssertEqual(s.nextStationTitle, "Seal Validation", "out-of-range index is clamped")
    }

    func testStationTitlesMatchTheWorkflow() {
        XCTAssertEqual(SPAIWidgetShared.stationTitles, SterileStep.allCases.map(\.title))
    }

    // MARK: - Class view

    func testClassStatsUseAssessedRunsFromTheLastWeek() {
        let runs = [
            run("1", learner: "maria", name: "Maria G.", score: 90, verdict: "competent", hoursAgo: 1),
            run("2", learner: "sam", name: "Sam K.", score: 60, verdict: "needs_practice", hoursAgo: 2),
            run("3", learner: "sam", name: "Sam K.", score: 40, verdict: "incomplete", hoursAgo: 3),
            run("4", learner: nil, score: 100, verdict: "competent", assessed: false, hoursAgo: 1),
            run("5", learner: "ava", name: "Ava P.", score: 10, verdict: "needs_practice", hoursAgo: 24 * 8),
        ]
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let stats = snapshot(learner: nil, runs: runs).classStats(now: now, calendar: calendar)

        // Practice (4) and old (5) runs are left out; incomplete (3) counts
        // as a run but not toward the average or pass rate.
        XCTAssertEqual(stats.averageScore, 75)
        XCTAssertEqual(stats.passRate ?? -1, 0.5, accuracy: 0.0001)
        XCTAssertEqual(stats.learners, 2)
        XCTAssertEqual(stats.needsAttention.map(\.learnerShortName), ["Sam K."])
    }

    func testLatestRunDecidesWhoNeedsAttention() {
        let runs = [
            run("new", learner: "sam", name: "Sam K.", score: 92, verdict: "competent", hoursAgo: 1),
            run("old", learner: "sam", name: "Sam K.", score: 50, verdict: "needs_practice", hoursAgo: 5),
        ]
        let stats = snapshot(learner: nil, runs: runs).classStats(now: now)
        XCTAssertTrue(stats.needsAttention.isEmpty)
    }

    func testEmptyClassHasNoAverage() {
        let stats = WidgetSnapshot.empty.classStats(now: now)
        XCTAssertNil(stats.averageScore)
        XCTAssertNil(stats.passRate)
        XCTAssertEqual(stats.runsToday, 0)
    }

    // MARK: - Storage

    func testSnapshotRoundTripsThroughDefaults() throws {
        let suite = "WidgetDataTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        var s = WidgetSnapshot.empty
        s.firstName = "Maria"
        s.updatedAt = now
        s.runs = [run("1", learner: "maria", score: 88, verdict: "competent")]
        s.appAppearance = "light"
        XCTAssertTrue(WidgetSnapshotStore.save(s, to: defaults))
        XCTAssertEqual(WidgetSnapshotStore.load(from: defaults), s)
    }

    func testMissingOrCorruptSnapshotFallsBackToEmpty() throws {
        let suite = "WidgetDataTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        XCTAssertEqual(WidgetSnapshotStore.load(from: defaults), .empty)
        defaults.set(Data("not json".utf8), forKey: SPAIWidgetShared.snapshotKey)
        XCTAssertEqual(WidgetSnapshotStore.load(from: defaults), .empty)
    }

    func testSnapshotNeverCarriesAFullName() throws {
        let learner = Learner(id: "l1", name: "Maria Gonzalez", cohort: "A")
        let model = AppModel()
        model.signIn(learner, pin: "1234", checkedOnline: true)
        let s = WidgetBridge.snapshot(of: model, runs: [])
        let json = try XCTUnwrap(String(data: JSONEncoder.widget.encode(s), encoding: .utf8))
        XCTAssertEqual(s.firstName, "Maria")
        XCTAssertEqual(s.audience, .student)
        XCTAssertFalse(json.contains("Gonzalez"))
        XCTAssertFalse(json.contains("1234"))
        model.signOut()
    }
}
