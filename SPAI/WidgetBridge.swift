//
//  WidgetBridge.swift
//  SPAI
//
//  Keeps the SPAI widgets in step with the app. It watches AppModel with
//  Observation, so the workflow code doesn't need to know widgets exist,
//  and writes a small snapshot to the shared App Group. Writes are
//  coalesced so a burst of changes reloads the widgets once.
//

import Foundation
import Observation
import SwiftUI
import WidgetKit

@MainActor
final class WidgetBridge {
    static let shared = WidgetBridge()

    private weak var model: AppModel?
    private var runs: [WidgetRun]
    private var pendingWrite: Task<Void, Never>?
    private var lastWritten: WidgetSnapshot?

    private init() {
        runs = WidgetSnapshotStore.load().runs
    }

    /// Starts watching the model. Safe to call more than once.
    func start(_ model: AppModel) {
        guard self.model !== model else { return }
        self.model = model
        observe()
    }

    /// Called by AppModel when a run ends, so the class widget can count it.
    /// The owner is passed in because the learner may sign out right after.
    func recordRun(id: String, learner: Learner?, assessed: Bool, result: CompetencyResult?) {
        guard let result else { return }
        let run = WidgetRun(
            id: id,
            learnerID: learner?.id,
            learnerShortName: WidgetNames.shortName(learner?.name),
            score: result.score,
            verdict: result.verdict.rawValue,
            assessed: assessed && learner != nil,
            endedAt: Date()
        )
        runs.removeAll { $0.id == run.id }
        runs.insert(run, at: 0)
        if runs.count > SPAIWidgetShared.runHistoryLimit {
            runs.removeLast(runs.count - SPAIWidgetShared.runHistoryLimit)
        }
        scheduleWrite()
    }

    // MARK: - Observation

    private func observe() {
        guard let model else { return }
        withObservationTracking {
            _ = Self.snapshot(of: model, runs: runs)
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.scheduleWrite()
                self?.observe()
            }
        }
        scheduleWrite()
    }

    private func scheduleWrite() {
        pendingWrite?.cancel()
        pendingWrite = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.write()
        }
    }

    private func write() {
        guard let model else { return }
        var snapshot = Self.snapshot(of: model, runs: runs)
        // Only the timestamp changed: nothing for the widgets to redraw.
        if var previous = lastWritten {
            previous.updatedAt = snapshot.updatedAt
            if previous == snapshot { return }
        }
        snapshot.updatedAt = Date()
        guard WidgetSnapshotStore.save(snapshot) else { return }
        lastWritten = snapshot
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: - Building the snapshot

    static func snapshot(of model: AppModel, runs: [WidgetRun]) -> WidgetSnapshot {
        let audience: WidgetSnapshot.Audience
        switch model.role {
        case .supervisor, .observer: audience = .instructor
        case .technician, .trainee:  audience = model.isSignedIn ? .student : .guest
        }

        let phase: WidgetSnapshot.RunPhase
        if model.sessionComplete {
            phase = .complete
        } else if model.isHalted {
            phase = .halted
        } else if model.stepStarted {
            phase = .working
        } else {
            phase = .ready
        }

        let learner = model.learner
        return WidgetSnapshot(
            updatedAt: Date(),
            audience: audience,
            firstName: WidgetNames.firstName(learner?.name),
            learnerID: learner?.id,
            schoolName: SchoolConnection.shared.schoolName,
            phase: phase,
            currentStation: model.currentStepIndex,
            stationsCompleted: model.sessionComplete ? SterileStep.allCases.count : model.currentStepIndex,
            practice: model.runMode == .practice || !model.isSignedIn,
            runs: runs,
            runsWaitingToSend: model.pendingUploads.count,
            appAppearance: AppearanceManager.shared.colorScheme == .light ? "light" : "dark"
        )
    }
}
