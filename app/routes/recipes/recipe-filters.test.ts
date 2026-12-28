import { describe, expect, test } from 'vitest'
import {
	countActiveRecipeFilters,
	countSecondaryRecipeFilters,
	shouldOpenRecipeFiltersOnLoad,
	shouldOpenSecondaryRecipeFiltersOnLoad,
} from './index.tsx'

const emptyMetadata = {
	cuisine: [],
	season: [],
	course: [],
}

describe('countActiveRecipeFilters', () => {
	test('default state counts 0', () => {
		expect(
			countActiveRecipeFilters({
				favoritesOnly: false,
				toTryOnly: false,
				maxTime: null,
				quality: '',
				metadataFilters: emptyMetadata,
			}),
		).toBe(0)
	})

	test('counts favorites, toTry, maxTime, flagged quality, and all metadata dimensions', () => {
		expect(
			countActiveRecipeFilters({
				favoritesOnly: true,
				toTryOnly: true,
				maxTime: 30,
				quality: 'flagged',
				metadataFilters: {
					cuisine: ['italian', 'roman'],
					season: ['summer'],
					course: ['main'],
				},
			}),
		).toBe(8)
	})

	test('ignores non-flagged quality values', () => {
		expect(
			countActiveRecipeFilters({
				favoritesOnly: false,
				toTryOnly: false,
				maxTime: null,
				quality: 'unknown',
				metadataFilters: emptyMetadata,
			}),
		).toBe(0)
	})
})

describe('shouldOpenRecipeFiltersOnLoad', () => {
	test('returns false when no non-search filters are active', () => {
		expect(
			shouldOpenRecipeFiltersOnLoad({
				favoritesOnly: false,
				toTryOnly: false,
				maxTime: null,
				quality: '',
				metadataFilters: emptyMetadata,
			}),
		).toBe(false)
	})

	test.each([
		['favoritesOnly', { favoritesOnly: true }],
		['toTryOnly', { toTryOnly: true }],
		['maxTime', { maxTime: 60 }],
		['quality', { quality: 'flagged' }],
		[
			'metadataFilters',
			{
				metadataFilters: {
					cuisine: ['japanese'],
					season: [],
					course: [],
				},
			},
		],
	])('returns true when %s is active on load', (_name, overrides) => {
		expect(
			shouldOpenRecipeFiltersOnLoad({
				favoritesOnly: false,
				toTryOnly: false,
				maxTime: null,
				quality: '',
				metadataFilters: emptyMetadata,
				...overrides,
			}),
		).toBe(true)
	})
})

describe('secondary mobile recipe filters', () => {
	test('excludes always-visible favorites and toTry from drawer count and auto-open', () => {
		expect(
			countSecondaryRecipeFilters({
				maxTime: null,
				quality: '',
				metadataFilters: emptyMetadata,
			}),
		).toBe(0)
		expect(
			shouldOpenSecondaryRecipeFiltersOnLoad({
				maxTime: null,
				quality: '',
				metadataFilters: emptyMetadata,
			}),
		).toBe(false)
		expect(
			countSecondaryRecipeFilters({
				maxTime: 30,
				quality: 'flagged',
				metadataFilters: {
					cuisine: ['italian'],
					season: ['winter'],
					course: [],
				},
			}),
		).toBe(4)
		expect(
			shouldOpenSecondaryRecipeFiltersOnLoad({
				maxTime: 30,
				quality: '',
				metadataFilters: emptyMetadata,
			}),
		).toBe(true)
	})
})
