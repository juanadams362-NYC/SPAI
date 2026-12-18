//
//  SPAIWidgetsBundle.swift
//  SPAIWidgets
//
//  Two widgets people can pin in the room:
//  - My Progress, for whoever is working: where they are in the five
//    stations, what's next, and how their last runs scored.
//  - Class Overview, for instructors: average score, pass rate, runs today
//    and who needs a look, from the runs finished on this headset.
//

import SwiftUI
import WidgetKit

@main
struct SPAIWidgetsBundle: WidgetBundle {
    var body: some Widget {
        ProgressWidget()
        ClassOverviewWidget()
    }
}

// MARK: - Timeline

struct SPAIEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
    let glass: WidgetGlass
    let appearance: WidgetAppearance
}

struct SPAIProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> SPAIEntry {
        SPAIEntry(date: .now, snapshot: .preview, glass: .clear, appearance: .matchSPAI)
    }

    func snapshot(for configuration: WidgetStyleIntent, in context: Context) async -> SPAIEntry {
        let stored = WidgetSnapshotStore.load()
        // The widget gallery shows sample data until the app has written any.
        let snapshot = context.isPreview && stored.updatedAt == .distantPast ? .preview : stored
        return entry(snapshot, configuration)
    }

    func timeline(for configuration: WidgetStyleIntent, in context: Context) async -> Timeline<SPAIEntry> {
        // The app reloads widgets whenever something changes. The scheduled
        // refresh only rolls "today" over and ages relative times.
        let now = Date.now
        let next = Calendar.current.nextDate(after: now, matching: DateComponents(minute: 0), matchingPolicy: .nextTime)
            ?? now.addingTimeInterval(3600)
        return Timeline(entries: [entry(WidgetSnapshotStore.load(), configuration)], policy: .after(next))
    }

    private func entry(_ snapshot: WidgetSnapshot, _ configuration: WidgetStyleIntent) -> SPAIEntry {
        SPAIEntry(date: .now, snapshot: snapshot, glass: configuration.glass, appearance: configuration.appearance)
    }
}

// MARK: - Widgets

struct ProgressWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: SPAIWidgetShared.progressKind,
                               intent: WidgetStyleIntent.self,
                               provider: SPAIProvider()) { entry in
            ProgressWidgetView(entry: entry)
        }
        .configurationDisplayName("My Progress")
        .description("Your stations, what's next, and how your last runs scored.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct ClassOverviewWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: SPAIWidgetShared.classKind,
                               intent: WidgetStyleIntent.self,
                               provider: SPAIProvider()) { entry in
            ClassOverviewWidgetView(entry: entry)
        }
        .configurationDisplayName("Class Overview")
        .description("Average score, pass rate and who needs a look, from runs on this headset.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

// MARK: - Sample data

extension WidgetSnapshot {
    /// Shown in the widget gallery and in previews.
    static var preview: WidgetSnapshot {
        let now = Date.now
        func run(_ id: String, _ learner: String, _ name: String, _ score: Int, _ verdict: String, hoursAgo: Double) -> WidgetRun {
            WidgetRun(id: id, learnerID: learner, learnerShortName: name, score: score,
                      verdict: verdict, assessed: true, endedAt: now.addingTimeInterval(-hoursAgo * 3600))
        }
        return WidgetSnapshot(
            updatedAt: now,
            audience: .student,
            firstName: "Maria",
            learnerID: "l1",
            schoolName: "Lakeside Tech",
            phase: .working,
            currentStation: 2,
            stationsCompleted: 2,
            practice: false,
            runs: [
                run("r1", "l1", "Maria G.", 92, "competent", hoursAgo: 0.5),
                run("r2", "l2", "Sam K.", 64, "needs_practice", hoursAgo: 1),
                run("r3", "l3", "Ava P.", 88, "competent", hoursAgo: 2),
                run("r4", "l1", "Maria G.", 78, "needs_practice", hoursAgo: 26),
                run("r5", "l4", "Leo W.", 95, "competent", hoursAgo: 27),
                run("r6", "l1", "Maria G.", 70, "needs_practice", hoursAgo: 50),
            ],
            runsWaitingToSend: 1,
            appAppearance: nil
        )
    }
}
