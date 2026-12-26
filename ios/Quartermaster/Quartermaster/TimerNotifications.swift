import Foundation
#if canImport(UserNotifications)
import UserNotifications
#endif

/// Validated cooking timer commands sent from the Web app through the `timer`
/// shell bridge message handler.
enum TimerBridgeCommand: Equatable {
    case schedule(id: String, title: String, seconds: Int)
    case cancel(id: String)
    case pause(id: String)
    case resume(id: String)
    case stop(id: String)
}

/// Pure parsing and validation rules for cooking timer shell bridge messages.
/// Kept free of UIKit/WebKit/UserNotifications dependencies so `ios/checks/`
/// can test it directly on macOS.
enum TimerNotificationRules {
    static let identifierPrefix = "qm.timer."
    static let maxIDLength = 128
    static let maxTitleLength = 200
    static let minSeconds = 1
    static let maxSeconds = 86_400

    static func identifier(for id: String) -> String {
        identifierPrefix + id
    }

    static func isTimerIdentifier(_ identifier: String) -> Bool {
        identifier.hasPrefix(identifierPrefix)
    }

    private struct RawMessage: Decodable {
        let action: String
        let id: String
        let title: String?
        let seconds: Int?
    }

    /// Parses and validates a JSON string body posted to `webkit.messageHandlers.timer`.
    /// Returns `nil` for malformed JSON, unknown actions, booleans/floats for `seconds`,
    /// empty IDs/titles, or out-of-range durations.
    static func parse(_ json: String) -> TimerBridgeCommand? {
        guard let data = json.data(using: .utf8) else { return nil }
        guard let raw = try? JSONDecoder().decode(RawMessage.self, from: data) else { return nil }

        let id = raw.id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, id.count <= maxIDLength else { return nil }

        switch raw.action {
        case "schedule":
            guard
                let rawTitle = raw.title,
                let seconds = raw.seconds,
                seconds >= minSeconds,
                seconds <= maxSeconds
            else { return nil }
            let title = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { return nil }
            let cappedTitle = String(title.prefix(maxTitleLength))
            return .schedule(id: id, title: cappedTitle, seconds: seconds)
        case "cancel":
            return .cancel(id: id)
        case "pause":
            return .pause(id: id)
        case "resume":
            return .resume(id: id)
        case "stop":
            return .stop(id: id)
        default:
            return nil
        }
    }
}

/// Abstract notification authorization state for pure concurrency coordination.
enum TimerAuthStatus: Equatable {
    case authorized
    case notDetermined
    case denied
}

/// Platform-independent backend used by `TimerScheduleCoordinator` so race
/// conditions (cancel-during-auth, supersede, cancel-before-commit, coalesced
/// prompts, stale fireAt) can be verified deterministically in `ios/checks/`.
protocol TimerNotificationBackend: AnyObject {
    func getAuthStatus(completion: @escaping (TimerAuthStatus) -> Void)
    func requestAuthorization(completion: @escaping (Bool) -> Void)
    func addNotification(identifier: String, title: String, remainingSeconds: TimeInterval)
    func removePending(identifier: String)
    func removeDelivered(identifier: String)
}

/// Coordinates async `schedule`/`cancel` commands on a single serial queue so
/// version validation, `removeDelivered`, and `addNotification` execute
/// atomically with no TOCTOU interleaving.
final class TimerScheduleCoordinator {
    private let backend: TimerNotificationBackend
    private let now: () -> Date
    private let queue: DispatchQueue
    private var versions: [String: UInt64] = [:]
    private var authInFlight = false
    private var authWaiters: [(Bool) -> Void] = []

    init(
        backend: TimerNotificationBackend,
        now: @escaping () -> Date = Date.init,
        queue: DispatchQueue = DispatchQueue(label: "app.useqm.ios.timer-coordinator")
    ) {
        self.backend = backend
        self.now = now
        self.queue = queue
    }

    func handle(_ command: TimerBridgeCommand) {
        queue.async { [weak self] in
            guard let self else { return }
            self.handleOnQueue(command)
        }
    }

    /// Runs a barrier block on the coordinator's serial queue (useful in tests
    /// to wait deterministically for queued commands to settle).
    func sync(_ block: () -> Void) {
        queue.sync(execute: block)
    }

    private func handleOnQueue(_ command: TimerBridgeCommand) {
        switch command {
        case .schedule(let id, let title, let seconds):
            scheduleOnQueue(id: id, title: title, seconds: seconds)
        case .cancel(let id), .stop(let id):
            cancelOnQueue(id: id)
        case .pause, .resume:
            break
        }
    }

    private func bumpVersion(for id: String) -> UInt64 {
        let next = (versions[id] ?? 0) &+ 1
        versions[id] = next
        return next
    }

    private func isCurrent(id: String, version: UInt64) -> Bool {
        versions[id] == version
    }

    private func requestAuthorizationCoalesced(completion: @escaping (Bool) -> Void) {
        authWaiters.append(completion)
        if authInFlight {
            return
        }
        authInFlight = true

        backend.requestAuthorization { [weak self] granted in
            guard let self else { return }
            self.queue.async { [weak self] in
                guard let self else { return }
                let waiters = self.authWaiters
                self.authWaiters = []
                self.authInFlight = false
                for waiter in waiters {
                    waiter(granted)
                }
            }
        }
    }

    private func commitIfValidOnQueue(
        id: String,
        version: UInt64,
        title: String,
        fireAt: Date
    ) {
        // Because all mutations and backend calls run exclusively on `queue`,
        // no cancel or superseding schedule can interleave between this check,
        // removeDelivered, and addNotification.
        guard isCurrent(id: id, version: version) else { return }
        let remaining = fireAt.timeIntervalSince(now())
        guard remaining > 0 else { return }
        let identifier = TimerNotificationRules.identifier(for: id)
        // Clear any previous delivered banner before scheduling a replacement (e.g. +1m on Done).
        backend.removeDelivered(identifier: identifier)
        backend.addNotification(identifier: identifier, title: title, remainingSeconds: remaining)
    }

    private func scheduleOnQueue(id: String, title: String, seconds: Int) {
        let fireAt = now().addingTimeInterval(TimeInterval(seconds))
        let version = bumpVersion(for: id)

        backend.getAuthStatus { [weak self] status in
            guard let self else { return }
            self.queue.async { [weak self] in
                guard let self, self.isCurrent(id: id, version: version) else { return }
                guard fireAt.timeIntervalSince(self.now()) > 0 else { return }

                switch status {
                case .authorized:
                    self.commitIfValidOnQueue(
                        id: id,
                        version: version,
                        title: title,
                        fireAt: fireAt
                    )
                case .notDetermined:
                    self.requestAuthorizationCoalesced { [weak self] granted in
                        guard let self, granted else { return }
                        self.commitIfValidOnQueue(
                            id: id,
                            version: version,
                            title: title,
                            fireAt: fireAt
                        )
                    }
                case .denied:
                    break
                }
            }
        }
    }

    private func cancelOnQueue(id: String) {
        _ = bumpVersion(for: id)
        let identifier = TimerNotificationRules.identifier(for: id)
        backend.removePending(identifier: identifier)
        backend.removeDelivered(identifier: identifier)
    }
}

/// Outcome reported back to the Web page after an `AlarmKit` `schedule`
/// command settles. Superseded or cancelled commands emit no outcome.
enum TimerScheduleOutcome: String, Equatable {
    case scheduled
    case denied
    case failed
}

/// Snapshot of an active `AlarmKit` timer read from the system backend.
struct AlarmKitTimerSnapshot: Equatable {
    enum State: String, Equatable {
        case running
        case paused
        case alerting
    }

    let uuid: UUID
    let state: State
    let title: String?
    let endsAtMs: Int64?
    let remainingSeconds: Int?
    let durationSeconds: Int?
}

/// Serialized timer snapshot pushed to the Web app via `qm:timer-sync`.
struct WebTimerSnapshot: Equatable {
    let id: String
    let state: String
    let title: String?
    let endsAt: Int64?
    let remainingSeconds: Int?
    let durationSeconds: Int?

    func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "id": id,
            "state": state,
        ]
        if let title { dict["title"] = title }
        if let endsAt { dict["endsAt"] = endsAt }
        if let remainingSeconds { dict["remainingSeconds"] = remainingSeconds }
        if let durationSeconds { dict["durationSeconds"] = durationSeconds }
        return dict
    }
}

/// Platform-independent backend used by `AlarmKitTimerCoordinator` so UUID
/// mapping, authorization coalescing, cancellation, pause/resume/stop,
/// supersede, backend error, stale-`fireAt`, and snapshot sync handling can be
/// verified deterministically in `ios/checks/`.
protocol AlarmKitTimerBackend: AnyObject {
    func currentAuthStatus() -> TimerAuthStatus
    func requestAuthorization(completion: @escaping (Bool) -> Void)
    func scheduleAlarm(
        uuid: UUID,
        title: String,
        remainingSeconds: TimeInterval,
        completion: @escaping (Bool) -> Void
    )
    func cancelAlarm(uuid: UUID)
    func pauseAlarm(uuid: UUID)
    func resumeAlarm(uuid: UUID)
    func stopAlarm(uuid: UUID)
    func activeAlarms() -> [AlarmKitTimerSnapshot]
}

/// Coordinates async `AlarmKit` `schedule`/`cancel`/`pause`/`resume`/`stop`
/// commands on a single serial queue, mapping Web string IDs stably to UUIDs
/// and reporting `TimerScheduleOutcome` plus authoritative `qm:timer-sync`
/// snapshots.
final class AlarmKitTimerCoordinator {
    private let backend: AlarmKitTimerBackend
    private let now: () -> Date
    private let queue: DispatchQueue
    private let onResult: (String, TimerScheduleOutcome) -> Void
    private let onSync: ([WebTimerSnapshot]) -> Void
    private var versions: [String: UInt64] = [:]
    private var cancelledIDs: Set<String> = []
    private var idMap: [String: UUID] = [:]
    private var reverseIdMap: [UUID: String] = [:]
    private var titlesByUUID: [UUID: String] = [:]
    private var inFlightSchedules: Set<UUID> = []
    private var pendingPauseUUIDs: Set<UUID> = []
    private var pendingRemovals: Set<UUID> = []
    private var observedActiveUUIDs: Set<UUID> = []
    private var authInFlight = false
    private var authWaiters: [(Bool) -> Void] = []

    init(
        backend: AlarmKitTimerBackend,
        now: @escaping () -> Date = Date.init,
        queue: DispatchQueue = DispatchQueue(label: "app.useqm.ios.alarmkit-coordinator"),
        onResult: @escaping (String, TimerScheduleOutcome) -> Void = { _, _ in },
        onSync: @escaping ([WebTimerSnapshot]) -> Void = { _ in }
    ) {
        self.backend = backend
        self.now = now
        self.queue = queue
        self.onResult = onResult
        self.onSync = onSync
    }

    func handle(_ command: TimerBridgeCommand) {
        queue.async { [weak self] in
            guard let self else { return }
            self.handleOnQueue(command)
        }
    }

    /// Queries active `AlarmKit` alarms and emits a fresh `qm:timer-sync` snapshot.
    func syncNow() {
        queue.async { [weak self] in
            self?.emitSyncOnQueue()
        }
    }

    /// Runs a barrier block on the coordinator's serial queue (useful in tests
    /// to wait deterministically for queued commands to settle).
    func sync(_ block: () -> Void) {
        queue.sync(execute: block)
    }

    private func handleOnQueue(_ command: TimerBridgeCommand) {
        switch command {
        case .schedule(let id, let title, let seconds):
            scheduleOnQueue(id: id, title: title, seconds: seconds)
        case .cancel(let id):
            cancelOnQueue(id: id)
        case .pause(let id):
            pauseOnQueue(id: id)
        case .resume(let id):
            resumeOnQueue(id: id)
        case .stop(let id):
            stopOnQueue(id: id)
        }
    }

    private func uuid(for id: String) -> UUID {
        if let parsed = UUID(uuidString: id) {
            // Only keep non-canonical casing in reverseIdMap; resolveSnapshots
            // already falls back to uuid.uuidString.lowercased().
            if id != parsed.uuidString.lowercased() {
                reverseIdMap[parsed] = id
            }
            return parsed
        }
        if let existing = idMap[id] {
            reverseIdMap[existing] = id
            return existing
        }
        let generated = UUID()
        idMap[id] = generated
        reverseIdMap[generated] = id
        return generated
    }

    private func existingUUID(for id: String) -> UUID? {
        if let parsed = UUID(uuidString: id) {
            return parsed
        }
        return idMap[id]
    }

    private func resolveSnapshots(_ raw: [AlarmKitTimerSnapshot]) -> [WebTimerSnapshot] {
        raw.map { entry in
            // Preserve the exact Web ID (including lowercase UUID strings from
            // crypto.randomUUID()) even after a cold start without reverseIdMap.
            let webId = reverseIdMap[entry.uuid] ?? entry.uuid.uuidString.lowercased()
            let title = entry.title ?? titlesByUUID[entry.uuid]
            return WebTimerSnapshot(
                id: webId,
                state: entry.state.rawValue,
                title: title,
                endsAt: entry.endsAtMs,
                remainingSeconds: entry.remainingSeconds,
                durationSeconds: entry.durationSeconds
            )
        }
    }

    private func emitSyncOnQueue(raw suppliedRaw: [AlarmKitTimerSnapshot]? = nil) {
        let raw = suppliedRaw ?? backend.activeAlarms()
        let rawUUIDs = Set(raw.map(\.uuid))
        // Once a cancelled/stopped alarm disappears from activeAlarms(), stop
        // suppressing it so a future re-schedule with the same UUID works cleanly.
        pendingRemovals.formIntersection(rawUUIDs)
        let filtered = pendingRemovals.isEmpty ? raw : raw.filter { !pendingRemovals.contains($0.uuid) }
        let activeUUIDs = Set(filtered.map(\.uuid))
        // Only prune mappings for UUIDs we have actually seen in activeAlarms()
        // and that later disappeared, so AlarmKit propagation delay after
        // schedule() cannot drop a non-UUID mapping or title prematurely.
        let disappeared = observedActiveUUIDs.subtracting(activeUUIDs).subtracting(inFlightSchedules)
        observedActiveUUIDs.formUnion(activeUUIDs)
        observedActiveUUIDs.subtract(disappeared)
        if !disappeared.isEmpty {
            reverseIdMap = reverseIdMap.filter { !disappeared.contains($0.key) }
            titlesByUUID = titlesByUUID.filter { !disappeared.contains($0.key) }
            idMap = idMap.filter { !disappeared.contains($0.value) }
        }
        onSync(resolveSnapshots(filtered))
    }

    private func bumpVersion(for id: String) -> UInt64 {
        let next = (versions[id] ?? 0) &+ 1
        versions[id] = next
        return next
    }

    private func isCurrent(id: String, version: UInt64) -> Bool {
        versions[id] == version
    }

    private func requestAuthorizationCoalesced(completion: @escaping (Bool) -> Void) {
        authWaiters.append(completion)
        if authInFlight {
            return
        }
        authInFlight = true

        backend.requestAuthorization { [weak self] granted in
            guard let self else { return }
            self.queue.async { [weak self] in
                guard let self else { return }
                let waiters = self.authWaiters
                self.authWaiters = []
                self.authInFlight = false
                for waiter in waiters {
                    waiter(granted)
                }
            }
        }
    }

    private func commitIfValidOnQueue(
        id: String,
        version: UInt64,
        title: String,
        fireAt: Date
    ) {
        guard isCurrent(id: id, version: version) else { return }
        let remaining = fireAt.timeIntervalSince(now())
        guard remaining > 0 else {
            onResult(id, .failed)
            return
        }
        let alarmUUID = uuid(for: id)
        pendingRemovals.remove(alarmUUID)
        pendingPauseUUIDs.remove(alarmUUID)
        titlesByUUID[alarmUUID] = title
        inFlightSchedules.insert(alarmUUID)
        backend.scheduleAlarm(uuid: alarmUUID, title: title, remainingSeconds: remaining) { [weak self] ok in
            guard let self else { return }
            self.queue.async { [weak self] in
                guard let self else { return }
                self.inFlightSchedules.remove(alarmUUID)
                let shouldPause = self.pendingPauseUUIDs.remove(alarmUUID) != nil
                guard self.isCurrent(id: id, version: version) else {
                    // If cancelled/stopped while AlarmKit's async schedule was in flight,
                    // cancel the just-scheduled alarm so no orphan timer survives.
                    if ok && self.cancelledIDs.contains(id) {
                        self.pendingRemovals.insert(alarmUUID)
                        self.backend.cancelAlarm(uuid: alarmUUID)
                        self.emitSyncOnQueue()
                    }
                    return
                }
                if ok && shouldPause {
                    self.backend.pauseAlarm(uuid: alarmUUID)
                }
                self.onResult(id, ok ? .scheduled : .failed)
                // Only emit an immediate sync when activeAlarms() already
                // reflects the new alarm; otherwise wait for alarmUpdates so
                // propagation delay cannot drop a just-scheduled timer.
                let raw = self.backend.activeAlarms()
                if !ok || raw.contains(where: { $0.uuid == alarmUUID }) {
                    self.emitSyncOnQueue(raw: raw)
                }
            }
        }
    }

    private func scheduleOnQueue(id: String, title: String, seconds: Int) {
        let fireAt = now().addingTimeInterval(TimeInterval(seconds))
        cancelledIDs.remove(id)
        let version = bumpVersion(for: id)

        switch backend.currentAuthStatus() {
        case .authorized:
            commitIfValidOnQueue(id: id, version: version, title: title, fireAt: fireAt)
        case .notDetermined:
            requestAuthorizationCoalesced { [weak self] granted in
                guard let self, self.isCurrent(id: id, version: version) else { return }
                if granted {
                    self.commitIfValidOnQueue(id: id, version: version, title: title, fireAt: fireAt)
                } else {
                    self.onResult(id, .denied)
                }
            }
        case .denied:
            onResult(id, .denied)
        }
    }

    private func cancelOnQueue(id: String) {
        cancelledIDs.insert(id)
        _ = bumpVersion(for: id)
        if let parsed = UUID(uuidString: id) {
            inFlightSchedules.remove(parsed)
            pendingPauseUUIDs.remove(parsed)
            pendingRemovals.insert(parsed)
            observedActiveUUIDs.remove(parsed)
            reverseIdMap.removeValue(forKey: parsed)
            titlesByUUID.removeValue(forKey: parsed)
            backend.cancelAlarm(uuid: parsed)
        } else if let mapped = idMap.removeValue(forKey: id) {
            inFlightSchedules.remove(mapped)
            pendingPauseUUIDs.remove(mapped)
            pendingRemovals.insert(mapped)
            observedActiveUUIDs.remove(mapped)
            reverseIdMap.removeValue(forKey: mapped)
            titlesByUUID.removeValue(forKey: mapped)
            backend.cancelAlarm(uuid: mapped)
        }
        emitSyncOnQueue()
    }

    private func pauseOnQueue(id: String) {
        guard let alarmUUID = existingUUID(for: id) else { return }
        if inFlightSchedules.contains(alarmUUID) {
            pendingPauseUUIDs.insert(alarmUUID)
            return
        }
        backend.pauseAlarm(uuid: alarmUUID)
        emitSyncOnQueue()
    }

    private func resumeOnQueue(id: String) {
        guard let alarmUUID = existingUUID(for: id) else { return }
        pendingPauseUUIDs.remove(alarmUUID)
        backend.resumeAlarm(uuid: alarmUUID)
        emitSyncOnQueue()
    }

    private func stopOnQueue(id: String) {
        cancelledIDs.insert(id)
        _ = bumpVersion(for: id)
        if let parsed = UUID(uuidString: id) {
            inFlightSchedules.remove(parsed)
            pendingPauseUUIDs.remove(parsed)
            pendingRemovals.insert(parsed)
            observedActiveUUIDs.remove(parsed)
            reverseIdMap.removeValue(forKey: parsed)
            titlesByUUID.removeValue(forKey: parsed)
            backend.stopAlarm(uuid: parsed)
        } else if let mapped = idMap.removeValue(forKey: id) {
            inFlightSchedules.remove(mapped)
            pendingPauseUUIDs.remove(mapped)
            pendingRemovals.insert(mapped)
            observedActiveUUIDs.remove(mapped)
            reverseIdMap.removeValue(forKey: mapped)
            titlesByUUID.removeValue(forKey: mapped)
            backend.stopAlarm(uuid: mapped)
        }
        emitSyncOnQueue()
    }
}

#if canImport(UserNotifications)
private final class SystemTimerNotificationBackend: TimerNotificationBackend {
    private let center: UNUserNotificationCenter

    init(center: UNUserNotificationCenter) {
        self.center = center
    }

    func getAuthStatus(completion: @escaping (TimerAuthStatus) -> Void) {
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                completion(.authorized)
            case .notDetermined:
                completion(.notDetermined)
            case .denied:
                completion(.denied)
            @unknown default:
                completion(.denied)
            }
        }
    }

    func requestAuthorization(completion: @escaping (Bool) -> Void) {
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            completion(granted)
        }
    }

    func addNotification(identifier: String, title: String, remainingSeconds: TimeInterval) {
        let content = UNMutableNotificationContent()
        content.title = "Timer done"
        content.body = title
        content.sound = .default

        let trigger = UNTimeIntervalNotificationTrigger(
            timeInterval: max(0.1, remainingSeconds),
            repeats: false
        )
        let request = UNNotificationRequest(
            identifier: identifier,
            content: content,
            trigger: trigger
        )
        center.add(request, withCompletionHandler: nil)
    }

    func removePending(identifier: String) {
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
    }

    func removeDelivered(identifier: String) {
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
    }
}

/// Schedules and cancels local notifications for cooking timers. Requests
/// notification authorization lazily on the first `schedule` command, never on
/// app launch.
final class TimerNotificationScheduler {
    private let coordinator: TimerScheduleCoordinator

    init(center: UNUserNotificationCenter = .current()) {
        self.coordinator = TimerScheduleCoordinator(backend: SystemTimerNotificationBackend(center: center))
    }

    func handle(_ command: TimerBridgeCommand) {
        coordinator.handle(command)
    }
}
#endif
