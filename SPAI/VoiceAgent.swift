//
//  VoiceAgent.swift
//  SPAI
//
//  Voice mode: talk with SPAI the way you'd talk with a person next to you.
//
//  When it's on, SPAI listens hands-free while the workspace is open. Say
//  "Hey SPAI, what is this?" and it answers out loud, using what the camera
//  sees and where you are in the workflow. Right after it speaks you can
//  just reply ("I don't get it", "what about the hinge?") without the name
//  again. Say "stop", or start talking over it with "Hey SPAI", and it stops.
//
//  The same conversation shows in the Ask SPAI panel, so typing and talking
//  are one thread. Answers come from the AI on the school's server, grounded
//  in the school's own steps; if the server can't be reached, SPAI falls back
//  to the step on screen and the instrument card, so it is never silent.
//

import AVFoundation
import RealityKit
import Speech
import SwiftUI

@MainActor
@Observable
final class VoiceAgent {
    static let shared = VoiceAgent()

    enum Phase: Equatable {
        /// Voice mode is off and nothing is listening.
        case off
        /// Listening for "Hey SPAI".
        case waiting
        /// Woken, or just spoke: listening for a reply without the name.
        case listening
        /// Waiting on the AI.
        case thinking
        /// Talking.
        case speaking
    }

    static let greeting = "Ask me about your current step, or hold up an instrument and ask what it is."

    // MARK: Observable state

    private(set) var phase: Phase = .off
    /// The whole conversation, typed and spoken. Shown in the Ask SPAI panel.
    private(set) var messages: [ChatMessage] = [ChatMessage(role: .spai, text: VoiceAgent.greeting)]
    /// What the microphone is hearing right now, for live captions.
    private(set) var heard = ""
    /// Why listening isn't working, in words for the user.
    private(set) var problem: String?
    /// Bumps each time a step command ("next", "repeat", "why") is heard.
    /// The guided-step panel watches this, since it owns the step checks.
    private(set) var commandRevision = 0
    private(set) var lastCommand: VoiceCommand?

    /// Voice mode, as set in Settings or the Ask SPAI panel.
    var isEnabled: Bool {
        didSet {
            UserDefaults.standard.set(isEnabled, forKey: Self.enabledKey)
            Task { await refreshListening() }
        }
    }

    /// True while voice mode is listening for the user, so other parts of
    /// the app (step voice commands) leave the microphone to it.
    var handlesVoiceCommands: Bool { isEnabled && isWorkspaceOpen }

    var isWaitingForAnswer: Bool { phase == .thinking }

    // MARK: Wiring, set by the immersive view

    @ObservationIgnored weak var appModel: AppModel?
    @ObservationIgnored weak var detection: DetectionService?
    /// Where SPAI's voice comes from in the room (Pip).
    @ObservationIgnored var speechAnchor: Entity?
    /// Shows what SPAI says in Pip's speech bubble.
    @ObservationIgnored var onSpoken: ((String) -> Void)?
    /// Shows that SPAI heard its name and is listening.
    @ObservationIgnored var onWake: (() -> Void)?

    // MARK: Private

    static let enabledKey = "voiceMode"
    /// After SPAI speaks, a reply needs no "Hey SPAI" for this long.
    private let followUpWindow: TimeInterval = 10
    /// How long SPAI may take to introduce a step before the written
    /// instruction is read instead. Nobody should wait on a network to start.
    private let introTimeout: TimeInterval = 4

    @ObservationIgnored private let listener = ContinuousListener()
    @ObservationIgnored private let client = BackendClient()
    private var isWorkspaceOpen = false
    @ObservationIgnored private var conversationUntil: Date = .distantPast
    /// A one-off question from the panel's mic button while voice mode is off.
    @ObservationIgnored private var oneShot = false
    /// What SPAI is saying, kept a few seconds after it stops so the tail
    /// of its own voice, still being recognised, isn't taken for the user.
    @ObservationIgnored private var currentlySaying = ""
    @ObservationIgnored private var speakingWatch: Task<Void, Never>?
    @ObservationIgnored private var answerTask: Task<Void, Never>?
    /// Increments for every new thing SPAI starts saying or asking, so a late
    /// answer never talks over something newer.
    @ObservationIgnored private var turn = 0

    private init() {
        isEnabled = UserDefaults.standard.bool(forKey: Self.enabledKey)
        listener.onUtterance = { [weak self] text in self?.handle(utterance: text) }
        listener.onPartial = { [weak self] text in self?.heard = text }
    }

    // MARK: - Workspace lifecycle

    func attach(appModel: AppModel, detection: DetectionService) {
        self.appModel = appModel
        self.detection = detection
    }

    func workspaceOpened() {
        isWorkspaceOpen = true
        Task { await refreshListening() }
    }

    func workspaceClosed() {
        isWorkspaceOpen = false
        stopTalking()
        speechAnchor = nil
        onSpoken = nil
        onWake = nil
        Task { await refreshListening() }
    }

    private func refreshListening() async {
        let shouldListen = (isEnabled && isWorkspaceOpen) || oneShot
        if shouldListen {
            if !listener.isRunning {
                problem = await listener.start()
            }
            if listener.isRunning, phase == .off { phase = .waiting }
        } else {
            listener.stop()
            heard = ""
            if phase == .waiting || phase == .listening { phase = .off }
        }
    }

    // MARK: - Things the user does

    /// Asks a typed (or tapped) question.
    func ask(typed question: String) {
        let trimmed = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        ask(trimmed, speakAnswer: isEnabled)
    }

    /// The panel's mic button: listen for one question now. With voice mode
    /// on, it just opens the conversation (no "Hey SPAI" needed).
    func listenNow() {
        stopTalking()
        conversationUntil = Date().addingTimeInterval(followUpWindow)
        if !(isEnabled && isWorkspaceOpen) { oneShot = true }
        phase = .listening
        Task { await refreshListening() }
    }

    /// Stops talking and listening for follow-ups. Voice mode stays on.
    func stopTalking() {
        turn += 1
        answerTask?.cancel()
        speakingWatch?.cancel()
        if SpeechManager.shared.isSpeaking { SpeechManager.shared.stop() }
        currentlySaying = ""
        conversationUntil = .distantPast
        if oneShot {
            oneShot = false
            Task { await refreshListening() }
        }
        phase = listener.isRunning ? .waiting : .off
    }

    func clearConversation() {
        stopTalking()
        messages = [ChatMessage(role: .spai, text: Self.greeting)]
    }

    // MARK: - Things SPAI says on its own

    /// Introduces a guided step in SPAI's own words. Returns false when voice
    /// mode isn't active, so the caller reads the written step as before.
    /// If the AI is slow or unreachable, the written step is read instead.
    func introduceStep(_ step: GuidedStep) -> Bool {
        guard isEnabled, isWorkspaceOpen, let appModel else { return false }
        turn += 1
        let myTurn = turn
        let station = appModel.currentStep.backendName
        let index = appModel.guidedStepIndex
        answerTask?.cancel()
        if SpeechManager.shared.isSpeaking { SpeechManager.shared.stop() }
        phase = .thinking

        answerTask = Task {
            let request = AskRequest(question: "", station: station, stepIndex: index,
                                     detectionSummary: detectionSummary, history: history(), trigger: "step_started")
            let intro = try? await self.client.ask(request, timeout: self.introTimeout)
            guard !Task.isCancelled, myTurn == self.turn,
                  appModel.currentStep.backendName == station, appModel.guidedStepIndex == index else { return }
            let line = intro?.answer.trimmingCharacters(in: .whitespacesAndNewlines)
            if let line, !line.isEmpty {
                self.messages.append(ChatMessage(role: .spai, text: line))
                self.say(line)
            } else {
                self.say(step.instruction)
            }
        }
        return true
    }

    /// Something SPAI said by itself (naming an instrument). It joins the
    /// conversation, so "what's it for?" right after makes sense.
    func noteRemark(_ text: String) {
        // An answer is on its way; that matters more than the remark.
        guard isEnabled, isWorkspaceOpen, phase != .thinking else { return }
        turn += 1
        messages.append(ChatMessage(role: .spai, text: text))
        currentlySaying = text
        phase = .speaking
        watchSpeech()
    }

    // MARK: - Hearing

    private func handle(utterance: String) {
        heard = ""
        let speaking = SpeechManager.shared.isSpeaking
        // SPAI's own voice comes back through the microphone.
        if VoiceParser.isEcho(utterance, of: currentlySaying) { return }

        let stepActive = (appModel?.stepStarted ?? false) && !(appModel?.isHalted ?? false)
        let inConversation = Date() < conversationUntil && !speaking
        let intent = VoiceParser.interpret(utterance, inConversation: inConversation || oneShot, stepActive: stepActive)

        // While SPAI is talking, only its name or "stop" cut in; anything else
        // is most likely its own voice, or someone else in the room.
        if speaking {
            let addressed = VoiceParser.stripWakePhrase(utterance).addressed
            guard addressed || intent == .command(.stop) else { return }
        }

        switch intent {
        case .ignore:
            return
        case .wake:
            stopTalking()
            conversationUntil = Date().addingTimeInterval(followUpWindow)
            phase = .listening
            onWake?()
        case .command(let command):
            handle(command, stepActive: stepActive)
        case .question(let question):
            ask(question, speakAnswer: true)
        }

        if oneShot, intent != .wake {
            oneShot = false
            Task { await refreshListening() }
        }
    }

    private func handle(_ command: VoiceCommand, stepActive: Bool) {
        switch command {
        case .stop:
            stopTalking()
        case .next, .repeatStep, .why:
            if stepActive {
                // The guided-step panel knows whether the step's check passed.
                stopTalking()
                lastCommand = command
                commandRevision += 1
            } else if command == .repeatStep, let last = messages.last(where: { $0.role == .spai }) {
                say(last.text)
            } else if command == .why || command == .repeatStep {
                ask(command == .why ? "Why?" : "Can you say that again?", speakAnswer: true)
            }
        }
    }

    // MARK: - Asking the AI

    private func ask(_ question: String, speakAnswer: Bool) {
        turn += 1
        let myTurn = turn
        answerTask?.cancel()
        if SpeechManager.shared.isSpeaking { SpeechManager.shared.stop() }

        let earlier = history()
        messages.append(ChatMessage(role: .user, text: question))
        phase = .thinking

        let station = appModel?.currentStep.backendName ?? SterileStep.decontamination.backendName
        let index = appModel?.guidedStepIndex ?? 0
        let request = AskRequest(question: question, station: station, stepIndex: index,
                                 detectionSummary: detectionSummary, history: earlier, trigger: nil)

        answerTask = Task {
            var reply: String
            var isError = false
            do {
                reply = try await client.ask(request).answer
            } catch BackendError.unauthorized {
                reply = "I need this headset connected to your school before I can answer. You can connect it from the home screen."
                isError = true
            } catch BackendError.rateLimited {
                reply = "That's a lot of questions at once. Give me a minute, then ask again."
                isError = true
            } catch {
                guard !Task.isCancelled else { return }
                reply = LocalAnswers.reply(to: question, step: currentGuidedStep,
                                           instrument: detection?.identifiedInstrument)
            }
            guard !Task.isCancelled, myTurn == self.turn else { return }
            self.messages.append(ChatMessage(role: isError ? .error : .spai, text: reply))
            if speakAnswer {
                self.say(reply)
            } else {
                self.phase = self.listener.isRunning ? .waiting : .off
            }
        }
    }

    private func history() -> [AskTurn] {
        ConversationHistory.turns(from: messages)
    }

    private var currentGuidedStep: GuidedStep? {
        guard let appModel, appModel.stepStarted else { return nil }
        let script = StationScripts.script(for: appModel.currentStep)
        guard !script.isEmpty else { return nil }
        return script[min(max(appModel.guidedStepIndex, 0), script.count - 1)]
    }

    private var detectionSummary: String {
        guard let detection else { return "" }
        return DetectionService.conversationSummary(
            hasResult: detection.hasResult,
            detections: detection.detections,
            identified: detection.identifiedInstrument,
            trayState: detection.trayState,
            halted: appModel?.isHalted ?? false
        )
    }

    // MARK: - Talking

    private func say(_ text: String) {
        currentlySaying = text
        phase = .speaking
        // Pip may be hidden; a hidden entity plays no sound, so fall back to
        // the step panel (or plain audio) then.
        let anchor = (speechAnchor?.isEnabledInHierarchy ?? false) ? speechAnchor : nil
        SpeechManager.shared.speak(text, force: true, anchor: anchor)
        onSpoken?(text)
        watchSpeech()
    }

    /// Waits for SPAI to finish talking, then hands the floor to the user.
    private func watchSpeech() {
        speakingWatch?.cancel()
        let myTurn = turn
        speakingWatch = Task {
            // Spatial speech is rendered before it plays; give it a moment to start.
            try? await Task.sleep(for: .milliseconds(600))
            while !Task.isCancelled, SpeechManager.shared.isSpeaking {
                try? await Task.sleep(for: .milliseconds(200))
            }
            guard !Task.isCancelled, myTurn == self.turn else { return }
            // Drop anything half-heard while SPAI was talking (its own voice).
            self.listener.restartSentence()
            // The floor is the user's: reply without saying "Hey SPAI".
            self.conversationUntil = Date().addingTimeInterval(self.followUpWindow)
            self.phase = self.listener.isRunning ? .listening : .off
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled, myTurn == self.turn else { return }
            self.currentlySaying = ""
            try? await Task.sleep(for: .seconds(self.followUpWindow - 3))
            guard !Task.isCancelled, myTurn == self.turn, self.phase == .listening else { return }
            self.phase = self.listener.isRunning ? .waiting : .off
        }
    }
}

// MARK: - Always-on listening

/// Listens continuously and hands over one finished sentence at a time.
///
/// A sentence is finished when the speaker pauses. Recognition then restarts
/// fresh, so each sentence is judged on its own. Recognition runs on the
/// headset where supported, so what's said in the room isn't sent to Apple.
@MainActor
final class ContinuousListener {
    var onUtterance: ((String) -> Void)?
    var onPartial: ((String) -> Void)?
    /// Pause that ends a sentence.
    var endOfSentencePause: TimeInterval = 1.0

    private(set) var isRunning = false

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let audioEngine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var pauseTimer: Task<Void, Never>?
    private var latest = ""
    /// Ignores callbacks from a recognition that has been replaced.
    private var generation = 0

    /// Starts listening. Returns a message for the user if it couldn't.
    func start() async -> String? {
        guard !isRunning else { return nil }
        guard await Self.permissionsGranted() else {
            return "SPAI needs microphone and speech recognition permission. Turn them on in Settings > Apps > SPAI."
        }
        guard let recognizer, recognizer.isAvailable else {
            return "Speech recognition isn't available right now."
        }

        // Same session setup as the headset-tested dictation fix: without it
        // the input node can report a 0 Hz format and installing the tap
        // crashes. `.mixWithOthers` keeps visionOS button feedback working.
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.allowBluetoothHFP, .mixWithOthers])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            return "Couldn't open the microphone."
        }

        let format = audioEngine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            releaseSession()
            return "The microphone isn't available right now."
        }

        isRunning = true
        beginSentence()
        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            stop()
            return "Couldn't start the microphone."
        }
        return nil
    }

    func stop() {
        guard isRunning else { return }
        isRunning = false
        generation += 1
        pauseTimer?.cancel()
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.cancel()
        task = nil
        request = nil
        latest = ""
        releaseSession()
    }

    /// Forgets the sentence in progress and starts listening afresh.
    func restartSentence() {
        guard isRunning else { return }
        pauseTimer?.cancel()
        beginSentence()
    }

    /// Starts recognizing a new sentence, on the same running microphone.
    private func beginSentence() {
        guard isRunning, let recognizer else { return }
        generation += 1
        let myGeneration = generation
        task?.cancel()
        request?.endAudio()
        latest = ""
        onPartial?("")

        let newRequest = SFSpeechAudioBufferRecognitionRequest()
        newRequest.shouldReportPartialResults = true
        newRequest.addsPunctuation = true
        newRequest.contextualStrings = ["SPAI", "Hey SPAI", "Pip", "scalpel", "forceps", "needle holder",
                                        "hemostat", "Mayo-Hegar", "Adson", "Babcock", "Halsted", "mosquito"]
        if recognizer.supportsOnDeviceRecognition {
            newRequest.requiresOnDeviceRecognition = true
        }
        request = newRequest

        let input = audioEngine.inputNode
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
            newRequest.append(buffer)
        }

        task = recognizer.recognitionTask(with: newRequest) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let isFinal = result?.isFinal ?? false
            let failed = error != nil
            Task { @MainActor in
                guard let self, self.generation == myGeneration else { return }
                if let text, !text.isEmpty {
                    self.latest = text
                    self.onPartial?(text)
                    self.armPauseTimer(for: myGeneration)
                }
                if isFinal {
                    self.finishSentence(for: myGeneration)
                } else if failed {
                    // Recognition gave up (long silence, or a hiccup). Keep
                    // what was heard; if nothing was, wait a moment before
                    // starting again so a persistent error can't spin.
                    if self.latest.isEmpty {
                        self.restartAfterPause(for: myGeneration)
                    } else {
                        self.finishSentence(for: myGeneration)
                    }
                }
            }
        }
    }

    private func armPauseTimer(for myGeneration: Int) {
        pauseTimer?.cancel()
        pauseTimer = Task { [weak self, endOfSentencePause] in
            try? await Task.sleep(for: .seconds(endOfSentencePause))
            guard !Task.isCancelled else { return }
            self?.finishSentence(for: myGeneration)
        }
    }

    private func restartAfterPause(for myGeneration: Int) {
        pauseTimer?.cancel()
        pauseTimer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled, let self, self.isRunning, self.generation == myGeneration else { return }
            self.beginSentence()
        }
    }

    private func finishSentence(for myGeneration: Int) {
        guard isRunning, generation == myGeneration else { return }
        pauseTimer?.cancel()
        let sentence = latest.trimmingCharacters(in: .whitespacesAndNewlines)
        // Recognition stops by itself after a long silence or about a minute;
        // starting a new sentence keeps it going.
        beginSentence()
        if !sentence.isEmpty { onUtterance?(sentence) }
    }

    private func releaseSession() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        try? AVAudioSession.sharedInstance().setCategory(.ambient, options: [.mixWithOthers])
    }

    private static func permissionsGranted() async -> Bool {
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in
                continuation.resume(returning: status == .authorized)
            }
        }
        let microphone = await withCheckedContinuation { continuation in
            AVAudioApplication.requestRecordPermission { allowed in
                continuation.resume(returning: allowed)
            }
        }
        return speech && microphone
    }
}
