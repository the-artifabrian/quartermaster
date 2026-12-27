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
import { type MealDetailsMovedInfo } from '#app/components/meal-details-form.tsx'
import { type PlanMeal } from '#app/components/meal-card.tsx'
import { UNDO_MS, UNDO_TOASTER_ID } from '#app/components/undo-delete.tsx'
import { haptic } from '#app/utils/shell-bridge.ts'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import {
	buildMealMoveFields,
	formatMoveToastMessage,
	isMealMoveNoOp,
} from '#app/utils/meal-move.ts'
import { isNetworkFailure } from '#app/utils/network-failure.ts'
import { TabTitle } from '#app/components/ui/title-add-button.tsx'
import { OfflineErrorBoundary } from '#app/components/offline-error-boundary.tsx'
import { OnboardingNudge } from '#app/components/onboarding-nudge.tsx'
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
					// One row is enough to know the Meal is on Shopping.
					shoppingContributions: { select: { id: true }, take: 1 },
				},
			},
		},
	})

	const weekDays = getWeekDays(weekStart)
	const meals = mealPlan.meals.map((meal) => ({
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
		addedToShopping: meal.shoppingContributions.length > 0,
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
	}))

	const shoppingListItemCount = await prisma.shoppingListItem.count({
		where: { list: { householdId } },
	})

	return {
		meals,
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
		if (intent === 'setItemCooked') {
			const status =
				isRouteErrorResponse(error) || error instanceof Response
					? error.status
					: null
			// Let redirects and auth/permission responses propagate.
			if (status !== null && status < 500 && status !== 404) {
				throw error
			}
			return { status: 'error' as const, offline: isNetworkFailure(error) }
		}
		if (
			intent === 'updateMealDetails' &&
			((isRouteErrorResponse(error) && error.status === 404) ||
				(error instanceof Response && error.status === 404))
		) {
			return { status: 'gone' as const }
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
		if (intent !== 'addMeal') throw error
		return { status: 'error' as const }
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
	const { meals, weekDays, weekStart, planScope, shoppingListItemCount } =
		loaderData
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
			const toastId = `meal-move:${mealId}:${moveToastCount.current}`
			const message = formatMoveToastMessage({
				mealName,
				targetDateStr,
				today,
			})
			toast(message, {
				id: toastId,
				toasterId: UNDO_TOASTER_ID,
				duration: UNDO_MS,
				classNames: {
					actionButton:
						'!bg-transparent !text-primary !-my-2 !-mr-2 !h-11 !px-3 !text-sm !font-semibold',
					cancelButton:
						'!bg-transparent !text-muted-foreground hover:!text-foreground !-my-2 !h-11 !px-3 !text-sm !font-semibold',
				},
				action: {
					label: 'Undo',
					onClick: () => {
						haptic('selection')
						dismissMoveUndoRef.current = null
						if (
							typeof navigator !== 'undefined' &&
							navigator.onLine === false
						) {
							toast.error(`You’re offline, so ${mealName} couldn’t move back.`)
							return
						}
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
				},
				...(sameWeek && mealHref
					? {
							cancel: {
								label: 'View',
								onClick: () => {
									dismissMoveUndoRef.current = null
									void navigate(mealHref)
								},
							},
						}
					: {}),
			})
			dismissMoveUndoRef.current = () => {
				toast.dismiss(toastId)
			}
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

	const handleMealDetailsMoved = useCallback(
		(meal: PlanMeal, mealName: string, info: MealDetailsMovedInfo) => {
			showMoveUndoToast({
				mealId: meal.id,
				mealName,
				targetDateStr: info.targetDateStr,
				undoFields: info.undoFields,
				mealHref: info.mealHref,
				sameWeek: info.sameWeek,
			})
			if (!info.sameWeek) {
				void navigate(info.mealHref, { replace: true })
			}
		},
		[navigate, showMoveUndoToast],
	)

	const submitMealDetailsMove = useCallback(
		(meal: PlanMeal, mealName: string, formData: FormData): boolean => {
			const targetDateStr = String(formData.get('date') ?? '')
			if (isMealMoveNoOp(meal.dateStr, targetDateStr)) return false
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

	return (
		<div className="pb-[calc(var(--bottom-nav-h)+1rem+var(--bottom-nav-inset))] max-md:flex max-md:flex-1 max-md:flex-col md:pb-6">
			<div className="container-content max-md:flex max-md:w-full max-md:flex-1 max-md:flex-col">
				<MealPlanCalendar
					key={planScope}
					weekDays={weekDays}
					meals={meals}
					today={today}
					onMoveMeal={moveMealToDate}
					onMealDetailsMoved={handleMealDetailsMoved}
					onSubmitMealDetailsMove={submitMealDetailsMove}
					onSwipeWeek={(direction) =>
						void navigate(
							`/plan?weekStart=${direction === 'previous' ? prevWeek : nextWeek}`,
						)
					}
					renderHeader={(titleAction) => (
						// Desktop: one row with Plan on the left, optional "This week"
						// and < range > on the right.
						// Mobile: clean two-row pinned header — Plan (+ optional
						// "This week") with the round + on row 1, and spacious
						// < range > with no overlapping negative margins on row 2.
						<div className="pt-4 md:flex md:items-center md:py-4">
							<div className="flex items-center gap-2 md:mr-auto">
								<TabTitle className="shrink-0">Plan</TabTitle>
								{thisWeek ? (
									<div className="md:hidden print:hidden">{thisWeek}</div>
								) : null}
								<div className="ml-auto md:hidden">{titleAction}</div>
							</div>

							{thisWeek ? (
								<div className="max-md:hidden md:mr-1 print:hidden">
									{thisWeek}
								</div>
							) : null}

							<div className="mt-1 flex min-w-0 items-center justify-between gap-2 md:mt-0 md:justify-start md:gap-1">
								<Button
									asChild
									variant="ghost"
									size="icon"
									className="max-md:text-muted-foreground shrink-0 rounded-full print:md:hidden"
								>
									<Link
										to={`/plan?weekStart=${prevWeek}`}
										aria-label="Previous week"
										onClick={keepWeekLinkFocus}
									>
										<Icon name="chevron-left" size="md" />
									</Link>
								</Button>

								<div className="min-w-0 flex-1 text-center md:flex-initial">
									<p className="text-[15px] font-semibold max-md:leading-tight max-md:text-balance max-md:tabular-nums md:font-serif md:text-xl md:font-medium">
										{/* A range too long for a narrow phone breaks after its
										    dash, never inside a date. */}
										{formatWeekRange(parseDate(weekStart), today)
											.split(' – ')
											.map((part, index, parts) =>
												index < parts.length - 1 ? (
													<Fragment key={index}>
														<span className="whitespace-nowrap">
															{part} –
														</span>{' '}
													</Fragment>
												) : (
													<span key={index} className="whitespace-nowrap">
														{part}
													</span>
												),
											)}
									</p>
								</div>

								<Button
									asChild
									variant="ghost"
									size="icon"
									className="max-md:text-muted-foreground shrink-0 rounded-full md:-mr-3 print:md:hidden"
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
