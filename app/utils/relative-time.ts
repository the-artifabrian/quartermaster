const relativeTimeFormat = new Intl.RelativeTimeFormat('en', {
	numeric: 'auto',
})

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const MONTH = 30 * DAY
const YEAR = 365 * DAY

export function formatRelativeTime(date: Date, now: Date = new Date()): string {
	const diffMs = now.getTime() - date.getTime()
	if (diffMs < 45 * SEC) return 'just now'
	if (diffMs < 45 * MIN) {
		return relativeTimeFormat.format(
			-Math.max(1, Math.round(diffMs / MIN)),
			'minute',
		)
	}
	if (diffMs < 22 * HOUR) {
		return relativeTimeFormat.format(
			-Math.max(1, Math.round(diffMs / HOUR)),
			'hour',
		)
	}
	if (diffMs < 26 * DAY) {
		return relativeTimeFormat.format(
			-Math.max(1, Math.round(diffMs / DAY)),
			'day',
		)
	}
	if (diffMs < 320 * DAY) {
		return relativeTimeFormat.format(
			-Math.max(1, Math.round(diffMs / MONTH)),
			'month',
		)
	}
	return relativeTimeFormat.format(
		-Math.max(1, Math.round(diffMs / YEAR)),
		'year',
	)
}

export function getRelativeTime(date: Date): string {
	const now = Date.now()
	const diffMs = now - date.getTime()
	const diffMin = Math.floor(diffMs / 60_000)
	if (diffMin < 1) return 'just now'
	if (diffMin < 60) return `${diffMin}m ago`
	const diffHr = Math.floor(diffMin / 60)
	if (diffHr < 24) return `${diffHr}h ago`
	const diffDay = Math.floor(diffHr / 24)
	if (diffDay < 7) return `${diffDay}d ago`
	return date.toLocaleDateString()
}
