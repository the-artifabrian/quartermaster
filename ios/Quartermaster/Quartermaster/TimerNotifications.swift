import Foundation
#if canImport(UserNotifications)
import UserNotifications
#endif

/// Validated cooking timer commands sent from the Web app through the `timer`
/// shell bridge message handler.
enum TimerBridgeCommand: Equatable {
    case schedule(id: String, title: String, seconds: Int)
    case cancel(id: String)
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
/// conditions (cancel-during-auth, supersede, coalesced prompts, stale fireAt)
/// can be verified deterministically in `ios/checks/`.
protocol TimerNotificationBackend: AnyObject {
    func getAuthStatus(completion: @escaping (TimerAuthStatus) -> Void)
    func requestAuthorization(completion: @escaping (Bool) -> Void)
    func addNotification(identifier: String, title: String, remainingSeconds: TimeInterval)
    func removePending(identifier: String)
    func removeDelivered(identifier: String)
}

/// Coordinates async `schedule`/`cancel` commands with per-id monotonic
/// generations, absolute `fireAt` deadlines, and coalesced `.notDetermined`
/// authorization prompts.
final class TimerScheduleCoordinator {
    private let backend: TimerNotificationBackend
    private let now: () -> Date
    private let lock = NSLock()
    private var versions: [String: UInt64] = [:]
    private var authInFlight = false
    private var authWaiters: [(Bool) -> Void] = []

    init(backend: TimerNotificationBackend, now: @escaping () -> Date = Date.init) {
        self.backend = backend
        self.now = now
    }

    func handle(_ command: TimerBridgeCommand) {
        switch command {
        case .schedule(let id, let title, let seconds):
            schedule(id: id, title: title, seconds: seconds)
        case .cancel(let id):
            cancel(id: id)
        }
    }

    private func bumpVersion(for id: String) -> UInt64 {
        lock.lock()
        defer { lock.unlock() }
        let next = (versions[id] ?? 0) &+ 1
        versions[id] = next
        return next
    }

    private func isCurrent(id: String, version: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return versions[id] == version
    }

    private func requestAuthorizationCoalesced(completion: @escaping (Bool) -> Void) {
        lock.lock()
        authWaiters.append(completion)
        if authInFlight {
            lock.unlock()
            return
        }
        authInFlight = true
        lock.unlock()

        backend.requestAuthorization { [weak self] granted in
            guard let self else { return }
            self.lock.lock()
            let waiters = self.authWaiters
            self.authWaiters = []
            self.authInFlight = false
            self.lock.unlock()
            for waiter in waiters {
                waiter(granted)
            }
        }
    }

    private func commitIfValid(id: String, version: UInt64, title: String, fireAt: Date) {
        guard isCurrent(id: id, version: version) else { return }
        let remaining = fireAt.timeIntervalSince(now())
        guard remaining > 0 else { return }
        let identifier = TimerNotificationRules.identifier(for: id)
        // Clear any previous delivered banner before scheduling a replacement (e.g. +1m on Done).
        backend.removeDelivered(identifier: identifier)
        backend.addNotification(identifier: identifier, title: title, remainingSeconds: remaining)
    }

    private func schedule(id: String, title: String, seconds: Int) {
        let fireAt = now().addingTimeInterval(TimeInterval(seconds))
        let version = bumpVersion(for: id)

        backend.getAuthStatus { [weak self] status in
            guard let self, self.isCurrent(id: id, version: version) else { return }
            guard fireAt.timeIntervalSince(self.now()) > 0 else { return }

            switch status {
            case .authorized:
                self.commitIfValid(id: id, version: version, title: title, fireAt: fireAt)
            case .notDetermined:
                self.requestAuthorizationCoalesced { [weak self] granted in
                    guard let self, granted else { return }
                    self.commitIfValid(id: id, version: version, title: title, fireAt: fireAt)
                }
            case .denied:
                break
            }
        }
    }

    private func cancel(id: String) {
        _ = bumpVersion(for: id)
        let identifier = TimerNotificationRules.identifier(for: id)
        backend.removePending(identifier: identifier)
        backend.removeDelivered(identifier: identifier)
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
