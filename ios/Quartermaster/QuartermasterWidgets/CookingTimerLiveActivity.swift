#if canImport(AlarmKit)
import ActivityKit
import AlarmKit
import AppIntents
import SwiftUI
import WidgetKit

/// Renders Quartermaster's system-managed AlarmKit cooking timers on the
/// Lock Screen, StandBy, and Dynamic Island (iOS 26+).
@available(iOS 26.0, *)
struct CookingTimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<CookingTimerMetadata>.self) { context in
            CookingTimerLockScreenView(context: context)
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .activityBackgroundTint(.black.opacity(0.85))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let alarmID = context.state.alarmID.uuidString
            let title = context.attributes.metadata?.title ?? "Timer"
            let tint = context.attributes.tintColor

            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label {
                        Text(title)
                            .lineLimit(1)
                    } icon: {
                        Image(systemName: iconName(for: context.state.mode))
                            .foregroundStyle(tint)
                    }
                    .font(.caption.weight(.medium))
                }
                DynamicIslandExpandedRegion(.trailing) {
                    CookingTimerCountdownText(mode: context.state.mode, tint: tint)
                        .font(.title3.weight(.semibold).monospacedDigit())
                }
                DynamicIslandExpandedRegion(.bottom) {
                    CookingTimerControlsRow(alarmID: alarmID, mode: context.state.mode, tint: tint)
                }
            } compactLeading: {
                Image(systemName: iconName(for: context.state.mode))
                    .foregroundStyle(tint)
            } compactTrailing: {
                CookingTimerCompactText(mode: context.state.mode, tint: tint)
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .frame(minWidth: 36, alignment: .trailing)
            } minimal: {
                Image(systemName: iconName(for: context.state.mode))
                    .foregroundStyle(tint)
            }
            .keylineTint(tint)
        }
    }

    private func iconName(for mode: AlarmPresentationState.Mode) -> String {
        switch mode {
        case .countdown: return "timer"
        case .paused: return "pause.circle.fill"
        case .alert: return "bell.badge.fill"
        @unknown default: return "timer"
        }
    }
}

@available(iOS 26.0, *)
private struct CookingTimerLockScreenView: View {
    let context: ActivityViewContext<AlarmAttributes<CookingTimerMetadata>>

    var body: some View {
        let alarmID = context.state.alarmID.uuidString
        let title = context.attributes.metadata?.title ?? "Cooking timer"
        let tint = context.attributes.tintColor

        HStack(spacing: 12) {
            Image(systemName: iconName(for: context.state.mode))
                .font(.title3)
                .foregroundStyle(tint)

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                CookingTimerCountdownText(mode: context.state.mode, tint: tint)
                    .font(.title2.weight(.semibold).monospacedDigit())
            }

            Spacer(minLength: 8)

            CookingTimerCompactControls(alarmID: alarmID, mode: context.state.mode, tint: tint)
        }
    }

    private func iconName(for mode: AlarmPresentationState.Mode) -> String {
        switch mode {
        case .countdown: return "timer"
        case .paused: return "pause.circle.fill"
        case .alert: return "bell.badge.fill"
        @unknown default: return "timer"
        }
    }
}

@available(iOS 26.0, *)
private struct CookingTimerCountdownText: View {
    let mode: AlarmPresentationState.Mode
    let tint: Color

    var body: some View {
        switch mode {
        case .countdown(let countdown):
            if countdown.fireDate > countdown.startDate {
                Text(timerInterval: countdown.startDate...countdown.fireDate, countsDown: true)
                    .foregroundStyle(.white)
            } else {
                Text("0:00")
                    .foregroundStyle(tint)
            }
        case .paused(let paused):
            let remaining = max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)
            Text(formatRemaining(remaining))
                .foregroundStyle(.white.opacity(0.75))
        case .alert:
            Text("Done")
                .foregroundStyle(tint)
        @unknown default:
            Text("Timer")
                .foregroundStyle(.white)
        }
    }
}

@available(iOS 26.0, *)
private struct CookingTimerCompactText: View {
    let mode: AlarmPresentationState.Mode
    let tint: Color

    var body: some View {
        switch mode {
        case .countdown(let countdown):
            if countdown.fireDate > countdown.startDate {
                Text(timerInterval: countdown.startDate...countdown.fireDate, countsDown: true)
                    .foregroundStyle(.white)
            } else {
                Text("0:00")
                    .foregroundStyle(tint)
            }
        case .paused(let paused):
            let remaining = max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)
            Text(formatRemaining(remaining))
                .foregroundStyle(.white.opacity(0.75))
        case .alert:
            Text("Done")
                .foregroundStyle(tint)
        @unknown default:
            Text("--")
                .foregroundStyle(.white)
        }
    }
}

@available(iOS 26.0, *)
private struct CookingTimerCompactControls: View {
    let alarmID: String
    let mode: AlarmPresentationState.Mode
    let tint: Color

    var body: some View {
        HStack(spacing: 8) {
            switch mode {
            case .countdown:
                Button(intent: PauseCookingTimerIntent(alarmID: alarmID)) {
                    Image(systemName: "pause.fill")
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)
                .clipShape(Circle())
                .accessibilityLabel("Pause timer")

                Button(intent: CancelCookingTimerIntent(alarmID: alarmID)) {
                    Image(systemName: "xmark")
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.25))
                .clipShape(Circle())
                .accessibilityLabel("Cancel timer")
            case .paused:
                Button(intent: ResumeCookingTimerIntent(alarmID: alarmID)) {
                    Image(systemName: "play.fill")
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)
                .clipShape(Circle())
                .accessibilityLabel("Resume timer")

                Button(intent: CancelCookingTimerIntent(alarmID: alarmID)) {
                    Image(systemName: "xmark")
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.25))
                .clipShape(Circle())
                .accessibilityLabel("Cancel timer")
            case .alert:
                Button(intent: StopCookingTimerIntent(alarmID: alarmID)) {
                    Text("Stop")
                        .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)
            @unknown default:
                EmptyView()
            }
        }
    }
}

@available(iOS 26.0, *)
private struct CookingTimerControlsRow: View {
    let alarmID: String
    let mode: AlarmPresentationState.Mode
    let tint: Color

    var body: some View {
        HStack(spacing: 12) {
            switch mode {
            case .countdown:
                Button(intent: PauseCookingTimerIntent(alarmID: alarmID)) {
                    Label("Pause", systemImage: "pause.fill")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)

                Button(intent: CancelCookingTimerIntent(alarmID: alarmID)) {
                    Label("Cancel", systemImage: "xmark")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.3))
            case .paused:
                Button(intent: ResumeCookingTimerIntent(alarmID: alarmID)) {
                    Label("Resume", systemImage: "play.fill")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)

                Button(intent: CancelCookingTimerIntent(alarmID: alarmID)) {
                    Label("Cancel", systemImage: "xmark")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.3))
            case .alert:
                Button(intent: StopCookingTimerIntent(alarmID: alarmID)) {
                    Label("Stop", systemImage: "stop.fill")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)
            @unknown default:
                EmptyView()
            }
        }
        .font(.caption.weight(.semibold))
    }
}

private func formatRemaining(_ seconds: TimeInterval) -> String {
    let total = max(0, Int(seconds.rounded()))
    let hours = total / 3600
    let minutes = (total % 3600) / 60
    let secs = total % 60
    if hours > 0 {
        return String(format: "%d:%02d:%02d", hours, minutes, secs)
    }
    return String(format: "%d:%02d", minutes, secs)
}
#endif
