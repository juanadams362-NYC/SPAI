//
//  ProgressWidgetView.swift
//  SPAIWidgets
//
//  "My Progress": for the person working through the stations.
//
//  Up close it shows the stations and recent scores; from across the room
//  (levelOfDetail == .simplified) it drops to the ring and one line, set
//  larger, so it can still be read at a glance.
//

import SwiftUI
import WidgetKit

struct ProgressWidgetView: View {
    let entry: SPAIEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.levelOfDetail) private var levelOfDetail

    private var snapshot: WidgetSnapshot { entry.snapshot }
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
        VStack(alignment: .leading, spacing: 8) {
            if !far { WidgetHeader(palette: palette, trailing: snapshot.practice ? "Practice" : nil) }
            ring(palette)
                .padding(.horizontal, far ? 0 : 8)
            StatusLine(palette: palette, snapshot: snapshot,
                       font: far ? WidgetType.headline : WidgetType.bodyStrong)
                .frame(maxWidth: .infinity, alignment: far ? .center : .leading)
        }
    }

    private func medium(_ palette: WidgetPalette) -> some View {
        HStack(spacing: 18) {
            ring(palette)
                .frame(maxWidth: far ? .infinity : 120)
            VStack(alignment: .leading, spacing: 8) {
                if !far { WidgetHeader(palette: palette, trailing: snapshot.schoolName) }
                Text(greeting)
                    .font(far ? .system(size: 24, weight: .semibold) : WidgetType.headline)
                    .lineLimit(1)
                StatusLine(palette: palette, snapshot: snapshot,
                           font: far ? WidgetType.headline : WidgetType.body)
                if !far {
                    Spacer(minLength: 0)
                    lastRun(palette)
                }
            }
        }
    }

    private func large(_ palette: WidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            WidgetHeader(palette: palette, trailing: snapshot.schoolName)
            HStack(alignment: .center, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(greeting)
                        .font(far ? .system(size: 28, weight: .semibold) : .system(size: 22, weight: .semibold))
                        .lineLimit(1)
                    StatusLine(palette: palette, snapshot: snapshot,
                               font: far ? WidgetType.headline : WidgetType.body)
                }
                Spacer(minLength: 0)
                ring(palette).frame(width: far ? 110 : 84, height: far ? 110 : 84)
            }
            if !far {
                StationTrack(palette: palette, snapshot: snapshot)
                    .padding(14)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            Spacer(minLength: 0)
            HStack(alignment: .bottom) {
                lastRun(palette)
                Spacer(minLength: 8)
                let scores = snapshot.myRuns.prefix(8).reversed().map(\.score)
                if scores.count > 1, !far {
                    ScoreBars(palette: palette, scores: Array(scores))
                }
            }
        }
    }

    // MARK: - Pieces

    private func ring(_ palette: WidgetPalette) -> some View {
        ProgressRing(palette: palette,
                     done: snapshot.phase == .complete ? snapshot.stationCount : snapshot.stationsCompleted,
                     total: snapshot.stationCount,
                     tint: ringTint(palette),
                     lineWidth: far ? 9 : 7)
    }

    private func ringTint(_ palette: WidgetPalette) -> Color? {
        switch snapshot.phase {
        case .halted:   return palette.critical
        case .complete: return palette.safe
        default:        return nil
        }
    }

    private var greeting: String {
        if let name = snapshot.firstName { return "Hi, \(name)" }
        return snapshot.audience == .instructor ? "This headset" : "Practice"
    }

    @ViewBuilder
    private func lastRun(_ palette: WidgetPalette) -> some View {
        if let run = snapshot.myLastRun {
            ScoreSummary(palette: palette, run: run, size: family == .systemLarge ? 34 : 26)
        } else if snapshot.audience == .guest {
            Label("Sign in on the headset to keep your scores", systemImage: "person.crop.circle")
                .font(WidgetType.caption)
                .foregroundStyle(palette.secondary)
                .lineLimit(2)
        } else {
            Text("Your first score shows up here")
                .font(WidgetType.caption)
                .foregroundStyle(palette.secondary)
        }
    }
}

#Preview("Small", as: .systemSmall) {
    ProgressWidget()
} timeline: {
    SPAIEntry(date: .now, snapshot: .preview, glass: .clear, appearance: .dark)
    SPAIEntry(date: .now, snapshot: .preview, glass: .tinted, appearance: .light)
}

#Preview("Medium", as: .systemMedium) {
    ProgressWidget()
} timeline: {
    SPAIEntry(date: .now, snapshot: .preview, glass: .clear, appearance: .dark)
    SPAIEntry(date: .now, snapshot: .empty, glass: .solid, appearance: .light)
}

#Preview("Large", as: .systemLarge) {
    ProgressWidget()
} timeline: {
    SPAIEntry(date: .now, snapshot: .preview, glass: .tinted, appearance: .dark)
}
