import { describe, expect, test } from 'vitest'
import { formatRelativeTime, getRelativeTime } from './relative-time.ts'

const NOW = new Date('2026-06-15T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR

describe('formatRelativeTime', () => {
	test('clamps future dates (clock skew) to just now', () => {
		expect(formatRelativeTime(new Date(NOW.getTime() + 10 * SEC), NOW)).toBe(
			'just now',
		)
		expect(formatRelativeTime(new Date(NOW.getTime() + 2 * HOUR), NOW)).toBe(
			'just now',
		)
	})

	test('returns just now below 45 seconds', () => {
		expect(formatRelativeTime(NOW, NOW)).toBe('just now')
		expect(formatRelativeTime(ago(44 * SEC), NOW)).toBe('just now')
	})

	test('formats minutes from 45 seconds up to 44 minutes', () => {
		expect(formatRelativeTime(ago(45 * SEC), NOW)).toBe('1 minute ago')
		expect(formatRelativeTime(ago(2 * MIN), NOW)).toBe('2 minutes ago')
		expect(formatRelativeTime(ago(44 * MIN), NOW)).toBe('44 minutes ago')
	})

	test('formats hours from 45 minutes up to 21 hours', () => {
		expect(formatRelativeTime(ago(45 * MIN), NOW)).toBe('1 hour ago')
		expect(formatRelativeTime(ago(5 * HOUR), NOW)).toBe('5 hours ago')
		expect(formatRelativeTime(ago(21 * HOUR), NOW)).toBe('21 hours ago')
	})

	test('formats days using auto numeric phrasing', () => {
		expect(formatRelativeTime(ago(22 * HOUR), NOW)).toBe('yesterday')
		expect(formatRelativeTime(ago(5 * DAY), NOW)).toBe('5 days ago')
		expect(formatRelativeTime(ago(25 * DAY), NOW)).toBe('25 days ago')
	})

	test('formats months using auto numeric phrasing', () => {
		expect(formatRelativeTime(ago(30 * DAY), NOW)).toBe('last month')
		expect(formatRelativeTime(ago(95 * DAY), NOW)).toBe('3 months ago')
	})

	test('formats years using auto numeric phrasing', () => {
		expect(formatRelativeTime(ago(365 * DAY), NOW)).toBe('last year')
		expect(formatRelativeTime(ago(730 * DAY), NOW)).toBe('2 years ago')
	})
})

describe('getRelativeTime', () => {
	test('keeps compact format for admin users view', () => {
		expect(getRelativeTime(new Date())).toBe('just now')
		expect(getRelativeTime(new Date(Date.now() - 5 * MIN))).toBe('5m ago')
		expect(getRelativeTime(new Date(Date.now() - 2 * HOUR))).toBe('2h ago')
		expect(getRelativeTime(new Date(Date.now() - 3 * DAY))).toBe('3d ago')
	})
})
