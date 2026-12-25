// Checks for TimerNotificationRules (JSON parsing, bounds, identifier prefixing).
// Run on macOS with:
//
//   sh ios/checks/run.sh

import Foundation

var failures = 0
func check(_ ok: Bool, _ name: String, line: Int = #line) {
    if ok { print("ok   \(name)") } else { failures += 1; print("FAIL \(name) (line \(line))") }
}

// Valid schedule
let sched = TimerNotificationRules.parse(
    #"{"action":"schedule","id":"abc-123","title":"  Roast Chicken · 12 min  ","seconds":720}"#
)
check(
    sched == .schedule(id: "abc-123", title: "Roast Chicken · 12 min", seconds: 720),
    "valid schedule command trims title"
)

// Bounds: 1s and 86400s accepted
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

// Out-of-bounds seconds rejected
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":0}"#) == nil, "0 seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":-5}"#) == nil, "negative seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":86401}"#) == nil, "86401 seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":12.5}"#) == nil, "fractional seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":true}"#) == nil, "boolean seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad","seconds":"60"}"#) == nil, "string seconds rejected")
check(TimerNotificationRules.parse(#"{"action":"schedule","id":"t1","title":"Bad"}"#) == nil, "missing seconds rejected")

// Title clamping & empty rejection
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

// ID validation
check(TimerNotificationRules.parse(#"{"action":"cancel","id":"abc-123"}"#) == .cancel(id: "abc-123"), "valid cancel command")
check(TimerNotificationRules.parse(#"{"action":"cancel","id":"  "}"#) == nil, "blank id rejected")
let longID = String(repeating: "a", count: 129)
check(TimerNotificationRules.parse(#"{"action":"cancel","id":"\#(longID)"}"#) == nil, "oversized id rejected")

// Malformed & unknown action
check(TimerNotificationRules.parse("not json") == nil, "non-JSON rejected")
check(TimerNotificationRules.parse("[]") == nil, "array JSON rejected")
check(TimerNotificationRules.parse(#"{"action":"unknown","id":"t1"}"#) == nil, "unknown action rejected")

// Identifier prefixing
check(TimerNotificationRules.identifier(for: "abc-123") == "qm.timer.abc-123", "identifier prefixed with qm.timer.")
check(TimerNotificationRules.isTimerIdentifier("qm.timer.abc-123"), "isTimerIdentifier accepts prefixed id")
check(!TimerNotificationRules.isTimerIdentifier("other.abc-123"), "isTimerIdentifier rejects unprefixed id")

if failures > 0 {
    print("\(failures) timer check(s) failed")
    exit(1)
}
print("All timer checks passed")
