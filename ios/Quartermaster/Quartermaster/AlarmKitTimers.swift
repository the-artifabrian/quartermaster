#if canImport(AlarmKit)
import AlarmKit
import Foundation
import SwiftUI
import os

private let log = Logger(subsystem: "app.useqm.ios", category: "alarmkit")

@available(iOS 26.0, *)
private final class SystemAlarmKitBackend: AlarmKitTimerBackend {
    private let manager: AlarmManager

    init(manager: AlarmManager = .shared) {
        self.manager = manager
    }

    func currentAuthStatus() -> TimerAuthStatus {
        switch manager.authorizationState {
        case .authorized:
            return .authorized
        case .notDetermined:
            return .notDetermined
        case .denied:
            return .denied
        @unknown default:
            return .denied
        }
    }

    func requestAuthorization(completion: @escaping (Bool) -> Void) {
        Task {
            do {
                let state = try await manager.requestAuthorization()
                completion(state == .authorized)
            } catch {
                let failure = error as NSError
                log.error("AlarmKit auth failed: \(failure.domain, privacy: .public) \(failure.code)")
                completion(false)
            }
        }
    }

    func scheduleAlarm(
        uuid: UUID,
        title: String,
        remainingSeconds: TimeInterval,
        completion: @escaping (Bool) -> Void
    ) {
        let localizedTitle = LocalizedStringResource(stringLiteral: title)
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = AlarmPresentation.Alert(title: localizedTitle)
        } else {
            alert = AlarmPresentation.Alert(
                title: localizedTitle,
                stopButton: AlarmButton(
                    text: "Stop",
                    textColor: .white,
                    systemImageName: "stop.fill"
                )
            )
        }

        let countdown = AlarmPresentation.Countdown(
            title: localizedTitle,
            pauseButton: AlarmButton(
                text: "Pause",
                textColor: .white,
                systemImageName: "pause.fill"
            )
        )
        let paused = AlarmPresentation.Paused(
            title: localizedTitle,
            resumeButton: AlarmButton(
                text: "Resume",
                textColor: .white,
                systemImageName: "play.fill"
            )
        )
        let presentation = AlarmPresentation(
            alert: alert,
            countdown: countdown,
            paused: paused
        )
        // Quartermaster fill green (#1f5a3d).
        let attributes = AlarmAttributes<CookingTimerMetadata>(
            presentation: presentation,
            metadata: CookingTimerMetadata(title: title),
            tintColor: Color(red: 0.122, green: 0.353, blue: 0.239)
        )
        let configuration = AlarmManager.AlarmConfiguration.timer(
            duration: max(1, remainingSeconds),
            attributes: attributes,
            sound: .default
        )

        Task {
            do {
                _ = try await manager.schedule(id: uuid, configuration: configuration)
                completion(true)
            } catch {
                let failure = error as NSError
                log.error("AlarmKit schedule failed: \(failure.domain, privacy: .public) \(failure.code)")
                completion(false)
            }
        }
    }

    func cancelAlarm(uuid: UUID) {
        do {
            try manager.cancel(id: uuid)
        } catch {
            let failure = error as NSError
            log.debug("AlarmKit cancel failed: \(failure.domain, privacy: .public) \(failure.code)")
        }
    }
}

/// Schedules and cancels system-managed cooking timers through `AlarmKit` on iOS 26+.
@available(iOS 26.0, *)
final class AlarmKitTimerScheduler {
    private let coordinator: AlarmKitTimerCoordinator

    init(
        manager: AlarmManager = .shared,
        onResult: @escaping @MainActor (String, TimerScheduleOutcome) -> Void
    ) {
        self.coordinator = AlarmKitTimerCoordinator(
            backend: SystemAlarmKitBackend(manager: manager),
            onResult: { id, outcome in
                Task { @MainActor in
                    onResult(id, outcome)
                }
            }
        )
    }

    func handle(_ command: TimerBridgeCommand) {
        coordinator.handle(command)
    }
}
#endif
