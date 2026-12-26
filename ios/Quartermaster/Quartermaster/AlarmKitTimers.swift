#if canImport(AlarmKit)
import ActivityKit
import AlarmKit
import Foundation
import SwiftUI
import os

private let log = Logger(subsystem: "app.useqm.ios", category: "alarmkit")
private let timerTitlesKey = "QMAlarmKitTimerTitles"

@available(iOS 26.0, *)
private final class SystemAlarmKitBackend: AlarmKitTimerBackend {
    private let manager: AlarmManager
    private let titlesLock = NSLock()

    init(manager: AlarmManager = .shared) {
        self.manager = manager
    }

    private func saveTitle(_ title: String, for uuid: UUID) {
        titlesLock.lock()
        defer { titlesLock.unlock() }
        var map = (UserDefaults.standard.dictionary(forKey: timerTitlesKey) as? [String: String]) ?? [:]
        map[uuid.uuidString] = title
        UserDefaults.standard.set(map, forKey: timerTitlesKey)
    }

    private func loadAndPruneTitles(keeping activeIDs: Set<String>) -> [String: String] {
        titlesLock.lock()
        defer { titlesLock.unlock() }
        let map = (UserDefaults.standard.dictionary(forKey: timerTitlesKey) as? [String: String]) ?? [:]
        let pruned = map.filter { activeIDs.contains($0.key) }
        if pruned.count != map.count {
            UserDefaults.standard.set(pruned, forKey: timerTitlesKey)
        }
        return pruned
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
                // If extending an already-ringing timer (+1m from Done), silence
                // the active alert before rescheduling under the same UUID.
                if let current = (try? manager.alarms)?.first(where: { $0.id == uuid }),
                   current.state == .alerting {
                    try? manager.stop(id: uuid)
                }
                _ = try await manager.schedule(id: uuid, configuration: configuration)
                // Persist title only after schedule succeeds so concurrent
                // activeAlarms() pruning never deletes it while in flight.
                saveTitle(title, for: uuid)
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

    func pauseAlarm(uuid: UUID) {
        do {
            try manager.pause(id: uuid)
        } catch {
            let failure = error as NSError
            log.debug("AlarmKit pause failed: \(failure.domain, privacy: .public) \(failure.code)")
        }
    }

    func resumeAlarm(uuid: UUID) {
        do {
            try manager.resume(id: uuid)
        } catch {
            let failure = error as NSError
            log.debug("AlarmKit resume failed: \(failure.domain, privacy: .public) \(failure.code)")
        }
    }

    func stopAlarm(uuid: UUID) {
        do {
            try manager.stop(id: uuid)
        } catch {
            do {
                try manager.cancel(id: uuid)
            } catch {
                let failure = error as NSError
                log.debug("AlarmKit stop/cancel failed: \(failure.domain, privacy: .public) \(failure.code)")
            }
        }
    }

    func activeAlarms() -> [AlarmKitTimerSnapshot] {
        guard manager.authorizationState == .authorized else { return [] }
        guard let alarms = try? manager.alarms else { return [] }

        var activitiesByAlarmID: [UUID: Activity<AlarmAttributes<CookingTimerMetadata>>] = [:]
        for activity in Activity<AlarmAttributes<CookingTimerMetadata>>.activities {
            activitiesByAlarmID[activity.content.state.alarmID] = activity
        }

        let activeIDs = Set(alarms.map(\.id.uuidString))
        let savedTitles = loadAndPruneTitles(keeping: activeIDs)

        return alarms.compactMap { alarm in
            let state: AlarmKitTimerSnapshot.State
            switch alarm.state {
            case .countdown: state = .running
            case .paused: state = .paused
            case .alerting: state = .alerting
            case .scheduled: return nil
            @unknown default: return nil
            }

            let activity = activitiesByAlarmID[alarm.id]
            let title = activity?.attributes.metadata?.title ?? savedTitles[alarm.id.uuidString]
            var durationSeconds = alarm.countdownDuration?.preAlert.flatMap { value -> Int? in
                guard value > 0 else { return nil }
                return Int(max(1, value.rounded()))
            }
            var endsAtMs: Int64?
            var remainingSeconds: Int?

            switch state {
            case .running:
                if let mode = activity?.content.state.mode, case .countdown(let countdown) = mode {
                    endsAtMs = Int64((countdown.fireDate.timeIntervalSince1970 * 1000).rounded())
                    remainingSeconds = max(0, Int(ceil(countdown.fireDate.timeIntervalSinceNow)))
                    if durationSeconds == nil, countdown.totalCountdownDuration > 0 {
                        durationSeconds = Int(max(1, countdown.totalCountdownDuration.rounded()))
                    }
                }
            case .paused:
                if let mode = activity?.content.state.mode, case .paused(let paused) = mode {
                    let remaining = max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)
                    remainingSeconds = Int(ceil(remaining))
                    if durationSeconds == nil, paused.totalCountdownDuration > 0 {
                        durationSeconds = Int(max(1, paused.totalCountdownDuration.rounded()))
                    }
                }
            case .alerting:
                remainingSeconds = 0
            }

            return AlarmKitTimerSnapshot(
                uuid: alarm.id,
                state: state,
                title: title,
                endsAtMs: endsAtMs,
                remainingSeconds: remainingSeconds,
                durationSeconds: durationSeconds
            )
        }
    }
}

/// Schedules, controls, and syncs system-managed cooking timers through `AlarmKit` on iOS 26+.
@available(iOS 26.0, *)
final class AlarmKitTimerScheduler {
    static var isAuthorized: Bool {
        AlarmManager.shared.authorizationState == .authorized
    }

    private let coordinator: AlarmKitTimerCoordinator
    private var updatesTask: Task<Void, Never>?

    init(
        manager: AlarmManager = .shared,
        onResult: @escaping @MainActor (String, TimerScheduleOutcome) -> Void,
        onSync: @escaping @MainActor ([[String: Any]]) -> Void = { _ in }
    ) {
        self.coordinator = AlarmKitTimerCoordinator(
            backend: SystemAlarmKitBackend(manager: manager),
            onResult: { id, outcome in
                Task { @MainActor in
                    onResult(id, outcome)
                }
            },
            onSync: { snapshots in
                let payload = snapshots.map { $0.toDictionary() }
                Task { @MainActor in
                    onSync(payload)
                }
            }
        )
        self.updatesTask = Task { [weak self] in
            for await _ in manager.alarmUpdates {
                if Task.isCancelled { break }
                self?.syncNow()
            }
        }
    }

    deinit {
        updatesTask?.cancel()
    }

    func handle(_ command: TimerBridgeCommand) {
        coordinator.handle(command)
    }

    func syncNow() {
        coordinator.syncNow()
    }
}
#endif
