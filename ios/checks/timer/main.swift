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
    private let lock = NSLock()
    private var _settingsCallbacks: [(TimerAuthStatus) -> Void] = []
    private var _authCallbacks: [(Bool) -> Void] = []
    private var _events: [String] = []
    private var _added: [(id: String, title: String, remaining: TimeInterval)] = []
    private var _authRequestCount = 0

    var events: [String] { lock.lock(); defer { lock.unlock() }; return _events }
    var added: [(id: String, title: String, remaining: TimeInterval)] { lock.lock(); defer { lock.unlock() }; return _added }
    var authRequestCount: Int { lock.lock(); defer { lock.unlock() }; return _authRequestCount }

    func popSettingsCallback() -> ((TimerAuthStatus) -> Void)? {
        lock.lock()
        defer { lock.unlock() }
        return _settingsCallbacks.isEmpty ? nil : _settingsCallbacks.removeFirst()
    }

    func popAuthCallback() -> ((Bool) -> Void)? {
        lock.lock()
        defer { lock.unlock() }
        return _authCallbacks.isEmpty ? nil : _authCallbacks.removeFirst()
    }

    func getAuthStatus(completion: @escaping (TimerAuthStatus) -> Void) {
        lock.lock()
        _settingsCallbacks.append(completion)
        lock.unlock()
    }

    func requestAuthorization(completion: @escaping (Bool) -> Void) {
        lock.lock()
        _authRequestCount += 1
        _authCallbacks.append(completion)
        lock.unlock()
    }

    func addNotification(identifier: String, title: String, remainingSeconds: TimeInterval) {
        lock.lock()
        _events.append("add:\(identifier)")
        _added.append((id: identifier, title: title, remaining: remainingSeconds))
        lock.unlock()
    }

    func removePending(identifier: String) {
        lock.lock()
        _events.append("removePending:\(identifier)")
        lock.unlock()
    }

    func removeDelivered(identifier: String) {
        lock.lock()
        _events.append("removeDelivered:\(identifier)")
        lock.unlock()
    }
}

func drain(_ coord: TimerScheduleCoordinator) {
    coord.sync {}
}

// 1. Cancel during getNotificationSettings drops add
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "t1", title: "Soup", seconds: 60))
    drain(coord)
    coord.handle(.cancel(id: "t1"))
    drain(coord)
    backend.popSettingsCallback()?(.authorized)
    drain(coord)
    check(backend.added.isEmpty, "cancel during getAuthStatus drops scheduled notification")
}

// 2. Supersede during getNotificationSettings drops stale version and keeps latest
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "t1", title: "Old", seconds: 60))
    drain(coord)
    coord.handle(.schedule(id: "t1", title: "New", seconds: 120))
    drain(coord)
    backend.popSettingsCallback()?(.authorized)
    drain(coord)
    backend.popSettingsCallback()?(.authorized)
    drain(coord)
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
    drain(coord)
    backend.popSettingsCallback()?(.notDetermined)
    drain(coord)
    coord.handle(.cancel(id: "t1"))
    drain(coord)
    backend.popAuthCallback()?(true)
    drain(coord)
    check(backend.added.isEmpty, "cancel during requestAuthorization drops scheduled notification")
}

// 4. Concurrent .notDetermined schedules coalesce into one auth prompt
do {
    var clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "a", title: "Chicken", seconds: 600))
    drain(coord)
    coord.handle(.schedule(id: "b", title: "Potatoes", seconds: 900))
    drain(coord)
    backend.popSettingsCallback()?(.notDetermined)
    drain(coord)
    backend.popSettingsCallback()?(.notDetermined)
    drain(coord)
    check(backend.authRequestCount == 1, "concurrent notDetermined schedules coalesce into one auth prompt")
    clock = clock.addingTimeInterval(10)
    backend.popAuthCallback()?(true)
    drain(coord)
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
    drain(coord)
    clock = clock.addingTimeInterval(6)
    backend.popSettingsCallback()?(.authorized)
    drain(coord)
    check(backend.added.isEmpty, "expired fireAt skips notification add")
}

// 6. Cancel-before-commit interleaving on the serial queue never adds a stale notification
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "race", title: "Stew", seconds: 120))
    drain(coord)
    let authDone = backend.popSettingsCallback()!
    // Fire cancel and settings callback back-to-back from separate threads.
    let group = DispatchGroup()
    group.enter()
    DispatchQueue.global().async {
        coord.handle(.cancel(id: "race"))
        group.leave()
    }
    group.enter()
    DispatchQueue.global().async {
        authDone(.authorized)
        group.leave()
    }
    group.wait()
    drain(coord)
    // Either cancel won before commit (0 adds) or commit ran atomically before
    // cancel's removePending (so the final event is removePending/removeDelivered).
    if !backend.added.isEmpty {
        check(
            backend.events.last == "removeDelivered:qm.timer.race",
            "if commit ran before cancel, cancel cleans up atomically after it"
        )
    } else {
        check(true, "cancel prevented stale commit")
    }
}

// 7. Supersede-before-commit on the same serial queue never leaves old notification last
do {
    let clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeBackend()
    let coord = TimerScheduleCoordinator(backend: backend, now: { clock })
    coord.handle(.schedule(id: "dup", title: "First", seconds: 60))
    drain(coord)
    let firstCallback = backend.popSettingsCallback()!
    coord.handle(.schedule(id: "dup", title: "Second", seconds: 180))
    drain(coord)
    let secondCallback = backend.popSettingsCallback()!
    // Resolve second first, then stale first: stale first must be ignored completely.
    secondCallback(.authorized)
    drain(coord)
    firstCallback(.authorized)
    drain(coord)
    check(
        backend.added.count == 1 && backend.added[0].title == "Second",
        "stale first callback resolving after second commit is dropped atomically"
    )
}

// --- AlarmKitTimerCoordinator -----------------------------------------------

final class FakeAlarmKitBackend: AlarmKitTimerBackend {
    private let lock = NSLock()
    private var _authStatus: TimerAuthStatus = .authorized
    private var _authCallbacks: [(Bool) -> Void] = []
    private var _scheduleCallbacks: [(uuid: UUID, title: String, remaining: TimeInterval, completion: (Bool) -> Void)] = []
    private var _cancelledUUIDs: [UUID] = []
    private var _authRequestCount = 0

    var authStatus: TimerAuthStatus {
        get { lock.lock(); defer { lock.unlock() }; return _authStatus }
        set { lock.lock(); _authStatus = newValue; lock.unlock() }
    }
    var authRequestCount: Int { lock.lock(); defer { lock.unlock() }; return _authRequestCount }
    var scheduledCount: Int { lock.lock(); defer { lock.unlock() }; return _scheduleCallbacks.count }
    var cancelledUUIDs: [UUID] { lock.lock(); defer { lock.unlock() }; return _cancelledUUIDs }

    func popAuthCallback() -> ((Bool) -> Void)? {
        lock.lock()
        defer { lock.unlock() }
        return _authCallbacks.isEmpty ? nil : _authCallbacks.removeFirst()
    }

    func popSchedule() -> (uuid: UUID, title: String, remaining: TimeInterval, completion: (Bool) -> Void)? {
        lock.lock()
        defer { lock.unlock() }
        return _scheduleCallbacks.isEmpty ? nil : _scheduleCallbacks.removeFirst()
    }

    func currentAuthStatus() -> TimerAuthStatus {
        lock.lock()
        defer { lock.unlock() }
        return _authStatus
    }

    func requestAuthorization(completion: @escaping (Bool) -> Void) {
        lock.lock()
        _authRequestCount += 1
        _authCallbacks.append(completion)
        lock.unlock()
    }

    func scheduleAlarm(
        uuid: UUID,
        title: String,
        remainingSeconds: TimeInterval,
        completion: @escaping (Bool) -> Void
    ) {
        lock.lock()
        _scheduleCallbacks.append((uuid: uuid, title: title, remaining: remainingSeconds, completion: completion))
        lock.unlock()
    }

    func cancelAlarm(uuid: UUID) {
        lock.lock()
        _cancelledUUIDs.append(uuid)
        lock.unlock()
    }
}

func drain(_ coord: AlarmKitTimerCoordinator) {
    coord.sync {}
}

// 1. Valid UUID string ID preserved verbatim; non-UUID string ID mapped consistently across schedule + cancel
do {
    let backend = FakeAlarmKitBackend()
    let coord = AlarmKitTimerCoordinator(backend: backend, now: { Date(timeIntervalSince1970: 1_000) })
    let fixedUUID = UUID(uuidString: "11111111-2222-3333-4444-555555555555")!
    coord.handle(.schedule(id: fixedUUID.uuidString, title: "Pasta", seconds: 480))
    drain(coord)
    let first = backend.popSchedule()
    check(first?.uuid == fixedUUID, "AlarmKit preserves valid UUID id verbatim")
    first?.completion(true)
    drain(coord)

    coord.handle(.schedule(id: "web-timer-abc", title: "Tea", seconds: 180))
    drain(coord)
    let nonUUID = backend.popSchedule()
    check(nonUUID != nil, "AlarmKit maps non-UUID string id to a UUID")
    nonUUID?.completion(true)
    drain(coord)

    coord.handle(.cancel(id: "web-timer-abc"))
    drain(coord)
    check(backend.cancelledUUIDs == [nonUUID!.uuid], "AlarmKit cancel uses the same mapped UUID")
}

// 2. Authorized schedule succeeds -> emits .scheduled
do {
    let backend = FakeAlarmKitBackend()
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "ok-1", title: "Roast", seconds: 900))
    drain(coord)
    let req = backend.popSchedule()
    req?.completion(true)
    drain(coord)
    check(results.count == 1 && results[0].0 == "ok-1" && results[0].1 == .scheduled, "AlarmKit authorized schedule emits .scheduled")
}

// 3. .denied auth status -> emits .denied, never calls schedule
do {
    let backend = FakeAlarmKitBackend()
    backend.authStatus = .denied
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "denied-1", title: "Eggs", seconds: 300))
    drain(coord)
    check(backend.scheduledCount == 0, "AlarmKit denied auth never calls scheduleAlarm")
    check(results.count == 1 && results[0].0 == "denied-1" && results[0].1 == .denied, "AlarmKit denied auth emits .denied")
}

// 4. .notDetermined coalesces concurrent schedules into 1 auth prompt (decline -> .denied; grant -> adjusted remaining + .scheduled)
do {
    let backend = FakeAlarmKitBackend()
    backend.authStatus = .notDetermined
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "d1", title: "Soup", seconds: 600))
    coord.handle(.schedule(id: "d2", title: "Rice", seconds: 900))
    drain(coord)
    check(backend.authRequestCount == 1, "AlarmKit coalesces concurrent auth prompts (decline case)")
    backend.popAuthCallback()?(false)
    drain(coord)
    check(backend.scheduledCount == 0, "AlarmKit declined auth does not schedule")
    check(
        results.count == 2 && results.allSatisfy { $0.1 == .denied },
        "AlarmKit declined auth emits .denied for all waiters"
    )
}

do {
    var clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeAlarmKitBackend()
    backend.authStatus = .notDetermined
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { clock },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "g1", title: "Chicken", seconds: 600))
    coord.handle(.schedule(id: "g2", title: "Potatoes", seconds: 900))
    drain(coord)
    check(backend.authRequestCount == 1, "AlarmKit coalesces concurrent auth prompts (grant case)")
    clock = clock.addingTimeInterval(15)
    backend.popAuthCallback()?(true)
    drain(coord)
    let first = backend.popSchedule()
    let second = backend.popSchedule()
    check(
        first != nil && second != nil && Int(first!.remaining.rounded()) == 585 && Int(second!.remaining.rounded()) == 885,
        "AlarmKit grant adjusts remaining seconds for auth delay"
    )
    first?.completion(true)
    second?.completion(true)
    drain(coord)
    check(
        results.count == 2 && results.allSatisfy { $0.1 == .scheduled },
        "AlarmKit grant emits .scheduled after backend succeeds"
    )
}

// 5. Backend failure (e.g. maximumLimitReached) -> emits .failed
do {
    let backend = FakeAlarmKitBackend()
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "fail-1", title: "Stew", seconds: 600))
    drain(coord)
    backend.popSchedule()?.completion(false)
    drain(coord)
    check(results.count == 1 && results[0].0 == "fail-1" && results[0].1 == .failed, "AlarmKit backend failure emits .failed")
}

// 6. Cancel during auth drops commit and does not emit .scheduled
do {
    let backend = FakeAlarmKitBackend()
    backend.authStatus = .notDetermined
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "cancel-auth", title: "Broth", seconds: 300))
    drain(coord)
    coord.handle(.cancel(id: "cancel-auth"))
    drain(coord)
    backend.popAuthCallback()?(true)
    drain(coord)
    check(backend.scheduledCount == 0 && results.isEmpty, "AlarmKit cancel during auth drops commit and result")
}

// 7. Supersede during auth drops old version and only commits/emits latest
do {
    let backend = FakeAlarmKitBackend()
    backend.authStatus = .notDetermined
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "sup-1", title: "Old", seconds: 60))
    drain(coord)
    coord.handle(.schedule(id: "sup-1", title: "New", seconds: 120))
    drain(coord)
    backend.popAuthCallback()?(true)
    drain(coord)
    let req = backend.popSchedule()
    check(backend.scheduledCount == 0 && req?.title == "New", "AlarmKit supersede during auth schedules only latest version")
    req?.completion(true)
    drain(coord)
    check(results.count == 1 && results[0].0 == "sup-1" && results[0].1 == .scheduled, "AlarmKit supersede emits only latest result")
}

// 8. Elapsed fireAt skips schedule and emits .failed
do {
    var clock = Date(timeIntervalSince1970: 1_000)
    let backend = FakeAlarmKitBackend()
    backend.authStatus = .notDetermined
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { clock },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    coord.handle(.schedule(id: "exp-1", title: "Quick", seconds: 5))
    drain(coord)
    clock = clock.addingTimeInterval(6)
    backend.popAuthCallback()?(true)
    drain(coord)
    check(backend.scheduledCount == 0, "AlarmKit expired fireAt skips backend schedule")
    check(results.count == 1 && results[0].0 == "exp-1" && results[0].1 == .failed, "AlarmKit expired fireAt emits .failed")
}

// 9. Cancel arriving while async scheduleAlarm is in flight cleans up orphan alarm on completion
do {
    let backend = FakeAlarmKitBackend()
    var results: [(String, TimerScheduleOutcome)] = []
    let coord = AlarmKitTimerCoordinator(
        backend: backend,
        now: { Date(timeIntervalSince1970: 1_000) },
        onResult: { id, outcome in results.append((id, outcome)) }
    )
    let fixedUUID = UUID(uuidString: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")!
    coord.handle(.schedule(id: fixedUUID.uuidString, title: "Sauce", seconds: 120))
    drain(coord)
    let inFlight = backend.popSchedule()
    coord.handle(.cancel(id: fixedUUID.uuidString))
    drain(coord)
    let cancelsBeforeFinish = backend.cancelledUUIDs.count
    inFlight?.completion(true)
    drain(coord)
    check(
        backend.cancelledUUIDs.count == cancelsBeforeFinish + 1 && backend.cancelledUUIDs.last == fixedUUID,
        "AlarmKit cancel during in-flight schedule cleans up orphan alarm when schedule completes"
    )
    check(results.isEmpty, "AlarmKit cancel during in-flight schedule emits no result")
}

if failures > 0 {
    print("\(failures) timer check(s) failed")
    exit(1)
}
print("All timer checks passed")
