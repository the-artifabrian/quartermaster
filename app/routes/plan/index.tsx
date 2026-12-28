import {
	Fragment,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
} from 'react'
import {
	isRouteErrorResponse,
	Link,
	type ShouldRevalidateFunctionArgs,
	useFetcher,
	useNavigate,
} from 'react-router'
import { toast } from 'sonner'
import { MealPlanCalendar } from '#app/components/meal-plan-calendar.tsx'
import { type PlanMeal } from '#app/components/meal-card.tsx'
import { showUndoToast } from '#app/components/undo-delete.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import {
	buildMealMoveFields,
	formatMoveToastMessage,
	isMealMoveNoOp,
} from '#app/utils/meal-move.ts'
import { isNetworkFailure } from '#app/utils/network-failure.ts'
import { TabTitle } from '#app/components/ui/title-add-button.tsx'
import { OfflineErrorBoundary } from '#app/components/offline-error-boundary.tsx'
import {
	DemoPlanNudge,
	OnboardingNudge,
} from '#app/components/onboarding-nudge.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import {
	getWeekDays,
	getWeekStart,
	loadedToday,
	formatWeekRange,
	getNextWeek,
	getPreviousWeek,
	parseDate,
	serializeDate,
} from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { ensureMealPlan } from '#app/utils/meal-plan.server.ts'
import {
	loadMealShoppingDemand,
	type MealShoppingDemand,
} from '#app/utils/meal-shopping.server.ts'
import { shouldRefreshContribution } from '#app/utils/shopping-contribution.server.ts'
import {
	getRequestToday,
	getRequestWeekStart,
} from '#app/utils/today.server.ts'
import { staleWhileRevalidate } from '#app/utils/loader-cache.ts'
import {
	PLAN_VIEW_ONLY_PARAMS,
	planShouldRevalidate,
} from '#app/utils/plan-day-param.ts'
import { useStaleRevalidate } from '#app/hooks/use-stale-revalidate.ts'
import { type Route } from './+types/index.ts'
import { createPlanAction } from './plan-action.server.ts'

export const meta: Route.MetaFunction = () => {
	return [{ title: 'Plan | Quartermaster' }]
}

export async function loader({ request }: Route.LoaderArgs) {
	const { householdId } = await requireUserWithHousehold(request)
	// Plan uses the browser's day to pick the week and mark Today.
	const today = getRequestToday(request)
	const weekStart = getRequestWeekStart(request, today)

	// Read back by the ensured plan's id. A raw householdId/weekStart lookup
	// can't see plans whose weekStart is stored as INTEGER milliseconds.
	const ensuredPlan = await ensureMealPlan(prisma, { householdId, weekStart })
	const mealPlan = await prisma.mealPlan.findUniqueOrThrow({
		where: { id: ensuredPlan.id },
		include: {
			// The planner reads Meal parents and ordered items. Within a day the
			// order the user set decides; createdAt/id only break ties from
			// concurrent adds.
			meals: {
				orderBy: [
					{ date: 'asc' },
					{ order: 'asc' },
					{ createdAt: 'asc' },
					{ id: 'asc' },
				],
				include: {
					// The live reference only names where the snapshot came from. All
					// displayed structure below is the Meal's own frozen copy.
					sourceMenu: { select: { id: true, title: true } },
					sections: {
						orderBy: { order: 'asc' },
						select: { id: true, name: true },
					},
					noteItems: {
						orderBy: { order: 'asc' },
						select: {
							id: true,
							text: true,
							order: true,
							sectionId: true,
							shoppingLines: {
								orderBy: { order: 'asc' },
								select: { id: true, name: true, quantity: true, unit: true },
							},
						},
					},
					recipeItems: {
						orderBy: { order: 'asc' },
						include: {
							recipe: {
								select: {
									id: true,
									title: true,
									yieldAmount: true,
									yieldLabel: true,
									totalTime: true,
									image: { select: { objectKey: true } },
								},
							},
						},
					},
					shoppingContributions: {
						select: {
							id: true,
							canonicalName: true,
							name: true,
							quantity: true,
							unit: true,
						},
					},
				},
			},
		},
	})

	const mealsWithContributions = mealPlan.meals.filter(
		(meal) => meal.genericText == null && meal.shoppingContributions.length > 0,
	)
	const demandByMeal =
		mealsWithContributions.length > 0
			? await loadMealShoppingDemand(prisma, {
					mealIds: mealsWithContributions.map((meal) => meal.id),
				})
			: new Map<string, MealShoppingDemand>()

	const weekDays = getWeekDays(weekStart)
	const meals = mealPlan.meals.map((meal) => {
		const addedToShopping = meal.shoppingContributions.length > 0
		let shoppingNeedsUpdate = false
		if (addedToShopping && meal.genericText == null) {
			const demand = demandByMeal.get(meal.id)
			if (demand) {
				const demandByCanonical = new Map(
					demand.lines.map((line) => [line.canonicalName, line]),
				)
				shoppingNeedsUpdate = meal.shoppingContributions.some((c) => {
					if (demand.cookedIdentities.has(c.canonicalName)) return false
					const line = demandByCanonical.get(c.canonicalName)
					return shouldRefreshContribution(c, line, {
						neverLower: demand.cookedRecipeGone,
					})
				})
			}
		}
		return {
			id: meal.id,
			dateStr: serializeDate(meal.date),
			label: meal.label,
			servingAt: meal.servingAt?.toISOString() ?? null,
			servingTimeZone: meal.servingTimeZone,
			genericText: meal.genericText,
			completed: meal.completed,
			guestCount: meal.guestCount,
			sourceMenu: meal.sourceMenu,
			sections: meal.sections,
			noteItems: meal.noteItems,
			addedToShopping,
			shoppingNeedsUpdate,
			items: meal.recipeItems.map((item) => ({
				id: item.id,
				recipeTitle: item.recipeTitle,
				scaleMultiplier: item.scaleMultiplier,
				cooked: item.cooked,
				note: item.note,
				order: item.order,
				sectionId: item.sectionId,
				recipe: item.recipe
					? {
							id: item.recipe.id,
							title: item.recipe.title,
							yieldAmount: item.recipe.yieldAmount,
							yieldLabel: item.recipe.yieldLabel,
							totalTime: item.recipe.totalTime,
							image: item.recipe.image,
						}
					: null,
			})),
		}
	})

	const [shoppingListItemCount, toTryQuickPicks] = await Promise.all([
		prisma.shoppingListItem.count({
			where: { list: { householdId } },
		}),
		prisma.recipe.findMany({
			where: { householdId, toTry: true },
			orderBy: [{ title: 'asc' }, { id: 'asc' }],
			take: 3,
			select: { id: true, title: true, totalTime: true, toTry: true },
		}),
	])
	const quickPickRecipes =
		toTryQuickPicks.length < 3
			? [
					...toTryQuickPicks,
					...(await prisma.recipe.findMany({
						where: {
							householdId,
							id: { notIn: toTryQuickPicks.map((r) => r.id) },
							totalTime: { lte: 30 },
						},
						orderBy: [{ totalTime: 'asc' }, { title: 'asc' }, { id: 'asc' }],
						take: 3 - toTryQuickPicks.length,
						select: { id: true, title: true, totalTime: true, toTry: true },
					})),
				]
			: toTryQuickPicks

	return {
		meals,
		quickPickRecipes,
		weekDays,
		weekStart: serializeDate(weekStart),
		today,
		planScope: `${householdId}:${serializeDate(weekStart)}`,
		shoppingListItemCount,
	}
}

export const action = createPlanAction(prisma)

/**
 * Adding a Recipe closes the picker before the server answers, so a failed add
 * comes back as an error result its caller can report. Any other failure still
 * goes to the error boundary.
 */
export async function clientAction({
	request,
	serverAction,
}: Route.ClientActionArgs) {
	const intent = (await request.clone().formData()).get('intent')
	try {
		return await serverAction()
	} catch (error) {
		const status =
			isRouteErrorResponse(error) || error instanceof Response
				? error.status
				: null
		if (
			intent === 'setItemCooked' ||
			intent === 'setMealCooked' ||
			intent === 'addRecipeToMeal'
		) {
			if (status === 404 && intent !== 'setItemCooked') {
				return { status: 'gone' as const }
			}
			// Let redirects and auth/permission responses propagate.
			if (status !== null && status < 500 && status !== 404) {
				throw error
			}
			return { status: 'error' as const, offline: isNetworkFailure(error) }
		}
		if (
			(intent === 'updateMealDetails' ||
				intent === 'refreshMealShopping' ||
				intent === 'addMealToShopping') &&
			status === 404
		) {
			return { status: 'gone' as const }
		}
		if (intent === 'refreshMealShopping' || intent === 'addMealToShopping') {
			if (status !== null && status < 500) {
				throw error
			}
			return {
				status: 'error' as const,
				offline: isNetworkFailure(error),
			}
		}
		if (error instanceof Response) {
			// A redirect, such as to log in after the session expired, still goes.
			throw error
		}
		if (intent === 'updateMealDetails') {
			return {
				status: 'error' as const,
				offline: isNetworkFailure(error),
			}
		}
		if (
			(intent === 'addMenu' || intent === 'addTextMeal') &&
			isNetworkFailure(error)
		) {
			return {
				status: 'error' as const,
				offline: true,
			}
		}
		if (intent !== 'addMeal') throw error
		return { status: 'error' as const, offline: isNetworkFailure(error) }
	}
}

export const ErrorBoundary = OfflineErrorBoundary

// Shows the last data for this URL at once on a navigation and revalidates
// behind it; see loader-cache.ts.
export async function clientLoader(args: Route.ClientLoaderArgs) {
	return staleWhileRevalidate(args, { viewOnlyParams: PLAN_VIEW_ONLY_PARAMS })
}
clientLoader.hydrate = false as const

// Picking a day only sets the URL's `day` and drops a Meal link's `mealId`;
// the loaded week stays.
export function shouldRevalidate(args: ShouldRevalidateFunctionArgs) {
	return planShouldRevalidate(args)
}

export default function PlanIndex({ loaderData }: Route.ComponentProps) {
	useStaleRevalidate(loaderData, { viewOnlyParams: PLAN_VIEW_ONLY_PARAMS })
	const {
		meals,
		quickPickRecipes,
		weekDays,
		weekStart,
		planScope,
		shoppingListItemCount,
	} = loaderData
	const today = loadedToday(loaderData.today)

	const prevWeek = serializeDate(getPreviousWeek(parseDate(weekStart)))
	const nextWeek = serializeDate(getNextWeek(parseDate(weekStart)))
	const currentWeek = serializeDate(getWeekStart(parseDate(today)))
	const navigate = useNavigate()
	// Lives on the route (above MealPlanCalendar's week key) so an Undo toast
	// still has a mounted fetcher after moving a Meal to another week.
	const moveMealFetcher = useFetcher<{
		status: 'success' | 'gone' | 'error'
		moved?: boolean
		sameWeek?: boolean
		targetDate?: string
		targetWeekStart?: string
		mealHref?: string
		offline?: boolean
	}>()
	const moveToastCount = useRef(0)
	const dismissMoveUndoRef = useRef<(() => void) | null>(null)
	const pendingMoveRef = useRef<{
		kind: 'move' | 'undo'
		mealId: string
		mealName: string
		targetDateStr: string
		undoFields: Record<string, string>
	} | null>(null)

	// Dismiss any active Move Undo toast when leaving /plan so it never
	// lingers with a dead fetcher callback.
	useEffect(
		() => () => {
			dismissMoveUndoRef.current?.()
			dismissMoveUndoRef.current = null
		},
		[],
	)

	const showMoveUndoToast = useCallback(
		({
			mealId,
			mealName,
			targetDateStr,
			undoFields,
			mealHref,
			sameWeek,
		}: {
			mealId: string
			mealName: string
			targetDateStr: string
			undoFields: Record<string, string>
			mealHref?: string
			sameWeek: boolean
		}) => {
			dismissMoveUndoRef.current?.()
			moveToastCount.current += 1
			const key = `meal-move:${mealId}:${moveToastCount.current}`
			const message = formatMoveToastMessage({
				mealName,
				targetDateStr,
				today,
			})
			dismissMoveUndoRef.current = showUndoToast({
				key,
				message,
				onUndo: () => {
					dismissMoveUndoRef.current = null
					if (typeof navigator !== 'undefined' && navigator.onLine === false) {
						toast.error(`You’re offline, so ${mealName} couldn’t move back.`)
						return
					}
					if (moveMealFetcher.state !== 'idle') return
					pendingMoveRef.current = {
						kind: 'undo',
						mealId,
						mealName,
						targetDateStr,
						undoFields,
					}
					void moveMealFetcher.submit(
						{ ...undoFields, noRedirect: 'true' },
						{
							method: 'POST',
							action: '/plan',
						},
					)
				},
				...(sameWeek && mealHref
					? {
							secondaryAction: {
								label: 'View',
								onClick: () => {
									dismissMoveUndoRef.current = null
									void navigate(mealHref)
								},
							},
						}
					: {}),
			})
		},
		[moveMealFetcher, navigate, today],
	)

	useFetcherSettled(moveMealFetcher, (data) => {
		const pending = pendingMoveRef.current
		pendingMoveRef.current = null
		if (!pending) return

		if (data?.status === 'success') {
			const sameWeek =
				data.sameWeek ??
				(data.targetWeekStart
					? data.targetWeekStart === weekStart
					: serializeDate(getWeekStart(parseDate(pending.targetDateStr))) ===
						weekStart)
			if (pending.kind === 'move') {
				showMoveUndoToast({
					mealId: pending.mealId,
					mealName: pending.mealName,
					targetDateStr: pending.targetDateStr,
					undoFields: pending.undoFields,
					mealHref: data.mealHref,
					sameWeek,
				})
			}
			// Stay on the current day for same-week moves (user can tap View on
			// the toast). Jump only when moving out of the viewed week.
			if (data.mealHref && !sameWeek) {
				void navigate(data.mealHref, { replace: true })
			}
			return
		}

		if (data?.status === 'gone') {
			toast.info('That Meal was just deleted.')
			return
		}

		if (data?.status === 'error') {
			if (pending.kind === 'undo') {
				toast.error(
					data.offline
						? `You’re offline, so ${pending.mealName} couldn’t move back.`
						: `Couldn’t move ${pending.mealName} back. Try again.`,
				)
			} else {
				toast.error(
					data.offline
						? `You’re offline, so ${pending.mealName} wasn’t moved.`
						: `Couldn’t move ${pending.mealName}. Try again.`,
				)
			}
		}
	})

	const moveMealToDate = useCallback(
		(meal: PlanMeal, mealName: string, targetDateStr: string) => {
			if (isMealMoveNoOp(meal.dateStr, targetDateStr)) return
			if (moveMealFetcher.state !== 'idle') {
				toast.info('Wait for the current move to finish.')
				return
			}
			if (typeof navigator !== 'undefined' && navigator.onLine === false) {
				toast.error(`You’re offline, so ${mealName} wasn’t moved.`)
				return
			}
			const moveFields = buildMealMoveFields(meal, targetDateStr)
			const undoFields = buildMealMoveFields(meal, meal.dateStr)
			pendingMoveRef.current = {
				kind: 'move',
				mealId: meal.id,
				mealName,
				targetDateStr,
				undoFields,
			}
			void moveMealFetcher.submit(
				{ ...moveFields, noRedirect: 'true' },
				{
					method: 'POST',
					action: '/plan',
				},
			)
		},
		[moveMealFetcher],
	)

	const submitMealDetailsMove = useCallback(
		(meal: PlanMeal, mealName: string, formData: FormData): boolean => {
			const targetDateStr = String(formData.get('date') ?? '')
			if (isMealMoveNoOp(meal.dateStr, targetDateStr)) return false
			if (moveMealFetcher.state !== 'idle') {
				toast.info('Wait for the current move to finish.')
				return false
			}
			if (typeof navigator !== 'undefined' && navigator.onLine === false) {
				toast.error(`You’re offline, so ${mealName} wasn’t moved.`)
				return false
			}
			const undoFields: Record<string, string> = {
				intent: 'updateMealDetails',
				mealId: meal.id,
				date: meal.dateStr,
			}
			for (const field of [
				'label',
				'time',
				'timeZone',
				'guestCount',
				'text',
			] as const) {
				const val = formData.get(field)
				if (typeof val === 'string' && val) undoFields[field] = val
			}
			formData.set('noRedirect', 'true')
			pendingMoveRef.current = {
				kind: 'move',
				mealId: meal.id,
				mealName,
				targetDateStr,
				undoFields,
			}
			void moveMealFetcher.submit(formData, {
				method: 'POST',
				action: '/plan',
			})
			return true
		},
		[moveMealFetcher],
	)
	// The week links render in the calendar's header, which is keyed by its
	// week, so turning the week remounts them. The link that had focus gets
	// it back, so the keyboard and VoiceOver keep their place.
	const weekLinkFocus = useRef<string | null>(null)
	useLayoutEffect(() => {
		const label = weekLinkFocus.current
		weekLinkFocus.current = null
		if (!label) return
		if (document.activeElement && document.activeElement !== document.body)
			return
		document
			.querySelector<HTMLElement>(`a[aria-label="${label}"]`)
			?.focus({ preventScroll: true })
	}, [weekStart])
	const keepWeekLinkFocus = (event: React.MouseEvent<HTMLAnchorElement>) => {
		if (event.currentTarget === document.activeElement) {
			weekLinkFocus.current = event.currentTarget.getAttribute('aria-label')
		}
	}

	const thisWeek =
		weekStart !== currentWeek ? (
			<Button asChild variant="link" size="sm">
				<Link to="/plan">This week</Link>
			</Button>
		) : null

	const weekRangeContent = formatWeekRange(parseDate(weekStart), today)
		.split(' – ')
		.map((part, index, parts) =>
			index < parts.length - 1 ? (
				<Fragment key={index}>
					<span className="whitespace-nowrap">{part} –</span>{' '}
				</Fragment>
			) : (
				<span key={index} className="whitespace-nowrap">
					{part}
				</span>
			),
		)

	return (
		<div className="pb-[calc(var(--bottom-nav-h)+1rem+var(--bottom-nav-inset))] max-md:flex max-md:flex-1 max-md:flex-col md:pb-6">
			<div className="container-content max-md:flex max-md:w-full max-md:flex-1 max-md:flex-col">
				<MealPlanCalendar
					key={planScope}
					weekDays={weekDays}
					meals={meals}
					quickPickRecipes={quickPickRecipes}
					today={today}
					onMoveMeal={moveMealToDate}
					onSubmitMealDetailsMove={submitMealDetailsMove}
					onSwipeWeek={(direction) =>
						void navigate(
							`/plan?weekStart=${direction === 'previous' ? prevWeek : nextWeek}`,
						)
					}
					renderScrollHeader={(titleAction) => (
						// Mobile scrolling header: Plan tab title + optional "This week"
						// + round + and compact week range scroll away so only the
						// compact strip stays pinned.
						<div className="pt-4 pb-1">
							<div className="flex items-center gap-2">
								<TabTitle className="shrink-0">Plan</TabTitle>
								{thisWeek ? (
									<div className="print:hidden">{thisWeek}</div>
								) : null}
								<div className="ml-auto">{titleAction}</div>
							</div>
							<p className="text-muted-foreground mt-1 text-[14px] leading-tight font-medium tabular-nums">
								{weekRangeContent}
							</p>
						</div>
					)}
					mobileStripLeading={
						<Button
							asChild
							variant="ghost"
							size="icon"
							className="text-muted-foreground size-11 shrink-0 rounded-full"
						>
							<Link
								to={`/plan?weekStart=${prevWeek}`}
								aria-label="Previous week"
								onClick={keepWeekLinkFocus}
							>
								<Icon name="chevron-left" size="md" />
							</Link>
						</Button>
					}
					mobileStripTrailing={
						<Button
							asChild
							variant="ghost"
							size="icon"
							className="text-muted-foreground size-11 shrink-0 rounded-full"
						>
							<Link
								to={`/plan?weekStart=${nextWeek}`}
								aria-label="Next week"
								onClick={keepWeekLinkFocus}
							>
								<Icon name="chevron-right" size="md" />
							</Link>
						</Button>
					}
					renderHeader={() => (
						// Desktop: one row with Plan on the left, optional "This week"
						// and < range > on the right.
						<div className="hidden items-center py-4 md:flex">
							<div className="mr-auto flex items-center gap-2">
								<TabTitle className="shrink-0">Plan</TabTitle>
							</div>

							{thisWeek ? (
								<div className="mr-1 print:hidden">{thisWeek}</div>
							) : null}

							<div className="flex min-w-0 items-center justify-start gap-1">
								<Button
									asChild
									variant="ghost"
									size="icon"
									className="shrink-0 rounded-full print:md:hidden"
								>
									<Link
										to={`/plan?weekStart=${prevWeek}`}
										aria-label="Previous week"
										onClick={keepWeekLinkFocus}
									>
										<Icon name="chevron-left" size="md" />
									</Link>
								</Button>

								<div className="min-w-0 text-center">
									<p className="font-serif text-xl font-medium">
										{weekRangeContent}
									</p>
								</div>

								<Button
									asChild
									variant="ghost"
									size="icon"
									className="-mr-3 shrink-0 rounded-full print:md:hidden"
								>
									<Link
										to={`/plan?weekStart=${nextWeek}`}
										aria-label="Next week"
										onClick={keepWeekLinkFocus}
									>
										<Icon name="chevron-right" size="md" />
									</Link>
								</Button>
							</div>
						</div>
					)}
				/>

				<DemoPlanNudge className="mt-4" />

				{meals.length > 0 && shoppingListItemCount === 0 && (
					<OnboardingNudge
						nudgeId="generate-shopping-list"
						icon="cart"
						title="Shop for these Meals"
						description="On Shopping, open From Plan and pick the Meals you're shopping for."
						ctaText="Go to Shopping"
						ctaHref="/shopping"
						className="mt-4"
					/>
				)}
			</div>
		</div>
	)
}
