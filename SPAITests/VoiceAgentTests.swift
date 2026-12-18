//
//  VoiceAgentTests.swift
//  SPAITests
//
//  Voice mode's decisions: what counts as talking to SPAI, what's a command,
//  what's SPAI's own echo, what it says offline, and the steadied bare-hand
//  alarm.
//

import XCTest
@testable import SPAI

@MainActor
final class VoiceAgentTests: XCTestCase {

    // MARK: Wake phrase

    func testWakePhraseIsRecognisedInTheWaysSpeechRecognitionWritesIt() {
        for heard in ["Hey SPAI, what is this?", "hey spy what is this", "Okay spai what is this",
                      "S.P.A.I. what is this", "Spy, what is this?", "Hey Pip what is this"] {
            let result = VoiceParser.stripWakePhrase(heard)
            XCTAssertTrue(result.addressed, heard)
            XCTAssertEqual(VoiceParser.words(result.rest), ["what", "is", "this"], heard)
        }
    }

    func testNameAtTheEndAlsoCounts() {
        let result = VoiceParser.stripWakePhrase("What is this, SPAI?")
        XCTAssertTrue(result.addressed)
        XCTAssertEqual(result.rest, "What is this")
    }

    func testOrdinaryWordsAreNotTheName() {
        XCTAssertFalse(VoiceParser.stripWakePhrase("Spatula goes on the left").addressed)
        XCTAssertFalse(VoiceParser.stripWakePhrase("Hey, can you pass the tray").addressed)
        XCTAssertFalse(VoiceParser.stripWakePhrase("what is this").addressed)
    }

    // MARK: Intents

    func testNameAloneWakesSpai() {
        XCTAssertEqual(VoiceParser.interpret("Hey SPAI", inConversation: false, stepActive: false), .wake)
    }

    func testQuestionsNeedTheNameUnlessSpaiJustSpoke() {
        XCTAssertEqual(VoiceParser.interpret("I don't get it", inConversation: false, stepActive: true), .ignore)
        XCTAssertEqual(VoiceParser.interpret("I don't get it", inConversation: true, stepActive: true),
                       .question("I don't get it"))
        XCTAssertEqual(VoiceParser.interpret("Hey SPAI, what is this?", inConversation: false, stepActive: false),
                       .question("what is this?"))
    }

    func testOneStrayWordAfterSpaiSpeaksIsNotAQuestion() {
        XCTAssertEqual(VoiceParser.interpret("okay", inConversation: true, stepActive: false), .ignore)
        XCTAssertEqual(VoiceParser.interpret("yeah", inConversation: true, stepActive: false), .ignore)
    }

    func testStepCommandsWorkWithoutTheNameDuringAStep() {
        XCTAssertEqual(VoiceParser.interpret("Next.", inConversation: false, stepActive: true), .command(.next))
        XCTAssertEqual(VoiceParser.interpret("I'm done", inConversation: false, stepActive: true), .command(.next))
        XCTAssertEqual(VoiceParser.interpret("say that again", inConversation: false, stepActive: true), .command(.repeatStep))
        XCTAssertEqual(VoiceParser.interpret("Why?", inConversation: false, stepActive: true), .command(.why))
        // Not during a step, and not addressed: background chatter.
        XCTAssertEqual(VoiceParser.interpret("next", inConversation: false, stepActive: false), .ignore)
    }

    func testAQuestionContainingACommandWordIsStillAQuestion() {
        XCTAssertEqual(VoiceParser.interpret("Hey SPAI what's next", inConversation: false, stepActive: true),
                       .question("what's next"))
        XCTAssertEqual(VoiceParser.interpret("why do we open the hinges", inConversation: true, stepActive: true),
                       .question("why do we open the hinges"))
    }

    func testStopOnlyCountsWhenTalkingToSpai() {
        XCTAssertEqual(VoiceParser.interpret("stop", inConversation: true, stepActive: true), .command(.stop))
        XCTAssertEqual(VoiceParser.interpret("Hey SPAI, stop", inConversation: false, stepActive: false), .command(.stop))
        XCTAssertEqual(VoiceParser.interpret("stop", inConversation: false, stepActive: true), .ignore)
    }

    // MARK: Echo

    func testSpaisOwnVoiceIsRecognisedAsEcho() {
        let spoken = "That's a Mayo-Hegar needle holder. It grips curved needles while suturing."
        XCTAssertTrue(VoiceParser.isEcho("that's a mayo hegar needle holder", of: spoken))
        XCTAssertFalse(VoiceParser.isEcho("hey spai stop", of: spoken))
        XCTAssertFalse(VoiceParser.isEcho("wait what does suturing mean", of: spoken))
        XCTAssertFalse(VoiceParser.isEcho("anything", of: ""))
    }

    // MARK: Offline answers

    private let step = GuidedStep(instruction: "Open and unlock any hinged instruments.",
                                  condition: .manual,
                                  why: "Open hinges let the machine clean every surface.")

    func testOfflineWhatIsThisNamesTheHeldInstrument() {
        let info = InstrumentCatalog.lookup("Operating Scissors")
        let held = IdentifiedInstrument(key: info?.key ?? "", name: info?.name ?? "", confidence: 0.9,
                                        held: true, certain: true, info: info)
        XCTAssertEqual(LocalAnswers.reply(to: "what is this?", step: step, instrument: held), held.spoken)
        XCTAssertTrue(LocalAnswers.reply(to: "what's this", step: step, instrument: nil).contains("can't see"))
    }

    func testOfflineConfusionRepeatsTheStepWithTheReason() {
        let reply = LocalAnswers.reply(to: "I don't understand what to do", step: step, instrument: nil)
        XCTAssertTrue(reply.contains(step.instruction))
        XCTAssertTrue(reply.contains(step.why))
        XCTAssertEqual(LocalAnswers.reply(to: "why does it matter", step: step, instrument: nil), step.why)
    }

    func testOfflineUnknownQuestionSaysSoHonestly() {
        let reply = LocalAnswers.reply(to: "what's the weather", step: step, instrument: nil)
        XCTAssertTrue(reply.contains("instructor"))
    }

    // MARK: History

    func testHistorySkipsErrorsAndKeepsTheLastTurns() {
        var messages = [ChatMessage(role: .spai, text: "Hi")]
        for i in 0..<8 {
            messages.append(ChatMessage(role: .user, text: "q\(i)"))
            messages.append(ChatMessage(role: .error, text: "offline"))
            messages.append(ChatMessage(role: .spai, text: "a\(i)"))
        }
        let turns = ConversationHistory.turns(from: messages)
        XCTAssertEqual(turns.count, 10)
        XCTAssertFalse(turns.contains { $0.text == "offline" })
        XCTAssertEqual(turns.last, AskTurn(role: "spai", text: "a7"))
    }

    func testAskRequestLeavesOutVoiceFieldsForOlderServers() throws {
        let plain = AskRequest(question: "hi", station: "inspection", stepIndex: 0, detectionSummary: "")
        let json = try XCTUnwrap(String(data: JSONEncoder().encode(plain), encoding: .utf8))
        XCTAssertFalse(json.contains("history"))
        XCTAssertFalse(json.contains("trigger"))

        let voice = AskRequest(question: "", station: "inspection", stepIndex: 1, detectionSummary: "",
                               history: [AskTurn(role: "user", text: "hi")], trigger: "step_started")
        let encoded = try XCTUnwrap(String(data: JSONEncoder().encode(voice), encoding: .utf8))
        XCTAssertTrue(encoded.contains("\"trigger\":\"step_started\""))
        XCTAssertTrue(encoded.contains("\"history\""))
    }

    // MARK: What the camera sees, in words

    private func box(_ name: String, _ confidence: Double, _ box: [Int]) -> BackendDetection {
        BackendDetection(classId: 0, className: name, confidence: confidence, box: box)
    }

    func testSummaryNamesGlovesAndTheHeldInstrument() {
        let info = InstrumentCatalog.lookup("Operating Scissors")
        let held = IdentifiedInstrument(key: info?.key ?? "", name: "Operating Scissors", confidence: 0.91,
                                        held: true, certain: true, info: info)
        let summary = DetectionService.conversationSummary(
            hasResult: true,
            detections: [box("glove", 0.9, [0, 0, 100, 100]), box("Operating Scissors", 0.91, [80, 80, 200, 200])],
            identified: held, trayState: nil, halted: false)
        XCTAssertTrue(summary.contains("gloves on"))
        XCTAssertTrue(summary.contains("holding Operating Scissors (91% confident)"))
    }

    func testSummarySaysWhenTheModelIsUnsure() {
        let unsure = IdentifiedInstrument(key: InstrumentCatalog.genericLabel, name: "Instrument", confidence: 0.41,
                                          held: true, certain: false, info: nil)
        let summary = DetectionService.conversationSummary(
            hasResult: true, detections: [box("hand", 0.8, [0, 0, 100, 100])],
            identified: unsure, trayState: nil, halted: true)
        XCTAssertTrue(summary.contains("bare hand visible"))
        XCTAssertTrue(summary.contains("can't name yet"))
        XCTAssertTrue(summary.contains("halted"))
        XCTAssertTrue(DetectionService.conversationSummary(hasResult: false, detections: [], identified: nil,
                                                           trayState: nil, halted: false).contains("camera"))
    }

    // MARK: Bare-hand alarm

    func testOneStrayBareHandFrameDoesNotRaiseTheAlarm() {
        var debouncer = BareHandDebouncer()
        XCTAssertFalse(debouncer.ingest(bareHandSeen: true))
        XCTAssertFalse(debouncer.ingest(bareHandSeen: false))
        XCTAssertFalse(debouncer.ingest(bareHandSeen: false))
    }

    func testBareHandInTwoOfThreeFramesRaisesIt() {
        var debouncer = BareHandDebouncer()
        debouncer.ingest(bareHandSeen: true)
        debouncer.ingest(bareHandSeen: false)
        XCTAssertTrue(debouncer.ingest(bareHandSeen: true))
    }

    func testAlarmClearsOnlyAfterTwoCleanFrames() {
        var debouncer = BareHandDebouncer()
        debouncer.ingest(bareHandSeen: true)
        debouncer.ingest(bareHandSeen: true)
        XCTAssertTrue(debouncer.ingest(bareHandSeen: false))
        XCTAssertFalse(debouncer.ingest(bareHandSeen: false))
    }

    // MARK: Training photos

    func testOnlyFramesTheModelHesitatedOnAreKept() {
        let unsure = box("Operating Scissors", 0.45, [0, 0, 50, 50])
        let sure = box("Operating Scissors", 0.92, [0, 0, 50, 50])
        let noise = box("Operating Scissors", 0.10, [0, 0, 50, 50])
        let glove = box("glove", 0.40, [0, 0, 50, 50])
        XCTAssertTrue(TrainingCapture.isUnclear([unsure], identified: nil))
        XCTAssertFalse(TrainingCapture.isUnclear([sure], identified: nil))
        XCTAssertFalse(TrainingCapture.isUnclear([noise], identified: nil))
        XCTAssertFalse(TrainingCapture.isUnclear([glove], identified: nil))
        let unnamed = IdentifiedInstrument(key: InstrumentCatalog.genericLabel, name: "Instrument", confidence: 0.7,
                                           held: true, certain: false, info: nil)
        XCTAssertTrue(TrainingCapture.isUnclear([sure], identified: unnamed))
    }
}
