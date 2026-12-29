import { invariantResponse } from '@epic-web/invariant'
import { goneItemMiddleware } from '#app/components/gone-item.tsx'
import {
	NotInHouseholdBoundary,
	notFoundTitle,
} from '#app/components/not-in-household.tsx'
import {
	type NavBarHandle,
	useNavBarActions,
} from '#app/components/nav-bar.tsx'
import { recipeDetailNav } from '#app/utils/nav-back.ts'
import { Img } from 'openimg/react'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import {
	data,
	Link,
	useFetcher,
	useLocation,
	useNavigate,
	useRouteLoaderData,
	useSearchParams,
	useViewTransitionState,
} from 'react-router'
import { toast } from 'sonner'
import { AddToPlanPicker } from '#app/components/add-to-plan-picker.tsx'
import {
	EnhanceRecipeModal,
	useEnhanceFetcher,
} from '#app/components/enhance-recipe-modal.tsx'
import { ImportedRecipeNotice } from '#app/components/imported-recipe-notice.tsx'
import {
	favoriteFetcherKey,
	RecipeActionBar,
	RecipeNavActions,
	shareRecipePage,
	toTryFetcherKey,
} from '#app/components/recipe-action-bar.tsx'
import { IngredientList } from '#app/components/recipe-ingredient-list.tsx'
import {
	findActiveMealItem,
	findActiveMenuItem,
	findNextUncookedDish,
	type MealDishContext,
	MealDishSwitcher,
	mealSiblingHref,
	type MenuDishContext,
	MenuDishSwitcher,
	useMealItemCooked,
} from '#app/components/meal-dish-switcher.tsx'
import { RecipeIngredientsSheet } from '#app/components/recipe-ingredients-sheet.tsx'
import { RecipeInstructionsList } from '#app/components/recipe-instructions-list.tsx'
import {
	findExistingTimerForCue,
	useRecipeTimersContext,
} from '#app/components/recipe-timer-tray.tsx'
import {
	RecipeFacts,
	RecipeMetadataCard,
	SourceLink,
} from '#app/components/recipe-metadata-card.tsx'
import { RecipeNotes } from '#app/components/recipe-notes.tsx'
import {
	hasConvertibleUnitsOrTemps,
	RecipeIngredientsControls,
} from '#app/components/recipe-scale-control.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { ResponsiveOverlay } from '#app/components/ui/responsive-overlay.tsx'
import { type PlannedMealResult } from '#app/routes/plan/plan-action.server.ts'
import {
	formatShortDay,
	isToday,
	loadedToday,
	MEAL_TYPE_LABELS,
	type MealType,
	parseDate,
	serializeDate,
} from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	isRangeAmount,
	parseAmount,
	scaleAmount,
} from '#app/utils/fractions.ts'
import { emitHouseholdEvent } from '#app/utils/household-events.server.ts'
import { getRequestToday } from '#app/utils/today.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import {
	IMPORTED_FROM,
	SHORTENED_PARTS,
} from '#app/utils/import-recipe-types.ts'
import {
	formatScaleMultiplier,
	ScaleMultiplierSchema,
} from '#app/utils/menu-validation.ts'
import {
	convertToMetric,
	displayMetricAmount,
} from '#app/utils/metric-conversion.ts'
import { getShareImageUrl, IMG_SIZES } from '#app/utils/image-route.ts'
import { cn } from '#app/utils/misc.tsx'
import { getRecipeJsonLd } from '#app/utils/recipe-detail.ts'
import {
	MAX_RECIPE_DESCRIPTION_LENGTH,
	RecipeNotesSchema,
} from '#app/utils/recipe-validation.ts'
import { isNetworkFailure } from '#app/utils/network-failure.ts'
import { haptic } from '#app/utils/shell-bridge.ts'
import { addRecipeLineToShopping } from '#app/utils/shopping-adds.server.ts'
import { ensureShoppingList } from '#app/utils/shopping-list-persistence.server.ts'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { useCookingProgress } from '#app/hooks/use-cooking-progress.ts'
import { getKeepAwakePreference, useWakeLock } from '#app/utils/wake-lock.ts'
import {
	parseUseMetricCookie,
	useMetricCookieName,
	writeUseMetricCookie,
} from '#app/utils/units-cookie.ts'
import { staleWhileRevalidate } from '#app/utils/loader-cache.ts'
import { useStaleRevalidate } from '#app/hooks/use-stale-revalidate.ts'
import { type Route } from './+types/$recipeId.ts'

// Going back to this page once its item is gone opens /recipes instead.
export const clientMiddleware: Route.ClientMiddlewareFunction[] = [
	goneItemMiddleware('/recipes'),
]

export const handle: NavBarHandle = {
	nav: recipeDetailNav,
	navColumn: 'reading',
	navActions: RecipeBarActions,
}

/** Favorite, Save to try and ⋯ in the nav bar on a phone. */
function RecipeBarActions({ data }: { data: unknown }) {
	// The bar draws these only with the loader's data; nothing without it.
	if (!data) return null
	const { recipe } = data as Route.ComponentProps['loaderData']
	return <RecipeNavActions recipe={recipe} />
}

export const meta: Route.MetaFunction = ({ loaderData, matches, error }) => {
	const recipe = loaderData?.recipe
	const title = recipe?.title
		? `${recipe.title} | Quartermaster`
		: (notFoundTitle(error, 'Recipe') ?? 'Recipe | Quartermaster')
	const description =
		recipe?.description || `View recipe for ${recipe?.title ?? 'a dish'}`

	const rootMatch = matches.find((m) => m?.id === 'root')
	const origin = (
		rootMatch?.loaderData as { requestInfo?: { origin?: string } } | undefined
	)?.requestInfo?.origin

	const meta: ReturnType<Route.MetaFunction> = [
		{ title },
		{ name: 'description', content: description },
		{ property: 'og:title', content: title },
		{ property: 'og:description', content: description },
		{ property: 'og:type', content: 'article' },
		{ property: 'og:site_name', content: 'Quartermaster' },
	]

	if (origin && recipe) {
		meta.push({
			property: 'og:url',
			content: `${origin}/recipes/${recipe.id}`,
		})
	}

	if (origin && recipe?.image?.objectKey) {
		const imageUrl = getShareImageUrl(origin, recipe.image.objectKey)
		meta.push(
			{ property: 'og:image', content: imageUrl },
			{ name: 'twitter:card', content: 'summary_large_image' },
			{ name: 'twitter:image', content: imageUrl },
		)
	} else {
		meta.push({ name: 'twitter:card', content: 'summary' })
	}

	meta.push(
		{ name: 'twitter:title', content: title },
		{ name: 'twitter:description', content: description },
	)

	return meta
}

export async function loader({ request, params }: Route.LoaderArgs) {
	const { userId, householdId } = await requireUserWithHousehold(request)
	const { recipeId } = params

	const recipe = await prisma.recipe.findUnique({
		where: { id: recipeId },
		select: {
			id: true,
			title: true,
			description: true,
			activeTime: true,
			totalTime: true,
			yieldAmount: true,
			yieldLabel: true,
			isFavorite: true,
			toTry: true,
			sourceUrl: true,
			rawText: true,
			notes: true,
			householdId: true,
			image: { select: { objectKey: true, altText: true } },
			ingredients: {
				select: {
					id: true,
					name: true,
					amount: true,
					unit: true,
					notes: true,
					isHeading: true,
					linkedRecipeId: true,
					linkedRecipe: { select: { title: true } },
				},
				orderBy: { order: 'asc' },
			},
			instructions: {
				select: {
					id: true,
					content: true,
				},
				orderBy: { order: 'asc' },
			},
		},
	})

	invariantResponse(recipe, 'Recipe not found', { status: 404 })
	invariantResponse(recipe.householdId === householdId, 'Not authorized', {
		status: 403,
	})

	const requestUrl = new URL(request.url)

	// A just-imported Recipe's notice points at an older one with its title.
	const sameTitle = requestUrl.searchParams.has('imported')
		? await prisma.recipe.findFirst({
				where: { householdId, title: recipe.title, id: { not: recipe.id } },
				select: { id: true, title: true },
				orderBy: { createdAt: 'desc' },
			})
		: null

	// When opened from a planned Meal (1+ dishes), load mealContext scoped to
	// this Household so Mark cooked works for single-dish Meals and sibling
	// switching works for multi-dish Meals.
	const mealIdParam = requestUrl.searchParams.get('mealId')
	let mealContext: MealDishContext | null = null
	if (mealIdParam) {
		const meal = await prisma.meal.findFirst({
			where: { id: mealIdParam, mealPlan: { householdId } },
			select: {
				id: true,
				date: true,
				label: true,
				recipeItems: {
					where: { recipeId: { not: null } },
					orderBy: { order: 'asc' },
					select: {
						id: true,
						recipeId: true,
						recipeTitle: true,
						scaleMultiplier: true,
						cooked: true,
					},
				},
			},
		})
		if (
			meal &&
			meal.recipeItems.length >= 1 &&
			meal.recipeItems.some((item) => item.recipeId === recipe.id)
		) {
			mealContext = {
				id: meal.id,
				date: serializeDate(meal.date),
				label: meal.label,
				items: meal.recipeItems.map((item) => ({
					id: item.id,
					recipeId: item.recipeId!,
					recipeTitle: item.recipeTitle,
					scaleMultiplier: item.scaleMultiplier,
					cooked: item.cooked,
				})),
			}
		}
	}

	// When opened from a household Menu, load sibling dishes and dish notes.
	const menuIdParam = requestUrl.searchParams.get('menuId')
	let menuContext: MenuDishContext | null = null
	if (!mealContext && menuIdParam) {
		const menu = await prisma.menu.findFirst({
			where: { id: menuIdParam, householdId },
			select: {
				id: true,
				title: true,
				sections: {
					orderBy: { order: 'asc' },
					select: {
						items: {
							where: { kind: 'recipe', recipeId: { not: null } },
							orderBy: { order: 'asc' },
							select: {
								id: true,
								recipeId: true,
								recipeTitle: true,
								scaleMultiplier: true,
								note: true,
								recipe: { select: { title: true } },
							},
						},
					},
				},
			},
		})
		const items =
			menu?.sections.flatMap((section) =>
				section.items.map((item) => ({
					id: item.id,
					recipeId: item.recipeId!,
					recipeTitle: item.recipe?.title ?? item.recipeTitle ?? 'Recipe',
					scaleMultiplier: item.scaleMultiplier,
					note: item.note,
				})),
			) ?? []
		if (menu && items.some((item) => item.recipeId === recipe.id)) {
			menuContext = {
				id: menu.id,
				title: menu.title,
				items,
			}
		}
	}

	return {
		recipe,
		userId,
		householdId,
		sameTitle,
		mealContext,
		menuContext,
		useMetric: parseUseMetricCookie(request.headers.get('cookie')),
		// Add to Plan's Today chip, the browser's day (see getRequestToday).
		today: getRequestToday(request),
	}
}

/** The import an `?imported=` redirect describes, if this visit has one. */
function importedFromSearch(searchParams: URLSearchParams) {
	const from = IMPORTED_FROM.find(
		(value) => value === searchParams.get('imported'),
	)
	if (!from) return null
	const shortened = (searchParams.get('shortened') ?? '').split(',')
	return {
		from,
		shortened: SHORTENED_PARTS.filter((part) => shortened.includes(part)),
	}
}

export async function action({ request, params }: Route.ActionArgs) {
	const { userId, householdId } = await requireUserWithHousehold(request)
	const { recipeId } = params

	const recipe = await prisma.recipe.findUnique({
		where: { id: recipeId },
		select: {
			id: true,
			title: true,
			householdId: true,
			isFavorite: true,
			toTry: true,
			activeTime: true,
			totalTime: true,
		},
	})

	invariantResponse(recipe, 'Recipe not found', { status: 404 })
	invariantResponse(recipe.householdId === householdId, 'Not authorized', {
		status: 403,
	})

	const formData = await request.formData()
	const intent = formData.get('intent')

	if (intent === 'toggleFavorite') {
		// The tap says which state it wants, so two taps, or two people,
		// can't cancel out. A tab from an older build sends nothing, and then
		// the tap flips it.
		const wanted = formData.get('isFavorite')
		invariantResponse(
			wanted === null || wanted === 'true' || wanted === 'false',
			'isFavorite must be true or false',
			{ status: 400 },
		)
		await prisma.recipe.update({
			where: { id: recipeId },
			data: {
				isFavorite: wanted === null ? !recipe.isFavorite : wanted === 'true',
			},
		})
		return { success: true }
	}

	if (intent === 'toggleToTry') {
		const wanted = formData.get('toTry')
		invariantResponse(
			wanted === null || wanted === 'true' || wanted === 'false',
			'toTry must be true or false',
			{ status: 400 },
		)
		await prisma.recipe.update({
			where: { id: recipeId },
			data: {
				toTry: wanted === null ? !recipe.toTry : wanted === 'true',
			},
		})
		return { success: true }
	}

	if (intent === 'updateNotes') {
		const rawNotes = formData.get('notes')
		const parsed = RecipeNotesSchema.safeParse(
			typeof rawNotes === 'string' ? rawNotes : '',
		)
		if (!parsed.success) {
			return data(
				{
					success: false,
					error: parsed.error.issues[0]?.message ?? 'Notes are too long',
				},
				{ status: 400 },
			)
		}
		const trimmed = (parsed.data ?? '').trim()
		await prisma.recipe.update({
			where: { id: recipeId },
			data: { notes: trimmed || null },
		})
		return { success: true, notes: trimmed || null }
	}

	if (intent === 'applyEnhancement') {
		const updateData: {
			description?: string
			activeTime?: number
			totalTime?: number
		} = {}

		const description = formData.get('enhance_description')
		if (typeof description === 'string') {
			const normalizedDescription = description
				.trim()
				.slice(0, MAX_RECIPE_DESCRIPTION_LENGTH)
			if (normalizedDescription) {
				updateData.description = normalizedDescription
			}
		}
		for (const field of ['activeTime', 'totalTime'] as const) {
			const value = formData.get(`enhance_${field}`)
			const minutes = typeof value === 'string' ? Number(value) : NaN
			if (Number.isSafeInteger(minutes) && minutes > 0) {
				updateData[field] = minutes
			}
		}

		const changesTime =
			updateData.activeTime != null || updateData.totalTime != null
		const resultingActiveTime = updateData.activeTime ?? recipe.activeTime
		const resultingTotalTime = updateData.totalTime ?? recipe.totalTime
		if (
			changesTime &&
			resultingActiveTime != null &&
			resultingTotalTime != null &&
			resultingTotalTime < resultingActiveTime
		) {
			return {
				success: false,
				error:
					'Total time can’t be shorter than active time. Untick one of them.',
			}
		}
		await prisma.recipe.update({
			where: { id: recipeId },
			data: updateData,
		})

		return { success: true }
	}

	if (intent === 'add-single-to-shopping-list') {
		const ingredientId = formData.get('ingredientId')
		invariantResponse(
			typeof ingredientId === 'string',
			'Ingredient ID is required',
		)
		const safeRatio = parseServingRatio(formData)
		const useMetric = formData.get('useMetric') === '1'

		const ingredient = await prisma.ingredient.findFirst({
			where: { id: ingredientId, recipeId },
			select: { name: true, amount: true, unit: true },
		})
		// Removed by another member while this page was open. Thrown, the 404
		// would replace the Recipe that is still here with the not-found page.
		if (!ingredient) {
			return data(
				{
					success: false,
					error: 'That ingredient isn’t in this Recipe any more.',
				},
				{ status: 404 },
			)
		}

		const amount = ingredient.amount
			? scaleAmount(ingredient.amount, safeRatio, ingredient.unit)
			: null
		const shoppingItem = toShoppingItem(
			ingredient.name,
			amount,
			ingredient.unit,
			useMetric,
		)

		const ensuredShoppingList = await ensureShoppingList(prisma, {
			userId,
			householdId,
		})
		const { isNew, promoted } = await addRecipeLineToShopping(prisma, {
			listId: ensuredShoppingList.id,
			item: shoppingItem,
		})

		if (isNew || promoted) {
			void emitHouseholdEvent({
				originClientId: formData.get('originClientId'),
				type: 'shopping_list_item_added',
				payload: { name: ingredient.name, source: 'recipe' },
				userId,
				householdId,
			})
		}

		return {
			success: true,
			addedSingle: ingredientId,
			wasNew: isNew,
			wasPromoted: promoted,
		}
	}

	return { success: false }
}

function parseServingRatio(formData: FormData): number {
	const raw = parseFloat(String(formData.get('servingRatio') ?? '1'))
	return isNaN(raw) || raw <= 0 ? 1 : raw
}

function toShoppingItem(
	name: string,
	quantity: string | null,
	unit: string | null,
	useMetric: boolean,
): { name: string; quantity: string | null; unit: string | null } {
	// A range has no single value to convert; it stays as written.
	if (!useMetric || !quantity || !unit || isRangeAmount(quantity)) {
		return { name, quantity, unit }
	}
	const parsed = parseAmount(quantity)
	if (parsed === null) return { name, quantity, unit }

	const metric = convertToMetric(parsed, unit, name)
	if (!metric) return { name, quantity, unit }

	const display = displayMetricAmount(metric)
	return { name, quantity: display.quantity, unit: display.unit }
}

// Shows the last data for this URL at once on a navigation and revalidates
// behind it; see loader-cache.ts.
export async function clientLoader(args: Route.ClientLoaderArgs) {
	return staleWhileRevalidate(args)
}
clientLoader.hydrate = false as const

// Keeps an inline note edit on the page with a clear message when offline.
export async function clientAction({
	request,
	serverAction,
}: Route.ClientActionArgs) {
	const intent = (await request.clone().formData()).get('intent')
	try {
		return await serverAction()
	} catch (error) {
		if (error instanceof Response || intent !== 'updateNotes') throw error
		const offline = isNetworkFailure(error)
		return {
			success: false,
			offline,
			error: offline
				? 'You’re offline, so your note wasn’t saved. Your text is still here.'
				: 'Couldn’t save your note. Try again.',
		}
	}
}

export default function RecipeDetail({ loaderData }: Route.ComponentProps) {
	useStaleRevalidate(loaderData)
	const { recipe } = loaderData
	// The image moves from its Recipes card while the page slides in or out.
	const imageTransitionsFromList = useViewTransitionState('/recipes')
	const rootData = useRouteLoaderData('root') as
		{ requestInfo?: { origin?: string } } | undefined
	const origin = rootData?.requestInfo?.origin
	const recipeJsonLd = getRecipeJsonLd(recipe, origin)
	const [searchParams, setSearchParams] = useSearchParams()
	// The notice an import's redirect asks for, read once. The address drops
	// it straight away, so a reload, Back, or the iOS app reopening this page
	// never shows it, or its Undo, again.
	const [imported, setImported] = useState(() => {
		const found = importedFromSearch(searchParams)
		return (
			found && {
				...found,
				usedAi: searchParams.get('ai') === '1' || found.from === 'images',
				recipeId: recipe.id,
				sameTitle: loaderData.sameTitle,
			}
		)
	})
	// Its "Open it" link shows another Recipe in this same component.
	if (imported && imported.recipeId !== recipe.id) setImported(null)
	// A clean non-AI import just opens the Recipe. The notice (with Edit and
	// Undo) shows when AI read the Recipe, or when there is something to look
	// at: a part it could not find or had to shorten, or an older Recipe with
	// the same title.
	const missingIngredients = !recipe.ingredients.some(
		(ingredient) => !ingredient.isHeading,
	)
	const missingInstructions = recipe.instructions.length === 0
	const importNeedsLook = Boolean(
		imported &&
		(imported.usedAi ||
			missingIngredients ||
			missingInstructions ||
			imported.shortened.length > 0 ||
			imported.sameTitle),
	)
	// The notice plays the saved haptic itself; a clean import plays it here.
	const cleanImportId = imported && !importNeedsLook ? imported.recipeId : null
	useEffect(() => {
		if (cleanImportId) haptic('success')
	}, [cleanImportId])
	const location = useLocation()
	useEffect(() => {
		if (
			!searchParams.has('imported') &&
			!searchParams.has('shortened') &&
			!searchParams.has('ai')
		)
			return
		setSearchParams(
			(prev) => {
				prev.delete('imported')
				prev.delete('shortened')
				prev.delete('ai')
				return prev
			},
			// Keep the Recipe's OPEN_DETAIL marker, so going back still slides.
			{ replace: true, preventScrollReset: true, state: location.state },
		)
	}, [searchParams, setSearchParams, location.state])
	const {
		checkedIngredients,
		checkedSteps,
		toggleIngredient,
		toggleStep,
		reset,
	} = useCookingProgress({
		userId: loaderData.userId,
		householdId: loaderData.householdId,
		recipeId: recipe.id,
		ingredients: recipe.ingredients,
		instructions: recipe.instructions,
	})
	const recipeTimers = useRecipeTimersContext()
	const enhanceFetcher = useEnhanceFetcher(recipe.id)
	const activeMealItem = loaderData.mealContext
		? findActiveMealItem(
				loaderData.mealContext,
				recipe.id,
				searchParams.get('mealItemId'),
			)
		: null
	const activeMenuItem =
		!activeMealItem && loaderData.menuContext
			? findActiveMenuItem(
					loaderData.menuContext,
					recipe.id,
					searchParams.get('menuItemId'),
				)
			: null
	const isCookingFromPlan = Boolean(activeMealItem)
	const showMealDishSwitcher = Boolean(
		loaderData.mealContext && loaderData.mealContext.items.length >= 2,
	)
	const showMenuDishSwitcher = Boolean(
		!loaderData.mealContext &&
		loaderData.menuContext &&
		loaderData.menuContext.items.length >= 2,
	)
	const showDishSwitcher = showMealDishSwitcher || showMenuDishSwitcher
	const nextUncookedDish =
		loaderData.mealContext && activeMealItem
			? findNextUncookedDish(loaderData.mealContext, activeMealItem.id)
			: null
	const mealCooked = useMealItemCooked(activeMealItem, {
		onMarkedCooked: reset,
	})
	const canConvertMetric = hasConvertibleUnitsOrTemps(recipe)
	// The nav bar's buttons send through the page, so an error answers here,
	// and they go when the page does (an error after load).
	useNavBarActions(RecipeBarActions)
	const favoriteFetcher = useFetcher({ key: favoriteFetcherKey(recipe.id) })
	const toTryFetcher = useFetcher({ key: toTryFetcherKey(recipe.id) })
	// Reset cooking checks shows in the bar's ⋯ while there are some. A layout
	// effect, so it is there in the frame the first check is.
	const hasCookingChecks = checkedIngredients.size + checkedSteps.size > 0
	const [showEnhanceModal, setShowEnhanceModal] = useState(false)
	const allEnhanceFieldsExist =
		Boolean(recipe.description?.trim()) &&
		recipe.activeTime != null &&
		recipe.totalTime != null
	useEffect(() => {
		setShowEnhanceModal(false)
	}, [recipe.id])
	const hasMealItem = Boolean(activeMealItem)
	const latest = useRef({
		recipe,
		reset,
		favoriteFetcher,
		toTryFetcher,
		enhanceFetcher,
		openPlanPicker,
	})
	useLayoutEffect(() => {
		latest.current = {
			recipe,
			reset,
			favoriteFetcher,
			toTryFetcher,
			enhanceFetcher,
			openPlanPicker,
		}
	})
	useLayoutEffect(() => {
		shareRecipePage(recipe.id, {
			toggleFavorite: (favorite) =>
				void latest.current.favoriteFetcher.submit(
					{ intent: 'toggleFavorite', isFavorite: String(favorite) },
					{ method: 'POST', action: `/recipes/${recipe.id}` },
				),
			toggleToTry: (toTry) =>
				void latest.current.toTryFetcher.submit(
					{ intent: 'toggleToTry', toTry: String(toTry) },
					{ method: 'POST', action: `/recipes/${recipe.id}` },
				),
			enhance: () => {
				const current = latest.current.recipe
				if (
					current.description?.trim() &&
					current.activeTime != null &&
					current.totalTime != null
				) {
					setShowEnhanceModal(true)
					return
				}
				void latest.current.enhanceFetcher.submit(
					{ recipeId: recipe.id },
					{ method: 'POST', action: '/resources/enhance-recipe' },
				)
			},
			reset: hasCookingChecks ? () => latest.current.reset() : undefined,
			openPlanPicker: hasMealItem
				? () => latest.current.openPlanPicker()
				: undefined,
		})
		return () => shareRecipePage(recipe.id, null)
	}, [recipe.id, hasCookingChecks, hasMealItem])
	const [ingredientsExpanded, setIngredientsExpanded] = useState(true)
	const [useMetric, setUseMetric] = useState(loaderData.useMetric)
	useEffect(() => {
		// One-time migration for browsers that only had the old localStorage key
		// and no SSR cookie yet.
		const hasCookie = document.cookie
			.split(';')
			.some((part) => part.trim().startsWith(`${useMetricCookieName}=`))
		if (!hasCookie) {
			try {
				const legacy = localStorage.getItem('qm-use-metric')
				if (legacy === 'true') {
					writeUseMetricCookie(true)
					setUseMetric(true)
					localStorage.removeItem('qm-use-metric')
				}
			} catch {
				// Storage may be unavailable or blocked; keep SSR cookie default.
			}
		}
	}, [])

	// Keep the screen awake while the recipe is open. People cook with wet
	// hands, so don't make the cook unlock the phone mid-step.
	// (Effect-gated so SSR and the keep-awake preference are respected.)
	const [keepAwake, setKeepAwake] = useState(false)
	useEffect(() => {
		setKeepAwake(getKeepAwakePreference())
	}, [])
	useWakeLock(keepAwake)

	const navigate = useNavigate()
	const [planPickerOpen, setPlanPickerOpen] = useState(false)
	const planFetcher = useFetcher<{
		status: 'success' | 'error'
		meal?: PlannedMealResult
	}>({ key: 'add-to-plan' })
	const submittedPlanRef = useRef<{ date: string; label: MealType | null }>({
		date: '',
		label: null,
	})
	const today = loadedToday(loaderData.today)
	// Until a day is picked, Add to Plan follows today, which can move on
	// when cached data from yesterday revalidates.
	const [pickedPlanDate, setPlanDate] = useState<string | null>(null)
	const planDate = pickedPlanDate ?? today
	const [planMealType, setPlanMealType] = useState<MealType | null>('dinner')
	const [planError, setPlanError] = useState<string | null>(null)

	const allStepsChecked =
		recipe.instructions.length > 0 &&
		recipe.instructions.every((i) => checkedSteps.has(i.id))

	// Mid-cook ingredient glances: show the floating Ingredients action only
	// after the heading has passed above the viewport, under the pinned header
	// (the nav bar is its last row where it shows). Read on each scrolled
	// frame rather than from an IntersectionObserver, which reports only a
	// crossing: a jump from below the heading to the top of the page, or a
	// sub-Recipe link that keeps this page and opens another Recipe at its
	// top, takes the heading from one side of the screen to the other without
	// crossing it, and the button stayed over the top of the page. A reading
	// belongs to its Recipe, so one from the Recipe before never shows.
	const ingredientsHeaderRef = useRef<HTMLDivElement>(null)
	const [ingredientsPassedFor, setIngredientsPassedFor] = useState<{
		recipeId: string
		passed: boolean
	} | null>(null)
	const ingredientsPassed =
		ingredientsPassedFor?.recipeId === recipe.id && ingredientsPassedFor.passed
	useEffect(() => {
		const el = ingredientsHeaderRef.current
		if (!el) return
		const recipeId = recipe.id
		let frame = 0
		const read = () => {
			frame = 0
			const barBottom =
				document.querySelector('[data-site-header]')?.getBoundingClientRect()
					.bottom ?? 0
			const passed = el.getBoundingClientRect().bottom < Math.max(0, barBottom)
			setIngredientsPassedFor((prev) =>
				prev?.recipeId === recipeId && prev.passed === passed
					? prev
					: { recipeId, passed },
			)
		}
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(read)
		}
		read()
		window.addEventListener('scroll', schedule, { passive: true })
		window.addEventListener('resize', schedule)
		return () => {
			cancelAnimationFrame(frame)
			window.removeEventListener('scroll', schedule)
			window.removeEventListener('resize', schedule)
		}
	}, [recipe.id])
	const nonHeadingIngredients = recipe.ingredients.filter((i) => !i.isHeading)
	const checkedIngredientCount = nonHeadingIngredients.filter((i) =>
		checkedIngredients.has(i.id),
	).length

	const scaleParam = ScaleMultiplierSchema.safeParse(searchParams.get('scale'))
	const ratio = scaleParam.success ? scaleParam.data : 1

	// Open enhance modal or show error when enhance fetch completes
	useFetcherSettled(enhanceFetcher, (data) => {
		if (!data) return
		if (data.suggestions) {
			setShowEnhanceModal(true)
		} else if (data.error) {
			toast.error(data.error)
		}
	})

	// Close plan picker on success
	useFetcherSettled(planFetcher, (data) => {
		if (data?.status === 'success') {
			setPlanPickerOpen(false)
			const { date, label } = submittedPlanRef.current
			const d = parseDate(date)
			const dayLabel = isToday(d, today) ? 'Today' : formatShortDay(d)
			const where = label ? `${dayLabel} ${MEAL_TYPE_LABELS[label]}` : dayLabel
			const meal = data.meal
			if (meal && !meal.created) {
				// The Meal that already holds this Recipe keeps its own multiplier,
				// so name it, and point at the Meal to change it there.
				toast.info('Already planned', {
					description: `${where} · ${formatScaleMultiplier(meal.scaleMultiplier)}×`,
					duration: 8000,
					action: { label: 'View', onClick: () => navigate(meal.href) },
				})
			} else {
				toast.success(`Added to ${where}`)
			}
		} else if (data?.status === 'error') {
			toast.error(`Could not add ${recipe.title} to Plan`)
		}
	})

	function handleAddToPlanSubmit() {
		if (planFetcher.state !== 'idle') return
		const parsedDate = parseDate(planDate)
		if (
			!/^\d{4}-\d{2}-\d{2}$/.test(planDate) ||
			Number.isNaN(parsedDate.getTime()) ||
			serializeDate(parsedDate) !== planDate
		) {
			setPlanError('Pick a valid date')
			return
		}
		setPlanError(null)
		submittedPlanRef.current = { date: planDate, label: planMealType }
		const formData = new FormData()
		formData.set('intent', 'addMeal')
		formData.set('date', planDate)
		if (planMealType) formData.set('label', planMealType)
		formData.set('recipeId', recipe.id)
		// The target/multiplier control is only a view of the stored multiplier
		// that Menu, Meal and Shopping use.
		if (ratio !== 1) {
			formData.set('multiplier', formatScaleMultiplier(ratio))
		}
		void planFetcher.submit(formData, {
			method: 'POST',
			action: '/plan',
		})
	}

	function openPlanPicker() {
		// Each opening starts on today, so a day picked before midnight can't
		// send yesterday.
		setPlanDate(null)
		setPlanError(null)
		setPlanPickerOpen(true)
	}

	function updateScaleMultiplier(scaleMultiplier: number) {
		setSearchParams(
			(prev) => {
				prev.delete('servings')
				if (scaleMultiplier === 1) {
					prev.delete('scale')
				} else {
					prev.set('scale', formatScaleMultiplier(scaleMultiplier))
				}
				return prev
			},
			// Keep the Recipe's OPEN_DETAIL marker, so going back still slides,
			// and the place in the Recipe the scale was changed from.
			{ replace: true, state: location.state, preventScrollReset: true },
		)
	}

	function toggleMetric() {
		setUseMetric((prev) => {
			const next = !prev
			writeUseMetricCookie(next)
			try {
				localStorage.removeItem('qm-use-metric')
			} catch {
				// Ignore storage failures.
			}
			return next
		})
	}

	const renderPlanPicker = (inSheet: boolean) => (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				handleAddToPlanSubmit()
			}}
		>
			<AddToPlanPicker
				today={today}
				date={planDate}
				onDateChange={(nextDate) => {
					setPlanDate(nextDate)
					if (planError) setPlanError(null)
				}}
				label={planMealType}
				onLabelChange={setPlanMealType}
				errors={planError ? [planError] : []}
				submitting={planFetcher.state !== 'idle'}
				inSheet={inSheet}
			/>
		</form>
	)
	return (
		<>
			<script
				type="application/ld+json"
				dangerouslySetInnerHTML={{
					__html: JSON.stringify(recipeJsonLd).replace(/</g, '\\u003c'),
				}}
			/>

			{/* Full width on a screen: the Recipes layout is a flex column, where
			    a short Recipe's auto margins would shrink it to its content and
			    leave the photo and Add to Plan short of the edges. */}
			<div className="container-content phone:w-full wide:w-full pt-4 pb-[calc(var(--bottom-nav-total)+5.25rem)] md:pt-6 md:pb-20 lg:pb-6 print:pt-0 print:pb-0">
				{importNeedsLook && imported ? (
					<ImportedRecipeNotice
						recipeId={recipe.id}
						from={imported.from}
						usedAi={imported.usedAi}
						sourceUrl={recipe.sourceUrl}
						shortened={imported.shortened}
						missingIngredients={missingIngredients}
						missingInstructions={missingInstructions}
						sameTitle={imported.sameTitle}
						onDismiss={() => setImported(null)}
					/>
				) : null}
				{showMealDishSwitcher && loaderData.mealContext ? (
					<MealDishSwitcher
						mealContext={loaderData.mealContext}
						activeRecipeId={recipe.id}
					/>
				) : showMenuDishSwitcher && loaderData.menuContext ? (
					<MenuDishSwitcher
						menuContext={loaderData.menuContext}
						activeRecipeId={recipe.id}
					/>
				) : null}
				{activeMenuItem?.note ? (
					<p
						data-testid="menu-dish-note"
						className={cn(
							'text-muted-foreground text-label leading-relaxed whitespace-pre-wrap',
							showDishSwitcher ? 'mt-3' : 'mb-3',
						)}
					>
						{activeMenuItem.note}
					</p>
				) : null}
				{/* On a wider screen the title, description, facts and actions
				    make one column beside the photo, which is cut to their
				    height, never under 200px or taller than it is wide. When
				    cooking from Plan on a phone, keep the photo as a crisp 64px
				    thumbnail beside the title so Ingredient #1 lands above the fold. */}
				<div
					data-recipe-header=""
					className={cn(
						'wide:grid wide:grid-rows-[auto_auto_auto_auto_1fr] wide:items-start wide:gap-x-8',
						recipe.image
							? 'wide:grid-cols-[minmax(0,1fr)_40%] wide:lg:grid-cols-[minmax(0,1fr)_360px]'
							: 'wide:grid-cols-[minmax(0,1fr)]',
						isCookingFromPlan && showDishSwitcher && 'phone:mt-3',
					)}
				>
					<div
						className={cn(
							'wide:contents flex md:flex-row md:items-start md:gap-8',
							isCookingFromPlan && recipe.image
								? 'phone:flex-row phone:items-center phone:gap-3 flex-col'
								: 'flex-col',
						)}
					>
						<div className="wide:contents min-w-0 flex-1">
							<h1
								className={cn(
									'wide:col-start-1 wide:row-start-1 font-serif tracking-[-0.02em]',
									isCookingFromPlan && recipe.image
										? 'phone:text-edit-title phone:leading-(--text-edit-title--line-height) text-recipe-title leading-(--text-recipe-title--line-height)'
										: 'text-recipe-title leading-(--text-recipe-title--line-height)',
								)}
							>
								{recipe.title}
							</h1>
							{/* The facts in print. A screen shows them under the
							    description, each a label over its value. */}
							<RecipeMetadataCard
								activeTime={recipe.activeTime}
								totalTime={recipe.totalTime}
								yieldAmount={recipe.yieldAmount}
								yieldLabel={recipe.yieldLabel}
								sourceUrl={recipe.sourceUrl}
								showYield={false}
								className="phone:hidden wide:hidden"
							/>
						</div>

						{recipe.image && (
							<div
								className={cn(
									'wide:relative wide:order-none wide:col-start-2 wide:row-span-5 wide:row-start-1 wide:m-0 wide:min-h-50 wide:self-stretch wide:@container shrink-0 print:hidden',
									isCookingFromPlan
										? 'phone:order-none phone:mx-0 phone:my-0 phone:size-16 phone:overflow-hidden phone:rounded-md order-first -mx-4 mb-5 sm:-mx-8'
										: cn(
												'phone:mb-5 order-first -mx-4 mb-5 sm:-mx-8',
												!showDishSwitcher && '-mt-4',
											),
								)}
							>
								<Img
									src={`/resources/images?objectKey=${encodeURIComponent(recipe.image.objectKey)}`}
									alt={recipe.image.altText ?? recipe.title}
									data-recipe-image-transition={
										imageTransitionsFromList ? '' : undefined
									}
									className={cn(
										'wide:border-border wide:absolute wide:inset-x-0 wide:top-0 wide:h-full wide:max-h-[100cqw] wide:aspect-auto wide:rounded-md wide:border object-cover',
										isCookingFromPlan
											? 'phone:aspect-square phone:size-16 phone:rounded-md aspect-[16/10] w-full'
											: 'phone:aspect-auto phone:h-61 aspect-[16/10] w-full',
									)}
									{...IMG_SIZES.hero}
								/>
							</div>
						)}
					</div>
					{!isCookingFromPlan && recipe.description && (
						<p className="text-muted-foreground phone:mt-2 wide:col-start-1 wide:row-start-2 wide:mt-3 mt-5 text-base leading-relaxed text-pretty">
							{recipe.description}
						</p>
					)}
					<RecipeFacts
						activeTime={recipe.activeTime}
						totalTime={recipe.totalTime}
						yieldAmount={recipe.yieldAmount}
						yieldLabel={recipe.yieldLabel}
						scaleMultiplier={ratio}
						sourceUrl={recipe.sourceUrl}
						compact={isCookingFromPlan}
						className={cn(
							'phone:flex wide:flex wide:col-start-1 wide:row-start-3 hidden',
							isCookingFromPlan ? 'mt-2' : 'mt-4',
						)}
					/>

					<ResponsiveOverlay
						open={planPickerOpen}
						onOpenChange={setPlanPickerOpen}
						/* Around whichever row shows, so the popover (640 to 767px)
						   opens under the phone's Add to Plan too. */
						anchorClassName="wide:col-start-1 wide:row-start-4"
						anchor={
							<>
								{/* A phone's Edit is in the nav bar's ⋯. When cooking from
								    Plan, Mark cooked lives calmly in the Finish bar below
								    Instructions so Ingredient #1 lands above the fold. */}
								{!isCookingFromPlan ? (
									<div className="phone:flex mt-5 hidden">
										<Button
											onClick={openPlanPicker}
											className="h-12 min-w-0 flex-1 font-semibold"
										>
											<Icon name="calendar" size="md" />
											Add to Plan
										</Button>
									</div>
								) : null}
								<RecipeActionBar
									recipe={recipe}
									onAddToPlan={openPlanPicker}
									onResetCookingChecks={hasCookingChecks ? reset : undefined}
									cooked={activeMealItem ? mealCooked.cooked : undefined}
									onToggleCooked={
										activeMealItem ? mealCooked.toggleCooked : undefined
									}
								/>
							</>
						}
						labelledBy="recipe-plan-picker-title"
						title="Add to Plan"
						align="start"
						collisionPadding={16}
						popoverClassName="max-h-(--radix-popover-content-available-height) w-96 overflow-y-auto p-4"
					>
						{({ inSheet }) => (
							<>
								{!inSheet ? (
									<p className="mb-3 text-sm font-medium">Add to Plan</p>
								) : null}
								{renderPlanPicker(inSheet)}
							</>
						)}
					</ResponsiveOverlay>
				</div>

				{/* Populated personal notes stay above Ingredients, collapsed; an
				    empty Add note trigger sits quietly below Instructions. */}
				{recipe.notes ? (
					<RecipeNotes
						key={`notes:${recipe.id}`}
						notes={recipe.notes}
						action={`/recipes/${recipe.id}`}
						className="mt-4"
					/>
				) : null}

				<div
					className={cn(
						'phone:gap-4 grid gap-5 md:mt-8 lg:grid-cols-[6fr_7fr] lg:gap-6 print:grid-cols-1 print:gap-4',
						isCookingFromPlan ? 'phone:mt-3 mt-4' : 'phone:mt-6.5 mt-4',
					)}
				>
					<div
						className={cn(
							'min-w-0 lg:sticky lg:self-start print:static',
							showDishSwitcher
								? 'lg:top-[calc(var(--nav-bar-bottom,4rem)+4.25rem)]'
								: 'lg:top-[calc(var(--nav-bar-bottom,4rem)+1rem)]',
						)}
					>
						<div className="print:p-2">
							<div ref={ingredientsHeaderRef}>
								<RecipeIngredientsControls
									scaleMultiplier={ratio}
									yieldAmount={recipe.yieldAmount}
									yieldLabel={recipe.yieldLabel}
									yieldInPhoneFacts
									yieldInWideFacts
									onScaleMultiplierChange={updateScaleMultiplier}
									ingredientsExpanded={ingredientsExpanded}
									onToggleIngredients={() =>
										setIngredientsExpanded((value) => !value)
									}
									useMetric={useMetric}
									onToggleMetric={canConvertMetric ? toggleMetric : undefined}
								/>
							</div>
							<div
								id="ingredients-list"
								className={cn(!ingredientsExpanded && 'hidden lg:block')}
							>
								<IngredientList
									ingredients={recipe.ingredients}
									checkedIngredients={checkedIngredients}
									onToggle={toggleIngredient}
									ratio={ratio}
									recipeId={recipe.id}
									useMetric={useMetric}
								/>
							</div>
						</div>
					</div>

					<div className="min-w-0">
						<RecipeInstructionsList
							instructions={recipe.instructions}
							checkedSteps={checkedSteps}
							onToggleStep={toggleStep}
							useMetric={useMetric}
							getTimerForCue={(match, stepIndex) =>
								findExistingTimerForCue(recipeTimers.timers, {
									recipeId: recipe.id,
									stepNumber: stepIndex + 1,
									durationLabel: match.label,
									durationSeconds: match.durationSeconds,
								})
							}
							timerNow={recipeTimers.now}
							onFocusTimer={recipeTimers.focusTimer}
							isTimerActive={(match, stepIndex) =>
								Boolean(
									findExistingTimerForCue(recipeTimers.timers, {
										recipeId: recipe.id,
										stepNumber: stepIndex + 1,
										durationLabel: match.label,
										durationSeconds: match.durationSeconds,
									}),
								)
							}
							onStartTimer={(match, stepIndex) => {
								const existing = findExistingTimerForCue(recipeTimers.timers, {
									recipeId: recipe.id,
									stepNumber: stepIndex + 1,
									durationLabel: match.label,
									durationSeconds: match.durationSeconds,
								})
								if (existing) {
									recipeTimers.focusTimer(existing.id)
									return
								}
								if (
									recipeTimers.hasPendingCue({
										recipeId: recipe.id,
										stepNumber: stepIndex + 1,
										durationLabel: match.label,
									})
								) {
									return
								}
								recipeTimers.start({
									recipeId: recipe.id,
									recipeTitle: recipe.title,
									label: `Step ${stepIndex + 1} · ${match.label}`,
									durationLabel: match.label,
									durationSeconds: match.durationSeconds,
									...(activeMealItem && loaderData.mealContext
										? {
												mealId: loaderData.mealContext.id,
												mealItemId: activeMealItem.id,
											}
										: {}),
								})
							}}
						/>

						{activeMealItem || hasCookingChecks ? (
							<div
								data-testid="cooking-finish-actions"
								className={cn(
									'border-border/40 mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-4 print:hidden',
									activeMealItem &&
										!nextUncookedDish &&
										!hasCookingChecks &&
										'md:hidden',
								)}
							>
								{activeMealItem ? (
									<>
										<Button
											type="button"
											variant={mealCooked.cooked ? 'outline' : 'default'}
											aria-pressed={mealCooked.cooked}
											aria-label={
												mealCooked.cooked
													? `Mark ${activeMealItem.recipeTitle} not cooked`
													: `Mark ${activeMealItem.recipeTitle} cooked`
											}
											onClick={mealCooked.toggleCooked}
											className={cn(
												'h-11 min-w-0 font-semibold md:hidden',
												mealCooked.cooked &&
													'border-primary/30 bg-primary-tint text-primary hover:bg-primary-tint/80 hover:text-primary',
											)}
										>
											{mealCooked.cooked ? (
												<Icon name="check" size="sm" />
											) : null}
											{mealCooked.cooked ? 'Cooked' : 'Mark cooked'}
										</Button>
										{nextUncookedDish && loaderData.mealContext ? (
											<Link
												to={mealSiblingHref(
													loaderData.mealContext.id,
													nextUncookedDish,
												)}
												replace
												state={location.state}
												className="text-primary hover:bg-primary-tint/60 focus-visible:ring-ring inline-flex min-h-11 items-center gap-1 rounded-full px-3.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
											>
												<span className="max-w-[14rem] truncate">
													Next: {nextUncookedDish.recipeTitle}
												</span>
												<Icon name="chevron-right" size="xs" />
											</Link>
										) : null}
										{hasCookingChecks ? (
											<button
												type="button"
												onClick={reset}
												className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
											>
												<Icon name="reset" size="sm" />
												Clear checks
											</button>
										) : null}
									</>
								) : (
									<button
										type="button"
										onClick={reset}
										className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
									>
										<Icon name="reset" size="sm" />
										Done — clear checks
									</button>
								)}
							</div>
						) : null}

						{!recipe.notes ? (
							<RecipeNotes
								key={`empty-notes:${recipe.id}`}
								notes={recipe.notes}
								action={`/recipes/${recipe.id}`}
								className={activeMealItem || hasCookingChecks ? 'mt-2' : 'mt-4'}
							/>
						) : null}

						{isCookingFromPlan && (recipe.description || recipe.sourceUrl) ? (
							<div
								data-testid="recipe-plan-about"
								className="border-border/40 text-muted-foreground mt-4 space-y-2 border-t pt-4"
							>
								{recipe.description ? (
									<p className="text-sm leading-relaxed text-pretty">
										{recipe.description}
									</p>
								) : null}
								{recipe.sourceUrl ? (
									<SourceLink url={recipe.sourceUrl} className="text-label" />
								) : null}
							</div>
						) : null}
					</div>
				</div>

				{/* Ingredients at hand while deep in the steps (mobile only).
				    Hidden once every step is checked, since the cook is done. */}
				<RecipeIngredientsSheet
					key={`ingredients-sheet:${recipe.id}`}
					visible={ingredientsPassed && !allStepsChecked}
					checkedCount={checkedIngredientCount}
					totalCount={nonHeadingIngredients.length}
					ingredients={recipe.ingredients}
					checkedIngredients={checkedIngredients}
					onToggle={toggleIngredient}
					ratio={ratio}
					recipeId={recipe.id}
					useMetric={useMetric}
					onToggleMetric={canConvertMetric ? toggleMetric : undefined}
				/>

				{recipe.sourceUrl && (
					<p className="mt-8 hidden text-xs text-gray-500 print:block">
						Source: {recipe.sourceUrl}
					</p>
				)}
			</div>

			<EnhanceRecipeModal
				open={showEnhanceModal}
				recipe={recipe}
				suggestions={
					allEnhanceFieldsExist ? null : enhanceFetcher.data?.suggestions
				}
				onClose={() => setShowEnhanceModal(false)}
			/>
		</>
	)
}

export function ErrorBoundary() {
	return <NotInHouseholdBoundary kind="Recipe" />
}
