#!/bin/sh
# Compile and run the pure Swift checks for the iOS shell and Share Extension.
set -eu

cd "$(dirname "$0")/.."
BIN="$(mktemp "${TMPDIR:-/tmp}/qm-ios-checks.XXXXXX")"
trap 'rm -f "$BIN"' EXIT

xcrun swiftc -o "$BIN" \
  Quartermaster/Shared/ShareStore.swift \
  Quartermaster/Quartermaster/ShareIntent.swift \
  Quartermaster/Quartermaster/IncomingURL.swift \
  Quartermaster/Quartermaster/LinkPolicy.swift \
  Quartermaster/Quartermaster/DownloadFilename.swift \
  Quartermaster/QuartermasterShare/SharedImageEncoder.swift \
  Quartermaster/QuartermasterShare/SharePick.swift \
  checks/share/main.swift

"$BIN" Quartermaster/QuartermasterShare/Info.plist

TIMER_BIN="$(mktemp "${TMPDIR:-/tmp}/qm-ios-timer-checks.XXXXXX")"
trap 'rm -f "$BIN" "$TIMER_BIN"' EXIT

xcrun swiftc -o "$TIMER_BIN" \
  Quartermaster/Quartermaster/TimerNotifications.swift \
  checks/timer/main.swift

"$TIMER_BIN"
