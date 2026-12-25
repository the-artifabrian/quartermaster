// Checks for TimerNotificationRules and TimerScheduleCoordinator.
// Run on macOS with:
//
//   sh ios/checks/run.sh

import Foundation

var failures = 0
func check(_ ok: Bool, _ name: String, line: Int = #line) {
    if ok { print("ok   \(name)") } else { failures += 1; print("FAIL \(name) (line \(line))") }
}

// --- TimerNotificationRules --------------------------------------------------

let sched = TimerNotificationRules.parse(
    #"{"action":"schedule","id":"abc-123","title":"  Roast Chicken · 12 min  ","seconds":720}"#
)
check(
    sched == .schedule(id: "abc-123", title: "Roast Chicken · 12 min", seconds: 720),
    "valid schedule command trims title"
)
check(
    TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Egg","seconds":1}"#)
        == .schedule(id: "t1", title: "Egg", seconds: 1),
    "1 second lower bound accepted"
)
check(
    TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Stock","seconds":86400}"#)
        == .schedule(id: "t1", title: "Stock", seconds: 86_400),
    "86400 seconds upper bound accepted"
)
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":0}"#) == nil, "0 seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":-5}"#) == nil, "negative seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":86401}"#) == nil, "86401 seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":12.5}"#) == nil, "fractional seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":true}"#) == nil, "boolean seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":"60"}"#) == nil, "string seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad"}"#) == nil, "missing seconds rejected")

let longTitle = String(repeating: "x", count: 250)
let clamped = TimerNotificationRules.parse(
    #"{"action":"schedule","id":"t1","title":"\#(longTitle)","seconds":60}"#
)
if case .schedule(_, let title, _) = clamped {
    check(title.count == TimerNotificationRules.maxTitleLength, "title clamped to 200 chars")
} else {
    check(false, "title clamped to 200 chars")
}
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"   ","seconds":60}"#) == nil, "blank title rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","seconds":60}"#) == nil, "missing title rejected")
check(TimerNotificationRules.parse(#"{"action":"cancel","id":"abc-123"}"#) == .cancel(id: "abc-123"), "valid cancel command")
check(TimerNotificationRules.parse(#"{"action":"cancel","id":"  "}"#) == nil, "blank id rejected")
let longID = String(repeating: "a", count: 129)
check(TimerNotificationRules.parse(#"{"action":"cancel","id":"\#(longID)"}"#) == nil, "oversized id rejected")
check(TimerNotificationRules.parse("not json") == nil, "non-JSON rejected")
check(TimerNotificationRules.parse("[]") == nil, "array JSON rejected")
check(TimerNotificationRules.parse(#"{"action":"unknown","id":"t1"}"#) == nil, "unknown action rejected")
check(TimerNotificationRules.identifier(for: "abc-123") == "qm.timer.abc-123", "identifier prefixed with qm.timer.")
check(TimerNotificationRules.isTimerIdentifier("qm.timer.abc-123"), "isTimerIdentifier accepts prefixed id")
check(!TimerNotificationRules.isTimerIdentifier("other.abc-123"), "isTimerIdentifier rejects unprefixed id")

// --- TimerScheduleCoordinator ------------------------------------------------

final class FakeBackend: TimerNotificationBackend {
    var settingsCallbacks: [(TimerAuthStatus) -> Void] = []
    var authCallbacks: [(Bool) -> Void] = []
    var events: [String] = []
    var added: [(id: String, title: String, remaining: TimeInterval)] = []
    var authRequestCount = 0

    func getAuthStatus(completion: @escaping (TimerAuthStatus) -> Void) {
        settingsCallbacks.append(completion)
    }

    func requestAuthorization(completion: @escaping (Bool) -> Void) {
        authRequestCount += 1
        authCallbacks.append(completion)
    }

    func addNotification(identifier: String, title: String, remainingSeconds: TimeInterval) {
        events.append("add:\(identifier)")
        added.append((id: identifier, title: title, remaining: remainingSeconds))
    }

    func removePending(identifier: String) {
        events.append("removePending:\(identifier)")
    }

    func removeDelivered(identifier: String) {
        events.append("removeDelivered:\(identifier)")
    }
}

// 1. Cancel during getNotificationSettings drops add
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "t1", title: "Soup", seconds: 60))
    coord.handle(.cancel(id: "t1"))
    backend.settingsCallbacks.removeFirst()(.authorized)
    check(backend.added.isEmpty, "cancel during getAuthStatus drops scheduled notification")
}

// 2. Supersede during getNotificationSettings drops stale version and keeps latest
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "t1", title: "Old", seconds: 60))
    coord.handle(.schedule(id: "t1", title: "New", seconds: 120))
    backend.settingsCallbacks[0](.authorized)
    backend.settingsCallbacks[1](.authorized)
    check(backend.added.count == 1 && backend.added[0].title == "New", "superseding schedule drops old version")
    check(
        backend.events == ["removeDelivered:qm.timer.t1", "add:qm.timer.t1"],
        "removeDelivered runs before add on schedule"
    )
}

// 3. Cancel during requestAuthorization drops add
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "t1", title: "Pasta", seconds: 300))
    backend.settingsCallbacks.removeFirst()(.notDetermined)
    coord.handle(.cancel(id: "t1"))
    backend.authCallbacks.removeFirst()(true)
    check(backend.added.isEmpty, "cancel during requestAuthorization drops scheduled notification")
}

// 4. Concurrent .notDetermined schedules coalesce into one auth prompt
do {
    var clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "a", title: "Chicken", seconds: 600))
    coord.handle(.schedule(id: "b", title: "Potatoes", seconds: 900))
    backend.settingsCallbacks[0](.notDetermined)
    backend.settingsCallbacks[1](.notDetermined)
    check(backend.authRequestCount == 1, "concurrent notDetermined schedules coalesce into one auth prompt")
    clock = clock.addingTimeInterval(10)
    backend.authCallbacks.removeFirst()(true)
    check(backend.added.count == 2, "both coalesced timers schedule after grant")
    check(
        backend.added.map { Int($0.remaining.rounded()) } == [590, 890],
        "remaining seconds reflect elapsed auth delay from captured fireAt"
    )
}

// 5. Elapsed fireAt skips scheduling
do {
    var clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "short", title: "Quick", seconds: 5))
    clock = clock.addingTimeInterval(6)
    backend.settingsCallbacks.removeFirst()(.authorized)
    check(backend.added.isEmpty, "expired fireAt skips notification add")
}

if failures > 0 {
    print("\(failures) timer check(s) failed")
    exit(1)
}
print("All timer checks passed")
