//
//  RunInsightsTests.swift
//  SPAITests
//
//  Where a run's time went, how it compares with the student's own last
//  runs, and what Pip says to a returning student.
//

import XCTest
@testable import SPAI

@MainActor
final class RunInsightsTests: XCTestCase {

    private func at(_ seconds: Int) -> String {
        RunClock.stamp(Date(timeIntervalSince1970: 1_800_000_000 + TimeInterval(seconds)))
    }

    private func event(_ kind: String, _ step: SterileStep, _ seconds: Int) -> RunEvent {
        RunEvent(at: at(seconds), kind: kind, station: step.backendName, message: kind)
    }

    private func record(score: Int?, verdict: CompetencyResult.Verdict? = .competent, duration: Int = 300,
                        contaminations: Int = 0, learner: String? = "l1",
                        stations: [String: Int] = [:]) -> SessionRecord {
        SessionRecord(passed: verdict == .competent, contaminationCount: contaminations,
                      durationSeconds: duration, events: [], learnerID: learner, learnerName: "Maya Lopez",
                      score: score, verdict: verdict?.rawValue, stationSeconds: stations)
    }

    // MARK: - Station times

    func testStationTimesFollowStationOrder() {
        let events = [
            event("station_start", .decontamination, 0), event("station_complete", .decontamination, 90),
            event("station_start", .inspection, 100), event("station_complete", .inspection, 400)
        ]
        let times = RunInsights.stationTimes(from: events)
        XCTAssertEqual(times.map(\.step), [.decontamination, .inspection])
        XCTAssertEqual(times.map(\.seconds), [90, 300])
    }

    func testRedoCountsAllTimeSpentAtTheStation() {
        let events = [
            event("station_start", .packaging, 0), event("redo", .packaging, 60),
            event("station_start", .packaging, 70), event("station_complete", .packaging, 130)
        ]
        XCTAssertEqual(RunInsights.stationTimes(from: events).first?.seconds, 120)
    }

    func testUnfinishedStationIsLeftOut() {
        let events = [event("station_start", .sealValidation, 0)]
        XCTAssertTrue(RunInsights.stationTimes(from: events).isEmpty)
    }

    // MARK: - Comparison

    func testFirstRunSaysSo() {
        let lines = RunInsights.comparison(score: 90, durationSeconds: 300, completed: true, previous: [])
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].hasPrefix("First run"))
    }

    func testPersonalBestAndFaster() {
        let previous = [record(score: 80, duration: 400), record(score: 85, duration: 500)]
        let lines = RunInsights.comparison(score: 95, durationSeconds: 300, completed: true, previous: previous)
        XCTAssertEqual(lines.first, "New personal best. Up from 85.")
        XCTAssertEqual(lines.last, "1m 40s faster than last time.")
    }

    func testDownOnLastRunAndSmallTimeChangeIgnored() {
        let previous = [record(score: 90, duration: 300)]
        let lines = RunInsights.comparison(score: 80, durationSeconds: 310, completed: true, previous: previous)
        XCTAssertEqual(lines, ["Down 10 points on your last run (90)."])
    }

    func testIncompleteRunIsNotCompared() {
        XCTAssertTrue(RunInsights.comparison(score: 100, durationSeconds: 10, completed: false,
                                             previous: [record(score: 50)]).isEmpty)
    }

    // MARK: - Welcome back

    func testNoWelcomeForANewStudent() {
        XCTAssertNil(RunInsights.welcomeBack(name: "Maya Lopez", previous: []))
    }

    func testWelcomeMentionsGlovesAfterAContamination() {
        let text = RunInsights.welcomeBack(name: "Maya Lopez", previous: [record(score: 80, contaminations: 1)])
        XCTAssertEqual(text?.hasPrefix("Welcome back, Maya."), true)
        XCTAssertEqual(text?.contains("gloves"), true)
    }

    func testWelcomeNamesTheSlowestStationWhenPracticeIsNeeded() {
        let previous = [record(score: 70, verdict: .needsPractice,
                               stations: ["inspection": 400, "packaging": 100])]
        let text = RunInsights.welcomeBack(name: "Maya Lopez", previous: previous)
        XCTAssertEqual(text?.contains("Inspection"), true)
    }

    // MARK: - History

    func testOldRecordsDecodeAsGuestRuns() throws {
        let old = #"{"id":"6F9619FF-8B86-D011-B42D-00C04FC964FF","date":0,"passed":true,"contaminationCount":0,"durationSeconds":60,"events":[],"role":"Trainee"}"#
        let record = try JSONDecoder().decode(SessionRecord.self, from: Data(old.utf8))
        XCTAssertNil(record.learnerID)
        XCTAssertNil(record.score)
        XCTAssertTrue(record.stationSeconds.isEmpty)
    }

    func testEachStudentSeesOnlyTheirOwnRuns() {
        UserDefaults.standard.removeObject(forKey: "sessionHistory")
        let history = SessionHistory()
        history.add(record(score: 90, learner: "a"))
        history.add(record(score: 70, learner: "b"))
        history.add(record(score: 60, learner: nil))
        XCTAssertEqual(history.records(for: "a").compactMap(\.score), [90])
        XCTAssertEqual(history.records(for: nil).compactMap(\.score), [60])
        UserDefaults.standard.removeObject(forKey: "sessionHistory")
    }
}
