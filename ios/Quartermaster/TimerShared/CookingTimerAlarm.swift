#if canImport(AlarmKit) && canImport(AppIntents)
import AlarmKit
import AppIntents
import Foundation

/// Metadata carried through AlarmKit's countdown, paused, and alert Live Activity states.
@available(iOS 26.0, *)
struct CookingTimerMetadata: AlarmMetadata {
    var title: String
}

/// Pauses an active Quartermaster cooking timer from the Lock Screen or Dynamic Island.
@available(iOS 26.0, *)
struct PauseCookingTimerIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Pause Cooking Timer"

    @Parameter(title: "Timer ID")
    var alarmID: String

    init() {
        self.alarmID = ""
    }

    init(alarmID: String) {
        self.alarmID = alarmID
    }

    func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try AlarmManager.shared.pause(id: uuid)
        }
        return .result()
    }
}

/// Resumes a paused Quartermaster cooking timer from the Lock Screen or Dynamic Island.
@available(iOS 26.0, *)
struct ResumeCookingTimerIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Resume Cooking Timer"

    @Parameter(title: "Timer ID")
    var alarmID: String

    init() {
        self.alarmID = ""
    }

    init(alarmID: String) {
        self.alarmID = alarmID
    }

    func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try AlarmManager.shared.resume(id: uuid)
        }
        return .result()
    }
}

/// Cancels a running or paused Quartermaster cooking timer from the Lock Screen or Dynamic Island.
@available(iOS 26.0, *)
struct CancelCookingTimerIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Cancel Cooking Timer"

    @Parameter(title: "Timer ID")
    var alarmID: String

    init() {
        self.alarmID = ""
    }

    init(alarmID: String) {
        self.alarmID = alarmID
    }

    func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try AlarmManager.shared.cancel(id: uuid)
        }
        return .result()
    }
}

/// Stops an alerting Quartermaster cooking timer from the Lock Screen or Dynamic Island.
@available(iOS 26.0, *)
struct StopCookingTimerIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stop Cooking Timer"

    @Parameter(title: "Timer ID")
    var alarmID: String

    init() {
        self.alarmID = ""
    }

    init(alarmID: String) {
        self.alarmID = alarmID
    }

    func perform() async throws -> some IntentResult {
        if let uuid = UUID(uuidString: alarmID) {
            try AlarmManager.shared.stop(id: uuid)
        }
        return .result()
    }
}
#endif
