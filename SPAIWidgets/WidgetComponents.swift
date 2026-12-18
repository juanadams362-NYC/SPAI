//
//  WidgetComponents.swift
//  SPAIWidgets
//
//  Small pieces both widgets are built from.
//

import SwiftUI
import WidgetKit

/// "SPAI" on the left, quiet context on the right.
struct WidgetHeader: View {
    let palette: WidgetPalette
    var trailing: String? = nil

    var body: some View {
        HStack(spacing: 6) {
            Text("SPAI")
                .font(WidgetType.eyebrow)
                .tracking(1.6)
                .foregroundStyle(palette.secondary)
            Spacer(minLength: 4)
            if let trailing {
                Text(trailing)
                    .font(WidgetType.caption)
                    .foregroundStyle(palette.tertiary)
                    .lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Stations done as a thin ring, the count in the middle.
struct ProgressRing: View {
    let palette: WidgetPalette
    let done: Int
    let total: Int
    var tint: Color? = nil
    var lineWidth: CGFloat = 7

    private var fraction: Double { total == 0 ? 0 : min(1, Double(done) / Double(total)) }

    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            ZStack {
                Circle().stroke(palette.track, lineWidth: lineWidth)
                Circle()
                    .trim(from: 0, to: fraction)
                    .stroke(tint ?? palette.primary, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .widgetAccentable()
                VStack(spacing: 0) {
                    Text("\(done)")
                        .font(WidgetType.metric(side * 0.34))
                        .contentTransition(.numericText())
                        .widgetAccentable()
                    Text("of \(total)")
                        .font(.system(size: max(11, side * 0.13), weight: .medium))
                        .foregroundStyle(palette.tertiary)
                }
            }
            .frame(width: side, height: side)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(done) of \(total) stations done")
    }
}

/// One line that says where the run stands, colored only when it matters.
struct StatusLine: View {
    let palette: WidgetPalette
    let snapshot: WidgetSnapshot
    var font: Font = WidgetType.body

    var body: some View {
        Label {
            Text(content.text).lineLimit(2).minimumScaleFactor(0.85)
        } icon: {
            Image(systemName: content.icon)
        }
        .font(font)
        .foregroundStyle(content.color)
    }

    private var content: (icon: String, text: String, color: Color) {
        let next = snapshot.nextStationTitle ?? ""
        switch snapshot.phase {
        case .halted:   return ("exclamationmark.octagon.fill", "Stopped at \(next)", palette.critical)
        case .complete: return ("checkmark.circle.fill", "All stations done", palette.safe)
        case .working:  return ("circle.dotted.circle", "At \(next)", palette.primary)
        case .ready:    return ("arrow.right.circle", "Next: \(next)", palette.secondary)
        }
    }
}

/// The five stations, done / current / to do.
struct StationTrack: View {
    let palette: WidgetPalette
    let snapshot: WidgetSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(Array(SPAIWidgetShared.stationTitles.enumerated()), id: \.offset) { index, title in
                let state = state(of: index)
                HStack(spacing: 10) {
                    marker(state)
                        .frame(width: 16, height: 16)
                    Text(title)
                        .font(state == .current ? WidgetType.bodyStrong : WidgetType.body)
                        .foregroundStyle(state == .upcoming ? palette.tertiary : palette.primary)
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(state.accessibilityValue)
            }
        }
    }

    private enum StationState {
        case done, current, halted, upcoming
        var accessibilityValue: String {
            switch self {
            case .done: return "Done"
            case .current: return "Current"
            case .halted: return "Stopped"
            case .upcoming: return "To do"
            }
        }
    }

    private func state(of index: Int) -> StationState {
        if snapshot.phase == .complete || index < snapshot.stationsCompleted { return .done }
        if index == snapshot.currentStation {
            return snapshot.phase == .halted ? .halted : .current
        }
        return .upcoming
    }

    @ViewBuilder
    private func marker(_ state: StationState) -> some View {
        switch state {
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .resizable()
                .foregroundStyle(palette.primary)
                .widgetAccentable()
        case .current:
            Circle().strokeBorder(palette.primary, lineWidth: 2)
                .overlay(Circle().fill(palette.primary).padding(4))
                .widgetAccentable()
        case .halted:
            Image(systemName: "exclamationmark.octagon.fill")
                .resizable()
                .foregroundStyle(palette.critical)
        case .upcoming:
            Circle().strokeBorder(palette.track, lineWidth: 1.5)
        }
    }
}

/// A score, its verdict, and a dot that carries the verdict's color.
struct ScoreSummary: View {
    let palette: WidgetPalette
    let run: WidgetRun
    var size: CGFloat = 30

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("\(run.score)")
                .font(WidgetType.metric(size))
                .widgetAccentable()
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    Circle().fill(palette.verdictColor(run.verdict)).frame(width: 7, height: 7)
                    Text(WidgetVerdict.label(run.verdict))
                        .font(WidgetType.bodyStrong)
                }
                Text(run.endedAt, style: .relative)
                    .font(WidgetType.caption)
                    .foregroundStyle(palette.tertiary)
                    .lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Recent scores as quiet bars, oldest on the left.
struct ScoreBars: View {
    let palette: WidgetPalette
    let scores: [Int]

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            ForEach(Array(scores.enumerated()), id: \.offset) { index, score in
                Capsule()
                    .fill(index == scores.count - 1 ? palette.primary : palette.track)
                    .frame(width: 6, height: max(4, CGFloat(score) / 100 * 30))
                    .widgetAccentable(index == scores.count - 1)
            }
        }
        .frame(height: 30, alignment: .bottom)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Recent scores: \(scores.map(String.init).joined(separator: ", "))")
    }
}

/// A labelled number for the class view.
struct StatTile: View {
    let palette: WidgetPalette
    let value: String
    let label: String
    var size: CGFloat = 26

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(WidgetType.metric(size))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .widgetAccentable()
            Text(label)
                .font(WidgetType.caption)
                .foregroundStyle(palette.secondary)
                .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}
