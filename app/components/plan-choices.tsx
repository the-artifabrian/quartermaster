import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { type PlanDiscoveryMetadataOption } from '#app/utils/plan-discovery.ts'
import {
	type PlanSelectorMenu,
	type RecipeSelectorRecipe,
} from './recipe-selector.tsx'

export type PlanMetadataOptions = {
	course: PlanDiscoveryMetadataOption[]
	season: PlanDiscoveryMetadataOption[]
}

export type PlanChoiceData = {
	recipes: RecipeSelectorRecipe[]
	menus: PlanSelectorMenu[]
	metadataOptions?: PlanMetadataOptions
	weekStart?: string
}

export type PlanChoiceState =
	| { status: 'idle' | 'loading' }
	| ({ status: 'success' } & PlanChoiceData)
	| { status: 'error' }

export type PlanChoices = {
	state: PlanChoiceState
	load: () => void
}

export function PlanChoiceRequestState({
	state,
	onRetry,
	onCancel,
	subject,
}: {
	state: 'idle' | 'loading' | 'error'
	onRetry: () => void
	/** Without it there is no Close: a sheet has its own. */
	onCancel?: () => void
	subject: string
}) {
	return (
		<div className="space-y-3">
			<div className="flex items-start justify-between gap-3">
				{state === 'error' ? (
					<div role="alert">
						<p className="text-sm">Couldn&rsquo;t load {subject}.</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="mt-3"
							onClick={onRetry}
						>
							Try again
						</Button>
					</div>
				) : (
					<p
						role="status"
						aria-live="polite"
						className="text-muted-foreground text-sm"
					>
						Loading {subject}…
					</p>
				)}
				{onCancel && (
					<Button
						type="button"
						variant="ghost"
						size="icon"
						onClick={onCancel}
						aria-label="Close picker"
					>
						<Icon name="cross-1" size="sm" />
					</Button>
				)}
			</div>
		</div>
	)
}

function isNullableNumber(value: unknown): value is number | null {
	return value === null || typeof value === 'number'
}

function isNullableString(value: unknown): value is string | null {
	return value === null || typeof value === 'string'
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isMetadataOptionList(
	value: unknown,
): value is PlanDiscoveryMetadataOption[] {
	return (
		Array.isArray(value) &&
		value.every(
			(item) =>
				item != null &&
				typeof item === 'object' &&
				'name' in item &&
				typeof item.name === 'string' &&
				'nameKey' in item &&
				typeof item.nameKey === 'string',
		)
	)
}

function isPlanChoiceData(value: unknown): value is PlanChoiceData {
	if (!value || typeof value !== 'object') return false
	if (!('recipes' in value) || !Array.isArray(value.recipes)) return false
	if (!('menus' in value) || !Array.isArray(value.menus)) return false
	if ('weekStart' in value && value.weekStart !== undefined) {
		if (typeof value.weekStart !== 'string') return false
	}
	if ('metadataOptions' in value && value.metadataOptions !== undefined) {
		const opts = value.metadataOptions
		if (!opts || typeof opts !== 'object') return false
		if (!('course' in opts) || !isMetadataOptionList(opts.course)) return false
		if (!('season' in opts) || !isMetadataOptionList(opts.season)) return false
	}

	return (
		value.recipes.every(
			(recipe) =>
				recipe != null &&
				typeof recipe === 'object' &&
				'id' in recipe &&
				typeof recipe.id === 'string' &&
				'title' in recipe &&
				typeof recipe.title === 'string' &&
				'totalTime' in recipe &&
				isNullableNumber(recipe.totalTime) &&
				'yieldAmount' in recipe &&
				isNullableNumber(recipe.yieldAmount) &&
				'yieldLabel' in recipe &&
				isNullableString(recipe.yieldLabel) &&
				'isFavorite' in recipe &&
				typeof recipe.isFavorite === 'boolean' &&
				(!('toTry' in recipe) ||
					recipe.toTry === undefined ||
					typeof recipe.toTry === 'boolean') &&
				(!('courses' in recipe) ||
					recipe.courses === undefined ||
					isStringArray(recipe.courses)) &&
				(!('seasons' in recipe) ||
					recipe.seasons === undefined ||
					isStringArray(recipe.seasons)) &&
				(!('ingredientNames' in recipe) ||
					recipe.ingredientNames === undefined ||
					isStringArray(recipe.ingredientNames)) &&
				(!('onThisWeekPlan' in recipe) ||
					recipe.onThisWeekPlan === undefined ||
					typeof recipe.onThisWeekPlan === 'boolean') &&
				(!('lastPlannedDate' in recipe) ||
					recipe.lastPlannedDate === undefined ||
					isNullableString(recipe.lastPlannedDate)) &&
				(!('sharedIngredients' in recipe) ||
					recipe.sharedIngredients === undefined ||
					isStringArray(recipe.sharedIngredients)) &&
				'image' in recipe &&
				(recipe.image === null ||
					(typeof recipe.image === 'object' &&
						'objectKey' in recipe.image &&
						typeof recipe.image.objectKey === 'string')),
		) &&
		value.menus.every(
			(menu) =>
				menu != null &&
				typeof menu === 'object' &&
				'id' in menu &&
				typeof menu.id === 'string' &&
				'title' in menu &&
				typeof menu.title === 'string' &&
				'recipeCount' in menu &&
				typeof menu.recipeCount === 'number' &&
				'noteCount' in menu &&
				typeof menu.noteCount === 'number' &&
				'recipeTitles' in menu &&
				Array.isArray(menu.recipeTitles) &&
				menu.recipeTitles.every((title) => typeof title === 'string'),
		)
	)
}

/**
 * Cached choices stay instant when reopening within this window on an
 * unchanged week; after it, reopening silently revalidates in the background.
 */
const STALE_AFTER_MS = 30_000

/**
 * Owns the one in-flight request and successful cache for a rendered Plan.
 * Cache is keyed on `weekStart` and `weekSignature` (including cooked state)
 * so adding/removing Meals or marking one cooked refreshes cues on the next
 * picker open while keeping previously loaded rows visible during refresh.
 */
export function usePlanChoices(options?: {
	weekStart?: string
	weekSignature?: string
}): PlanChoices {
	const weekStart = options?.weekStart
	const weekSignature = options?.weekSignature
	const requestKey = `${weekStart ?? ''}|${weekSignature ?? ''}`
	const [state, setState] = useState<PlanChoiceState>({ status: 'idle' })
	const successfulResult = useRef<PlanChoiceData>(null)
	const loadedKey = useRef<string | null>(null)
	const loadedAt = useRef<number>(0)
	const inFlight = useRef<Promise<void>>(null)
	const inFlightKey = useRef<string | null>(null)
	const requestController = useRef<AbortController>(null)

	const load = useCallback(() => {
		const isFresh =
			successfulResult.current !== null &&
			loadedKey.current === requestKey &&
			Date.now() - loadedAt.current < STALE_AFTER_MS
		if (isFresh) return
		if (inFlight.current && inFlightKey.current === requestKey) return

		requestController.current?.abort()
		const controller = new AbortController()
		requestController.current = controller
		inFlightKey.current = requestKey
		// Only show the loading state when there are no cached rows to display;
		// refreshes for a changed week or stale cache run silently in the background.
		if (!successfulResult.current) {
			setState({ status: 'loading' })
		}

		const request = (async () => {
			try {
				const url = new URL('/resources/plan-choices', window.location.origin)
				if (weekStart) url.searchParams.set('weekStart', weekStart)
				const response = await fetch(url, {
					signal: controller.signal,
					headers: { Accept: 'application/json' },
					credentials: 'same-origin',
				})
				if (!response.ok) throw new Error(`Request failed: ${response.status}`)
				const result: unknown = await response.json()
				if (!isPlanChoiceData(result)) {
					throw new Error('Invalid Plan choice response')
				}
				if (controller.signal.aborted) return
				successfulResult.current = result
				loadedKey.current = requestKey
				loadedAt.current = Date.now()
				setState({ status: 'success', ...result })
			} catch {
				// Keep cached rows visible if a background revalidation fails.
				if (!controller.signal.aborted && !successfulResult.current) {
					setState({ status: 'error' })
				}
			} finally {
				if (requestController.current === controller) {
					requestController.current = null
					inFlight.current = null
					inFlightKey.current = null
				}
			}
		})()
		inFlight.current = request
	}, [requestKey, weekStart])

	useEffect(
		() => () => {
			requestController.current?.abort()
		},
		[],
	)

	return { state, load }
}
