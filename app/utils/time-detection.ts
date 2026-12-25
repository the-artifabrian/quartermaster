import { MAX_CUE_SCAN_LENGTH } from './cooking-cues.ts'

export type TimeMatch = {
	durationSeconds: number
	label: string
	startIndex: number
	endIndex: number
}

const UNICODE_FRACTIONS: Record<string, number> = {
	'½': 0.5,
	'⅓': 1 / 3,
	'⅔': 2 / 3,
	'¼': 0.25,
	'¾': 0.75,
	'⅛': 0.125,
}

function parseNumber(s: string): number {
	const trimmed = s.trim()
	// Thousands separator (e.g. "1,500") vs decimal comma (e.g. "1,5").
	let normalized: string
	if (/^\d{1,3}(?:,\d{3})+$/.test(trimmed)) {
		normalized = trimmed.replaceAll(',', '')
	} else if (/^\d+,\d{1,2}$/.test(trimmed)) {
		normalized = trimmed.replace(',', '.')
	} else {
		normalized = trimmed
	}

	// "1½" or "½" (reject trailing garbage like "1½2")
	const unicodeMatch = normalized.match(/^(\d+(?:\.\d+)?)?([½⅓⅔¼¾⅛])$/)
	if (unicodeMatch) {
		const whole = unicodeMatch[1] ? Number(unicodeMatch[1]) : 0
		const frac = UNICODE_FRACTIONS[unicodeMatch[2]!]
		return Number.isFinite(whole) && frac !== undefined
			? whole + frac
			: Number.NaN
	}

	// "1 1/2"
	const fracMatch = normalized.match(/^(\d+)\s+(\d+)\/(\d+)$/)
	if (fracMatch) {
		const denom = parseInt(fracMatch[3]!, 10)
		if (!Number.isFinite(denom) || denom === 0) return Number.NaN
		return parseInt(fracMatch[1]!, 10) + parseInt(fracMatch[2]!, 10) / denom
	}

	// "1/2"
	const simpleFrac = normalized.match(/^(\d+)\/(\d+)$/)
	if (simpleFrac) {
		const denom = parseInt(simpleFrac[2]!, 10)
		if (!Number.isFinite(denom) || denom === 0) return Number.NaN
		return parseInt(simpleFrac[1]!, 10) / denom
	}

	// Strict integer or decimal (rejects "1/2/3", "1.2.3", "1½2", etc.)
	if (!/^\d+(?:\.\d+)?$/.test(normalized)) return Number.NaN
	return Number(normalized)
}

function formatLabel(seconds: number): string {
	let hours = Math.floor(seconds / 3600)
	let minutes = Math.round((seconds % 3600) / 60)
	if (hours > 0) {
		if (minutes === 60) {
			hours += 1
			minutes = 0
		}
		if (minutes > 0) {
			return `${hours} hr ${minutes} min`
		}
		return hours === 1 ? '1 hr' : `${hours} hrs`
	}
	if (seconds < 60) {
		return `${seconds} sec`
	}
	const wholeMinutes = Math.floor(seconds / 60)
	const remSeconds = seconds % 60
	if (remSeconds > 0) {
		return `${wholeMinutes} min ${remSeconds} sec`
	}
	return `${wholeMinutes} min`
}

// Temperature suffix pattern to skip false positives like "350°F" or "180°C".
// Intentionally does NOT inspect before the match, so "Bake at 180° for 10
// minutes" and "Coace la 180° timp de 10 minute" still detect 10 min.
const TEMP_AFTER = /^\s*°[FCfc]/

// The number is `\d[\d./…]*`, never `\d+[\d./…]*`: the trailing class already
// contains digits, so a leading `\d+` makes the split between the two
// quantifiers ambiguous and the engine tries every one of them before it can
// fail. That is O(n³) on a long digit run: 5000 digits (the import schema's
// per-instruction cap) took 2.7 minutes and wedged production. One leading
// digit matches exactly the same language with no ambiguity. `(?:,\d+)*`
// supports both thousands commas ("1,500 seconds") and Romanian decimal commas
// ("1,5 ore") without swallowing trailing punctuation ("for 10, then..."). The
// regression tests at and above MAX_CUE_SCAN_LENGTH live in time-detection.test.ts.
const NUMBER_PAT = `\\d[\\d./½⅓⅔¼¾⅛]*(?:,\\d+)*(?:\\s+\\d+/\\d+)?`
const PREFIX_PAT = `(?:(?:for|about|approximately|around|another|an\\s+additional|timp\\s+de|aproximativ|cam|[îi]nc[ăa])\\s+)?`
const HOUR_UNIT = `(?:hours?|hrs?|ore|or[ăa])`
const MIN_UNIT = `(?:minutes?|mins?|minute|minut|min)`
const SEC_UNIT = `(?:seconds?|secs?|secunde|secund[ăa]|sec)`
const UNIT_PAT = `(?:${HOUR_UNIT}|${MIN_UNIT}|${SEC_UNIT})`
const UNIT_JOIN = `(?:\\s+de\\s+|\\s*)`
const RANGE_CONNECTOR = `(?:\\s*[-–]\\s*|\\s+(?:to|p[âa]n[ăa]\\s+la|la)\\s+)`

function overlapsExisting(
	matches: TimeMatch[],
	startIndex: number,
	endIndex: number,
): boolean {
	return matches.some((e) => startIndex < e.endIndex && endIndex > e.startIndex)
}

/**
 * Detects English and Romanian time references in instruction text and returns
 * structured matches. Ranges default to the lower bound so food does not
 * overcook.
 */
export function detectTimes(text: string): TimeMatch[] {
	// Bounded work per instruction (see MAX_CUE_SCAN_LENGTH).
	if (text.length > MAX_CUE_SCAN_LENGTH) return []

	const matches: TimeMatch[] = []

	// Pattern for combined times: "1 hour 30 minutes", "1 hour and 30 minutes",
	// "1 oră și 30 de minute", "1 oră şi 30 de minute", "2 ore si 15 minute"
	const combinedPattern = new RegExp(
		`(?<![\\p{L}\\p{N}])${PREFIX_PAT}(${NUMBER_PAT})\\s*${HOUR_UNIT}\\s*(?:(?:and|[șşs]i)\\s+)?(${NUMBER_PAT})${UNIT_JOIN}${MIN_UNIT}(?![\\p{L}])`,
		'giu',
	)

	let m: RegExpExecArray | null
	while ((m = combinedPattern.exec(text)) !== null) {
		const hours = parseNumber(m[1]!)
		const minutes = parseNumber(m[2]!)
		if (!Number.isFinite(hours) || !Number.isFinite(minutes)) continue
		const totalSeconds = Math.round(hours * 3600 + minutes * 60)
		if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) continue

		matches.push({
			durationSeconds: totalSeconds,
			label: formatLabel(totalSeconds),
			startIndex: m.index,
			endIndex: m.index + m[0].length,
		})
	}

	// Pattern for standalone "an hour" / "o oră" / "o ora"
	const anHourPattern = new RegExp(
		`(?<![\\p{L}\\p{N}])${PREFIX_PAT}(?:an\\s+hour|o\\s+or[ăa])(?![\\p{L}])`,
		'giu',
	)
	while ((m = anHourPattern.exec(text)) !== null) {
		const endIndex = m.index + m[0].length
		if (overlapsExisting(matches, m.index, endIndex)) continue

		matches.push({
			durationSeconds: 3600,
			label: '1 hr',
			startIndex: m.index,
			endIndex,
		})
	}

	// Main pattern: single or ranged duration (with optional prefix and `de`)
	const mainPattern = new RegExp(
		`(?<![\\p{L}\\p{N}])${PREFIX_PAT}(${NUMBER_PAT})(?:${RANGE_CONNECTOR}(${NUMBER_PAT}))?${UNIT_JOIN}(${UNIT_PAT})(?![\\p{L}])`,
		'giu',
	)

	while ((m = mainPattern.exec(text)) !== null) {
		const endIndex = m.index + m[0].length
		if (overlapsExisting(matches, m.index, endIndex)) continue

		const after = text.slice(endIndex)

		// Skip temperature false positives
		if (TEMP_AFTER.test(after)) continue

		const unit = m[3]!.toLowerCase()
		const first = parseNumber(m[1]!)
		if (!Number.isFinite(first) || first <= 0) continue
		const second = m[2] ? parseNumber(m[2]) : null
		// Default ranges to the lower bound so food does not overcook.
		const value =
			second !== null && Number.isFinite(second) && second > 0
				? Math.min(first, second)
				: first

		if (!Number.isFinite(value) || value <= 0) continue

		let seconds: number
		if (
			unit.startsWith('hour') ||
			unit.startsWith('hr') ||
			unit === 'oră' ||
			unit === 'ora' ||
			unit === 'ore'
		) {
			seconds = Math.round(value * 3600)
		} else if (unit.startsWith('min')) {
			seconds = Math.round(value * 60)
		} else {
			seconds = Math.round(value)
		}

		if (!Number.isFinite(seconds) || seconds <= 0) continue

		matches.push({
			durationSeconds: seconds,
			label: formatLabel(seconds),
			startIndex: m.index,
			endIndex,
		})
	}

	// Sort by position in text
	matches.sort((a, b) => a.startIndex - b.startIndex)

	return matches
}
