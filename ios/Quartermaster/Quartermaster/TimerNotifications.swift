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

#if canImport(UserNotifications)
/// Schedules and cancels local notifications for cooking timers. Requests
/// notification authorization lazily on the first `schedule` command, never on
/// app launch.
final class TimerNotificationScheduler {
    private let center: UNUserNotificationCenter

    init(center: UNUserNotificationCenter = .current()) {
        self.center = center
    }

    func handle(_ command: TimerBridgeCommand) {
        switch command {
        case .schedule(let id, let title, let seconds):
            schedule(id: id, title: title, seconds: seconds)
        case .cancel(let id):
            let identifier = TimerNotificationRules.identifier(for: id)
            center.removePendingNotificationRequests(withIdentifiers: [identifier])
            center.removeDeliveredNotifications(withIdentifiers: [identifier])
        }
    }

    private func schedule(id: String, title: String, seconds: Int) {
        center.getNotificationSettings { [center] settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                Self.addRequest(center: center, id: id, title: title, seconds: seconds)
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                    guard granted else { return }
                    Self.addRequest(center: center, id: id, title: title, seconds: seconds)
                }
            case .denied:
                break
            @unknown default:
                break
            }
        }
    }

    private static func addRequest(
        center: UNUserNotificationCenter,
        id: String,
        title: String,
        seconds: Int
    ) {
        let content = UNMutableNotificationContent()
        content.title = "Timer done"
        content.body = title
        content.sound = .default

        let trigger = UNTimeIntervalNotificationTrigger(
            timeInterval: TimeInterval(seconds),
            repeats: false
        )
        let request = UNNotificationRequest(
            identifier: TimerNotificationRules.identifier(for: id),
            content: content,
            trigger: trigger
        )
        center.add(request, withCompletionHandler: nil)
    }
}
#endif
