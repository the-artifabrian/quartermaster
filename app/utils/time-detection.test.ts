import { describe, expect, test } from 'vitest'
import { MAX_CUE_SCAN_LENGTH } from './cooking-cues.ts'
import { detectTimes } from './time-detection.ts'

describe('detectTimes', () => {
	test('basic: "Cook for 15 minutes"', () => {
		const matches = detectTimes('Cook for 15 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(900)
		expect(matches[0]!.label).toBe('15 min')
	})

	test('singular: "1 minute"', () => {
		const matches = detectTimes('Stir for 1 minute')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(60)
	})

	test('plural: "15 minutes"', () => {
		const matches = detectTimes('Simmer 15 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(900)
	})

	test('short form: "5 min"', () => {
		const matches = detectTimes('Cook 5 min')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(300)
	})

	test('short form: "10 mins"', () => {
		const matches = detectTimes('Bake 10 mins')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(600)
	})

	test('short form: "2 hrs"', () => {
		const matches = detectTimes('Slow cook 2 hrs')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(7200)
	})

	test('ranges: "20-30 minutes" → lower bound (1200s)', () => {
		const matches = detectTimes('Bake for 20-30 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(1200)
		expect(matches[0]!.label).toBe('20 min')
	})

	test('"to" ranges: "12 to 15 minutes" → lower bound (720s)', () => {
		const matches = detectTimes('Bake for 12 to 15 minutes until golden')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(720)
		expect(matches[0]!.label).toBe('12 min')
	})

	test('"to" ranges with hours and seconds: "1 to 2 hours", "30 to 45 seconds"', () => {
		const hours = detectTimes('Simmer for 1 to 2 hours')
		expect(hours).toHaveLength(1)
		expect(hours[0]!.durationSeconds).toBe(3600)
		expect(hours[0]!.label).toBe('1 hr')

		const secs = detectTimes('Whisk 30 to 45 seconds')
		expect(secs).toHaveLength(1)
		expect(secs[0]!.durationSeconds).toBe(30)
		expect(secs[0]!.label).toBe('30 sec')
	})

	test('sample household range: "55 to 60 minutes" → 3300s / 55 min', () => {
		const matches = detectTimes(
			'Pour into the tin and bake for 55 to 60 minutes, until a skewer comes out clean.',
		)
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(3300)
		expect(matches[0]!.label).toBe('55 min')
	})

	test('inverted range still picks the lower bound: "30-20 minutes" → 1200s', () => {
		const matches = detectTimes('Bake 30-20 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(1200)
		expect(matches[0]!.label).toBe('20 min')
	})

	test('Romanian singular and plural units: minut, minute, min, oră, ora, ore, secundă, secunda, secunde, sec', () => {
		expect(detectTimes('Amestecă 1 minut')[0]?.durationSeconds).toBe(60)
		expect(detectTimes('Fierbe 15 minute')[0]?.durationSeconds).toBe(900)
		expect(detectTimes('Coace 20 de minute')[0]?.durationSeconds).toBe(1200)
		expect(detectTimes('Călește 5 min')[0]?.durationSeconds).toBe(300)
		expect(detectTimes('Lasă 1 oră')[0]?.durationSeconds).toBe(3600)
		expect(detectTimes('Lasă 1 ora')[0]?.durationSeconds).toBe(3600)
		expect(detectTimes('Gătește 2 ore')[0]?.durationSeconds).toBe(7200)
		expect(detectTimes('Bate 1 secundă')[0]?.durationSeconds).toBe(1)
		expect(detectTimes('Bate 1 secunda')[0]?.durationSeconds).toBe(1)
		expect(detectTimes('Bate 30 de secunde')[0]?.durationSeconds).toBe(30)
		expect(detectTimes('Bate 10 sec')[0]?.durationSeconds).toBe(10)
	})

	test('Romanian standalone "o oră" / "o ora" → 3600s', () => {
		const withDiacritic = detectTimes('Lasă aluatul la dospit o oră')
		expect(withDiacritic).toHaveLength(1)
		expect(withDiacritic[0]!.durationSeconds).toBe(3600)
		expect(withDiacritic[0]!.label).toBe('1 hr')

		const withoutDiacritic = detectTimes('Fierbe la foc mic o ora')
		expect(withoutDiacritic).toHaveLength(1)
		expect(withoutDiacritic[0]!.durationSeconds).toBe(3600)
	})

	test('Romanian combined duration: "1 oră și 30 de minute", "2 ore si 15 minute"', () => {
		const first = detectTimes('Coace timp de 1 oră și 30 de minute')
		expect(first).toHaveLength(1)
		expect(first[0]!.durationSeconds).toBe(5400)
		expect(first[0]!.label).toBe('1 hr 30 min')

		const second = detectTimes('Lasă 2 ore si 15 minute la rece')
		expect(second).toHaveLength(1)
		expect(second[0]!.durationSeconds).toBe(8100)
		expect(second[0]!.label).toBe('2 hr 15 min')
	})

	test('Romanian ranges: "până la" and "la" default to lower bound', () => {
		const panaLa = detectTimes('Coace 12 până la 15 minute')
		expect(panaLa).toHaveLength(1)
		expect(panaLa[0]!.durationSeconds).toBe(720)
		expect(panaLa[0]!.label).toBe('12 min')

		const panaLaAscii = detectTimes('Fierbe 20 pana la 25 de minute')
		expect(panaLaAscii).toHaveLength(1)
		expect(panaLaAscii[0]!.durationSeconds).toBe(1200)

		const la = detectTimes('Prăjește 3 la 5 minute')
		expect(la).toHaveLength(1)
		expect(la[0]!.durationSeconds).toBe(180)
		expect(la[0]!.label).toBe('3 min')
	})

	test('Romanian comma decimals and cedilla ş', () => {
		const commaHours = detectTimes('Coace 1,5 ore')
		expect(commaHours).toHaveLength(1)
		expect(commaHours[0]!.durationSeconds).toBe(5400)
		expect(commaHours[0]!.label).toBe('1 hr 30 min')

		const commaRange = detectTimes('Coace 1,5 până la 2,5 ore')
		expect(commaRange).toHaveLength(1)
		expect(commaRange[0]!.durationSeconds).toBe(5400)

		const trailingComma = detectTimes('Cook for 10, then simmer 5 minutes')
		expect(trailingComma).toHaveLength(1)
		expect(trailingComma[0]!.durationSeconds).toBe(300)

		const cedilla = detectTimes('Fierbe 1 oră şi 30 de minute')
		expect(cedilla).toHaveLength(1)
		expect(cedilla[0]!.durationSeconds).toBe(5400)
		expect(cedilla[0]!.label).toBe('1 hr 30 min')
	})

	test('division by zero (1/0) is ignored safely instead of returning Infinity', () => {
		expect(detectTimes('Bake for 1/0 minutes')).toEqual([])
		expect(detectTimes('Bake for 1 1/0 hours')).toEqual([])
		expect(detectTimes('Cook 1/0 hour 30 minutes')).toHaveLength(1)
		expect(detectTimes('Bake for 1/0-10 minutes')).toEqual([])
	})

	test('formatLabel carries rounded 60 minutes into hours instead of "1 hr 60 min"', () => {
		const matches = detectTimes('Cook for 1 hour 59.9 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.label).toBe('2 hrs')
	})

	test('bare degree symbol before duration does not drop the duration', () => {
		const english = detectTimes('Bake at 180° for 10 minutes')
		expect(english).toHaveLength(1)
		expect(english[0]!.durationSeconds).toBe(600)
		expect(english[0]!.label).toBe('10 min')

		const romanian = detectTimes('Coace la 180° timp de 10 minute')
		expect(romanian).toHaveLength(1)
		expect(romanian[0]!.durationSeconds).toBe(600)
		expect(romanian[0]!.label).toBe('10 min')
	})

	test('edge cases: 48 hours, 1,500 seconds, malformed fractions/unicode, 1.5 minutes, and 0-10 minutes', () => {
		const longMarinate = detectTimes('Marinate for 48 hours')
		expect(longMarinate).toHaveLength(1)
		expect(longMarinate[0]!.durationSeconds).toBe(48 * 3600)
		expect(longMarinate[0]!.label).toBe('48 hrs')

		const thousands = detectTimes('Wait 1,500 seconds')
		expect(thousands).toHaveLength(1)
		expect(thousands[0]!.durationSeconds).toBe(1500)
		expect(thousands[0]!.label).toBe('25 min')

		expect(detectTimes('Cook for 1/2/3 minutes')).toEqual([])
		expect(detectTimes('Cook for 1½2 minutes')).toEqual([])

		const fractionalMin = detectTimes('Stir for 1.5 minutes')
		expect(fractionalMin).toHaveLength(1)
		expect(fractionalMin[0]!.durationSeconds).toBe(90)
		expect(fractionalMin[0]!.label).toBe('1 min 30 sec')

		const zeroLower = detectTimes('Cook for 0-10 minutes')
		expect(zeroLower).toEqual([])
	})

	test('Romanian non-unit words do not trigger false positives', () => {
		expect(detectTimes('Servește într-un oraș sau 2 orașe')).toEqual([])
		expect(detectTimes('Pune 3 ouă la fiert')).toEqual([])
		expect(detectTimes('Așteaptă 10 minte')).toEqual([])
		expect(detectTimes('Adaugă 20 de grame de sare')).toEqual([])
		expect(detectTimes('O orare flexibilă')).toEqual([])
		expect(
			detectTimes('Preîncălzește la 180°C timp de 10 minute'),
		).toHaveLength(1)
	})

	test('fractions: "1.5 hours" → 5400s', () => {
		const matches = detectTimes('Simmer for 1.5 hours')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(5400)
	})

	test('unicode fractions: "1½ hours" → 5400s', () => {
		const matches = detectTimes('Braise for 1½ hours')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(5400)
	})

	test('combined: "1 hour 30 minutes" → 5400s', () => {
		const matches = detectTimes('Cook for 1 hour 30 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(5400)
		expect(matches[0]!.label).toBe('1 hr 30 min')
	})

	test('combined with "and": "1 hour and 30 minutes"', () => {
		const matches = detectTimes('Bake for 1 hour and 30 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(5400)
	})

	test('seconds: "30 seconds" → 30s', () => {
		const matches = detectTimes('Microwave for 30 seconds')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(30)
		expect(matches[0]!.label).toBe('30 sec')
	})

	test('prefix: "about 15 minutes"', () => {
		const matches = detectTimes('Cook about 15 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(900)
	})

	test('prefix: "approximately 20 minutes"', () => {
		const matches = detectTimes('Bake approximately 20 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(1200)
	})

	test('prefix: "another 5 minutes"', () => {
		const matches = detectTimes('Cook another 5 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(300)
	})

	test('prefix: "an additional 10 minutes"', () => {
		const matches = detectTimes('Bake an additional 10 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(600)
	})

	test('multiple: "sauté 5 minutes then bake 25 minutes"', () => {
		const matches = detectTimes('Sauté 5 minutes then bake 25 minutes')
		expect(matches).toHaveLength(2)
		expect(matches[0]!.durationSeconds).toBe(300)
		expect(matches[1]!.durationSeconds).toBe(1500)
	})

	test('temperature false positive: "Preheat to 350°F for 10 minutes" → only 10 min', () => {
		const matches = detectTimes('Preheat to 350°F for 10 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(600)
		expect(matches[0]!.label).toBe('10 min')
	})

	test('no match: "Add 3 eggs" → []', () => {
		const matches = detectTimes('Add 3 eggs')
		expect(matches).toHaveLength(0)
	})

	test('"an hour" → 3600s', () => {
		const matches = detectTimes('Let rise for an hour')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(3600)
		expect(matches[0]!.label).toBe('1 hr')
	})

	test('no match: "a few minutes" → [] (too vague)', () => {
		const matches = detectTimes('Wait a few minutes')
		expect(matches).toHaveLength(0)
	})

	test('matches include correct start/end indices', () => {
		const text = 'Cook for 15 minutes until done'
		const matches = detectTimes(text)
		expect(matches).toHaveLength(1)
		const matched = text.slice(matches[0]!.startIndex, matches[0]!.endIndex)
		expect(matched).toContain('15 minutes')
	})

	test('em dash range: "20–30 minutes" → lower bound (1200s)', () => {
		const matches = detectTimes('Bake for 20–30 minutes')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(1200)
		expect(matches[0]!.label).toBe('20 min')
	})

	test('1 hour (not combined)', () => {
		const matches = detectTimes('Simmer for 1 hour')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(3600)
		expect(matches[0]!.label).toBe('1 hr')
	})

	test('2 hours', () => {
		const matches = detectTimes('Braise for 2 hours')
		expect(matches).toHaveLength(1)
		expect(matches[0]!.durationSeconds).toBe(7200)
		expect(matches[0]!.label).toBe('2 hrs')
	})

	// A number pattern like `\d+[\d./…]*` takes O(n³) time on a long run of
	// digits. The trailing class also matches digits, so every split between the
	// two quantifiers is tried before the match can fail. 5000 digits (the import
	// cap for one instruction) took about 2.7 minutes and wedged production on
	// 2026-09-11.
	test('adversarial inputs right at MAX_CUE_SCAN_LENGTH stay fast (< 100ms)', () => {
		const inputs = [
			'9'.repeat(MAX_CUE_SCAN_LENGTH),
			'1/'.repeat(990),
			'1,'.repeat(990),
			'1.1.1'.repeat(390),
			`${'1'.repeat(900)} to ${'2'.repeat(900)}`,
			`${'1'.repeat(900)} până la ${'2'.repeat(900)}`,
			`${'1'.repeat(900)} oră și ${'2'.repeat(900)}`,
			`${'1'.repeat(900)}-${'2'.repeat(900)}`,
		]
		for (const input of inputs) {
			// Ensure every adversarial input actually runs through the regexes.
			expect(input.length).toBeLessThanOrEqual(MAX_CUE_SCAN_LENGTH)
			const started = performance.now()
			expect(detectTimes(input)).toEqual([])
			expect(performance.now() - started).toBeLessThan(100)
		}
	})

	test('a long digit run (5000 digits) past MAX_CUE_SCAN_LENGTH degrades fast (< 50ms)', () => {
		const inputs = [
			'9'.repeat(5000),
			`${'1'.repeat(2400)} to ${'2'.repeat(2400)}`,
			`${'1'.repeat(2400)} până la ${'2'.repeat(2400)}`,
			`${'1'.repeat(2400)} oră și ${'2'.repeat(2400)}`,
			`${'1'.repeat(2400)}-${'2'.repeat(2400)}`,
		]
		for (const input of inputs) {
			const started = performance.now()
			expect(detectTimes(input)).toEqual([])
			expect(performance.now() - started).toBeLessThan(50)
		}
	})

	test('text past the scan cap degrades to no cues instead of scanning', () => {
		const overCap = 'Bake for 25 minutes. '.repeat(200)
		expect(overCap.length).toBeGreaterThan(MAX_CUE_SCAN_LENGTH)

		const started = Date.now()
		expect(detectTimes(overCap)).toEqual([])
		expect(Date.now() - started).toBeLessThan(1000)
	})
})
