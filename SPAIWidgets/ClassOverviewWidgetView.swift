//
//  ClassOverviewWidgetView.swift
//  SPAIWidgets
//
//  "Class Overview": for instructors. Numbers come from assessed runs
//  finished on this headset in the last seven days, and the widget says so,
//  so nobody mistakes it for the whole class's record on the dashboard.
//  Learners appear as first name and last initial.
//

import SwiftUI
import WidgetKit

struct ClassOverviewWidgetView: View {
    let entry: SPAIEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.levelOfDetail) private var levelOfDetail

    private var snapshot: WidgetSnapshot { entry.snapshot }
    private var stats: ClassStats { snapshot.classStats(now: entry.date) }
    private var far: Bool { levelOfDetail == .simplified }

    var body: some View {
        SPAIWidgetChrome(entry: entry) { palette in
            switch family {
            case .systemSmall:  small(palette)
            case .systemMedium: medium(palette)
            default:            large(palette)
            }
        }
    }

    // MARK: - Sizes

    private func small(_ palette: WidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if !far { WidgetHeader(palette: palette, trailing: "Class") }
            Spacer(minLength: 0)
            StatTile(palette: palette, value: average, label: "Average score", size: far ? 56 : 44)
            Spacer(minLength: 0)
            if !far {
                Text(runsTodayText)
                    .font(WidgetType.bodyStrong)
                    .foregroundStyle(palette.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func medium(_ palette: WidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if !far { WidgetHeader(palette: palette, trailing: scopeText) }
            HStack(alignment: .top, spacing: 0) {
                StatTile(palette: palette, value: average, label: "Average", size: far ? 40 : 30)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StatTile(palette: palette, value: passRate, label: "Competent", size: far ? 40 : 30)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StatTile(palette: palette, value: "\(stats.runsToday)", label: "Runs today", size: far ? 40 : 30)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !far {
                Spacer(minLength: 0)
                attentionLine(palette)
            }
        }
    }

    private func large(_ palette: WidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            WidgetHeader(palette: palette, trailing: scopeText)
            HStack(alignment: .top, spacing: 0) {
                StatTile(palette: palette, value: average, label: "Average", size: far ? 42 : 34)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StatTile(palette: palette, value: passRate, label: "Competent", size: far ? 42 : 34)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StatTile(palette: palette, value: "\(stats.learners)", label: "Learners", size: far ? 42 : 34)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if far {
                Spacer(minLength: 0)
                attentionLine(palette)
            } else {
                recentRuns(palette)
                Spacer(minLength: 0)
                footer(palette)
            }
        }
    }

    // MARK: - Pieces

    private var average: String { stats.averageScore.map(String.init) ?? "–" }

    private var passRate: String {
        guard let rate = stats.passRate else { return "–" }
        return rate.formatted(.percent.precision(.fractionLength(0)))
    }

    private var runsTodayText: String {
        stats.runsToday == 1 ? "1 run today" : "\(stats.runsToday) runs today"
    }

    private var scopeText: String { "This headset · 7 days" }

    @ViewBuilder
    private func attentionLine(_ palette: WidgetPalette) -> some View {
        let names = stats.needsAttention.compactMap(\.learnerShortName)
        if snapshot.classRuns(now: entry.date).isEmpty {
            Text("No assessed runs this week")
                .font(WidgetType.body)
                .foregroundStyle(palette.secondary)
        } else if names.isEmpty {
            Label("Everyone's on track", systemImage: "checkmark.circle.fill")
                .font(far ? WidgetType.headline : WidgetType.body)
                .foregroundStyle(palette.safe)
        } else {
            Label {
                Text("Needs a look: \(names.prefix(3).joined(separator: ", "))\(names.count > 3 ? " +\(names.count - 3)" : "")")
                    .lineLimit(1)
            } icon: {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(palette.warning)
            }
            .font(far ? WidgetType.headline : WidgetType.body)
        }
    }

    @ViewBuilder
    private func recentRuns(_ palette: WidgetPalette) -> some View {
        let runs = Array(snapshot.classRuns(now: entry.date).prefix(5))
        VStack(alignment: .leading, spacing: 0) {
            Text("Recent runs")
                .font(WidgetType.eyebrow)
                .foregroundStyle(palette.secondary)
                .padding(.bottom, 8)
            if runs.isEmpty {
                Text("Assessed runs finished on this headset show up here.")
                    .font(WidgetType.body)
                    .foregroundStyle(palette.secondary)
            }
            ForEach(Array(runs.enumerated()), id: \.element.id) { index, run in
                if index > 0 { Divider().overlay(palette.track) }
                HStack(spacing: 10) {
                    Circle().fill(palette.verdictColor(run.verdict)).frame(width: 8, height: 8)
                    Text(run.learnerShortName ?? "Learner")
                        .font(WidgetType.bodyStrong)
                        .lineLimit(1)
                    Text(run.endedAt, style: .relative)
                        .font(WidgetType.caption)
                        .foregroundStyle(palette.tertiary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text("\(run.score)")
                        .font(WidgetType.metric(17))
                }
                .padding(.vertical, 6)
                .accessibilityElement(children: .combine)
                .accessibilityValue(WidgetVerdict.label(run.verdict))
            }
        }
    }

    @ViewBuilder
    private func footer(_ palette: WidgetPalette) -> some View {
        if snapshot.runsWaitingToSend > 0 {
            Label("\(snapshot.runsWaitingToSend) waiting to send to the dashboard",
                  systemImage: "arrow.up.circle")
                .font(WidgetType.caption)
                .foregroundStyle(palette.secondary)
        } else {
            attentionLine(palette)
        }
    }
}

#Preview("Small", as: .systemSmall) {
    ClassOverviewWidget()
} timeline: {
    SPAIEntry(date: .now, snapshot: .preview, glass: .clear, appearance: .dark)
}

#Preview("Medium", as: .systemMedium) {
    ClassOverviewWidget()
} timeline: {
    SPAIEntry(date: .now, snapshot: .preview, glass: .tinted, appearance: .light)
}

#Preview("Large", as: .systemLarge) {
    ClassOverviewWidget()
} timeline: {
    SPAIEntry(date: .now, snapshot: .preview, glass: .clear, appearance: .dark)
    SPAIEntry(date: .now, snapshot: .empty, glass: .solid, appearance: .light)
}
