//
//  VoiceParsing.swift
//  SPAI
//
//  The rules that turn a heard sentence into something SPAI should do.
//  Kept free of audio and UI so they can be unit tested; VoiceAgent does
//  the listening and talking.
//

import Foundation

/// A short spoken command that SPAI acts on directly, without asking the AI.
enum VoiceCommand: String, Equatable, CaseIterable {
    /// Move to the next guided step ("next", "done").
    case next
    /// Say the current step again ("repeat", "say that again").
    case repeatStep
    /// Why this step matters.
    case why
    /// Stop talking and stop listening for follow-ups ("stop", "never mind").
    case stop
}

/// What SPAI should do with something it heard.
enum VoiceIntent: Equatable {
    /// Not for SPAI: background chatter, or its own voice.
    case ignore
    /// "Hey SPAI" on its own: start listening for the question.
    case wake
    case command(VoiceCommand)
    /// Anything else addressed to SPAI goes to the AI.
    case question(String)
}

enum VoiceParser {
    /// Ways speech recognition writes "SPAI" and "Pip". The recognizer is
    /// given "SPAI" and "Pip" as hints, but still hears "spy", "spay" and
    /// friends, so all of them count.
    static let names: Set<String> = ["spai", "spy", "spay", "spa", "spie", "sbai", "pip", "pipp"]

    /// Whole-utterance commands. A command has to be the entire thing said,
    /// so "what's next?" is a question, not an order to move on.
    static let commandPhrases: [VoiceCommand: Set<String>] = [
        .next: ["next", "next step", "go next", "done", "im done", "i am done", "finished",
                "im finished", "confirm", "confirmed", "complete", "step done", "move on"],
        .repeatStep: ["repeat", "repeat that", "repeat step", "repeat the step", "again",
                      "say that again", "say it again", "one more time", "come again"],
        .why: ["why", "why is that", "why does that matter", "why this step", "why do i do this"],
        .stop: ["stop", "stop talking", "quiet", "be quiet", "shush", "never mind", "nevermind",
                "cancel", "thats all", "thanks thats all", "thank you thats all", "that is all"],
    ]

    /// Lowercased words with punctuation and apostrophes removed:
    /// "What's this?" -> ["whats", "this"].
    static func words(_ text: String) -> [String] {
        text.lowercased()
            .replacingOccurrences(of: "\u{2019}", with: "")
            .replacingOccurrences(of: "'", with: "")
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }
    }

    /// A leading "hey SPAI", "SPAI," "S.P.A.I." or "Pip", with what follows it.
    private static let wakePattern: NSRegularExpression = {
        let greeting = "(?:(?:hey|hi|ok|okay|yo|a)[\\s,.!]+)?"
        let name = "(?:s\\.?\\s?p\\.?\\s?a\\.?\\s?i\\.?|spai|spy|spay|spa|spie|sbai|pipp?)"
        // swiftlint:disable:next force_try
        return try! NSRegularExpression(pattern: "^\\s*\(greeting)\(name)(?![a-z])[\\s,.!?:;-]*",
                                        options: [.caseInsensitive])
    }()

    /// The name at the end instead: "what is this, SPAI?"
    private static let trailingNamePattern: NSRegularExpression = {
        // swiftlint:disable:next force_try
        try! NSRegularExpression(pattern: "[\\s,]+(?:hey\\s+)?(?:spai|spy|pip)[\\s.!?]*$", options: [.caseInsensitive])
    }()

    /// Splits off a leading "hey SPAI". Returns whether SPAI was addressed and
    /// the rest of what was said, in the speaker's own words.
    static func stripWakePhrase(_ text: String) -> (addressed: Bool, rest: String) {
        let range = NSRange(text.startIndex..., in: text)
        guard let match = wakePattern.firstMatch(in: text, options: [], range: range),
              let matched = Range(match.range, in: text) else {
            if let trailing = trailingNamePattern.firstMatch(in: text, options: [], range: range),
               let matched = Range(trailing.range, in: text) {
                return (true, String(text[..<matched.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines))
            }
            return (false, text.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return (true, String(text[matched.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// The command this whole utterance is, if it is one.
    static func command(in text: String) -> VoiceCommand? {
        let phrase = words(text).filter { !["please", "um", "uh"].contains($0) }.joined(separator: " ")
        guard !phrase.isEmpty else { return nil }
        for command in VoiceCommand.allCases where commandPhrases[command]?.contains(phrase) == true {
            return command
        }
        return nil
    }

    /// Decides what to do with one finished utterance.
    ///
    /// - Parameters:
    ///   - inConversation: SPAI just spoke, or was just woken, so a reply
    ///     doesn't need "hey SPAI" in front of it.
    ///   - stepActive: a guided step is running, so bare commands ("next")
    ///     count without the wake phrase, as they always have.
    static func interpret(_ heard: String, inConversation: Bool, stepActive: Bool) -> VoiceIntent {
        let (addressed, rest) = stripWakePhrase(heard)
        if addressed && words(rest).isEmpty { return .wake }
        guard !words(rest).isEmpty else { return .ignore }

        if let command = command(in: rest) {
            // Commands to move a step only mean something during a step.
            if command == .stop { return (addressed || inConversation) ? .command(.stop) : .ignore }
            if addressed || inConversation || stepActive { return .command(command) }
            return .ignore
        }
        guard addressed || inConversation else { return .ignore }
        // One stray word ("okay", "yeah") right after SPAI speaks is not a question.
        if !addressed && words(rest).count < 2 { return .ignore }
        return .question(rest)
    }

    /// True when what was heard is SPAI's own voice coming back through the
    /// microphone: most of its words are in the sentence SPAI is saying.
    static func isEcho(_ heard: String, of spoken: String) -> Bool {
        let heardWords = words(heard)
        guard !heardWords.isEmpty, !spoken.isEmpty else { return false }
        // Being addressed by name is never an echo; SPAI doesn't say its own name.
        if stripWakePhrase(heard).addressed, !words(spoken).contains(where: names.contains) { return false }
        let spokenWords = Set(words(spoken))
        let matches = heardWords.filter(spokenWords.contains).count
        return Double(matches) / Double(heardWords.count) >= 0.6
    }
}

// MARK: - Answers that don't need the server

/// What SPAI can still say when the AI can't be reached. Built only from
/// the step on screen and the instrument card, so it is never wrong, just
/// less conversational.
enum LocalAnswers {
    static func reply(to question: String, step: GuidedStep?, instrument: IdentifiedInstrument?) -> String {
        let q = " " + VoiceParser.words(question).joined(separator: " ") + " "
        func has(_ phrases: String...) -> Bool { phrases.contains { q.contains(" \($0) ") } }

        if has("what is this", "whats this", "what is that", "whats that", "what am i holding",
               "what instrument", "which instrument", "what tool", "is this a", "what do you see") {
            if let instrument { return instrument.spoken }
            return "I can't see an instrument clearly yet. Hold it up flat, in good light, a little closer."
        }
        if let step {
            if has("why", "whats the point", "what is the point", "does it matter") {
                return step.why.isEmpty ? "I don't have a note on why for this step. Your instructor can tell you more." : step.why
            }
            if has("dont understand", "dont get", "confused", "lost", "what do i do", "what should i do",
                   "what now", "whats next", "what next", "how do i", "explain", "help") {
                return "Here's the step again. \(step.instruction)" + (step.why.isEmpty ? "" : " \(step.why)")
            }
        }
        return "I can't reach my brain on the server right now, so I can only help with the step on your panel. For anything else, ask your instructor."
    }
}

// MARK: - Conversation history for the server

enum ConversationHistory {
    /// The last few turns, as the server wants them. Error bubbles are left
    /// out, and so is the opening greeting (the server drops leading SPAI
    /// turns anyway).
    static func turns(from messages: [ChatMessage], limit: Int = 10) -> [AskTurn] {
        let spoken = messages.compactMap { message -> AskTurn? in
            switch message.role {
            case .user:  return AskTurn(role: "user", text: String(message.text.prefix(1000)))
            case .spai:  return AskTurn(role: "spai", text: String(message.text.prefix(1000)))
            case .error: return nil
            }
        }
        return Array(spoken.suffix(limit))
    }
}

// MARK: - Bare-hand alarm, steadied

/// Decides when a bare hand is really there.
///
/// The contamination alarm halts the workflow and plays a loud alert, so one
/// misread frame (a glove in shadow, motion blur) must not set it off. A bare
/// hand has to be seen in at least two of the last three frames to raise it,
/// and must be gone for two frames in a row to clear it.
struct BareHandDebouncer {
    var window = 3
    var needed = 2
    var framesToClear = 2

    private(set) var confirmed = false
    private var recent: [Bool] = []

    /// Feeds one frame in. Returns the steadied answer.
    @discardableResult
    mutating func ingest(bareHandSeen: Bool) -> Bool {
        recent.append(bareHandSeen)
        if recent.count > window { recent.removeFirst(recent.count - window) }
        if !confirmed {
            confirmed = recent.filter { $0 }.count >= needed
        } else if recent.suffix(framesToClear).count == framesToClear,
                  recent.suffix(framesToClear).allSatisfy({ !$0 }) {
            confirmed = false
        }
        return confirmed
    }

    mutating func reset() {
        recent = []
        confirmed = false
    }
}
