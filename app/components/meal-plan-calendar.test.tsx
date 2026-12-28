/**
 * @vitest-environment jsdom
 */
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { useEffect, useState } from 'react'
import { createRoutesStub, Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { expect, test, vi } from 'vitest'
import { getWeekDays, parseDate } from '#app/utils/date.ts'
import { server } from '#tests/setup/mocks-setup.ts'
import { type PlanMeal } from './meal-card.tsx'
import { MealPlanCalendar } from './meal-plan-calendar.tsx'

const recipes = [
	{
		id: 'recipe-1',
		title: 'Banana Bread',
		totalTime: 60,
		yieldAmount: 1,
		yieldLabel: 'loaf',
		isFavorite: false,
		image: null,
	},
	{
		id: 'recipe-2',
		title: 'Herb Salad',
		totalTime: 15,
		yieldAmount: 4,
		yieldLabel: 'servings',
		isFavorite: false,
		image: null,
	},
	{
		id: 'recipe-3',
		title: 'Garlic Flatbread',
		totalTime: 25,
		yieldAmount: null,
		yieldLabel: null,
		isFavorite: false,
		image: null,
	},
]

const menus = [
	{
		id: 'menu-1',
		title: 'Friday Supper',
		recipeCount: 2,
		noteCount: 0,
		recipeTitles: ['Herb Salad', 'Garlic Flatbread'],
	},
]

function makeMeal({
	id,
	dateStr,
	title,
}: {
	id: string
	dateStr: string
	title: string
}): PlanMeal {
	return {
		id,
		dateStr,
		label: 'dinner',
		servingAt: null,
		servingTimeZone: null,
		genericText: null,
		completed: false,
		guestCount: null,
		sourceMenu: null,
		sections: [],
		noteItems: [],
		addedToShopping: false,
		items: [
			{
				id: `${id}-item`,
				recipeTitle: title,
				scaleMultiplier: 1,
				cooked: false,
				note: null,
				order: 0,
				sectionId: null,
				recipe: {
					id: `${id}-recipe`,
					title,
					yieldAmount: 4,
					yieldLabel: 'servings',
					totalTime: 30,
					image: null,
				},
			},
		],
	}
}

const weekDays = getWeekDays(parseDate('2026-04-06'))
/** A today outside `weekDays`, so no day of the week is Today. */
const today = '2026-05-04'
const meals = [
	makeMeal({ id: 'meal-1', dateStr: '2026-04-08', title: 'Banana Bread' }),
	makeMeal({ id: 'meal-2', dateStr: '2026-04-09', title: 'Bolognese' }),
]

function renderCalendar(
	action: ({ request }: { request: Request }) => unknown = () => null,
	options: {
		calendarWeekDays?: Date[]
		calendarMeals?: PlanMeal[]
		useDefaultChoices?: boolean
		initialEntry?: string
		extraRoutes?: Parameters<typeof createRoutesStub>[0]
	} = {},
) {
	if (options.useDefaultChoices !== false) {
		server.use(
			http.get('*/resources/plan-choices', () =>
				HttpResponse.json({ recipes, menus }),
			),
		)
	}
	const calendarWeekDays = options.calendarWeekDays ?? weekDays
	const calendarMeals = options.calendarMeals ?? meals
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<MealPlanCalendar
					weekDays={calendarWeekDays}
					meals={calendarMeals}
					today={today}
					renderHeader={(titleAction) => (
						<div data-testid="plan-title">{titleAction}</div>
					)}
				/>
			),
			action,
		},
		...(options.extraRoutes ?? []),
	])
	render(<Stub initialEntries={[options.initialEntry ?? '/']} />)
}

/** The round + beside the Plan title, for the day showing. */
function titlePlus(day: string) {
	return within(screen.getByTestId('plan-title')).getByRole('button', {
		name: `Add Meal to ${day}`,
	})
}

/** The Add Meal sheet the title + opens. */
function addMealSheet() {
	return within(screen.getByRole('dialog', { name: 'Add Meal' }))
}

test('a direct Meal link opens its day on mobile and still allows changing days', async () => {
	const user = userEvent.setup()
	renderCalendar(undefined, {
		initialEntry: '/?mealId=meal-2',
		useDefaultChoices: false,
	})
	const mobile = within(screen.getByTestId('mobile-plan'))
	expect(mobile.getByText('Bolognese')).toBeVisible()
	expect(
		screen.getByRole('button', {
			name: 'Show Thursday, Apr 9, 1 Meal planned',
		}),
	).toHaveAttribute('aria-pressed', 'true')
	await user.click(
		screen.getByRole('button', {
			name: 'Show Wednesday, Apr 8, 1 Meal planned',
		}),
	)
	expect(mobile.getByText('Banana Bread')).toBeVisible()
})

test('opening another Meal on the same target date restores that day after manual browsing', async () => {
	const user = userEvent.setup()
	const calendarMeals = [
		...meals,
		makeMeal({ id: 'meal-3', dateStr: '2026-04-08', title: 'Herb Salad' }),
	]
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<>
					<Link to="/?mealId=meal-3">Open another Meal</Link>
					<MealPlanCalendar
						weekDays={weekDays}
						meals={calendarMeals}
						today={today}
					/>
				</>
			),
		},
	])
	render(<Stub initialEntries={['/?mealId=meal-1']} />)
	const mobile = within(screen.getByTestId('mobile-plan'))
	await user.click(
		screen.getByRole('button', {
			name: 'Show Thursday, Apr 9, 1 Meal planned',
		}),
	)
	expect(mobile.getByText('Bolognese')).toBeVisible()
	await user.click(screen.getByRole('link', { name: 'Open another Meal' }))
	expect(mobile.getByText('Herb Salad')).toBeVisible()
})

test('the Plan tab again (no day in the URL) goes back to the default day', async () => {
	const user = userEvent.setup()
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<>
					<Link to="/">Plan tab</Link>
					<Link to="/?mealId=meal-gone">Removed Meal</Link>
					<MealPlanCalendar weekDays={weekDays} meals={meals} today={today} />
				</>
			),
		},
	])
	render(<Stub initialEntries={['/?day=2026-04-09']} />)
	const mobile = within(screen.getByTestId('mobile-plan'))
	const thursday = screen.getByRole('button', {
		name: 'Show Thursday, Apr 9, 1 Meal planned',
	})
	expect(thursday).toHaveAttribute('aria-pressed', 'true')

	// A link to a Meal that is gone keeps the day on screen.
	await user.click(screen.getByRole('link', { name: 'Removed Meal' }))
	expect(thursday).toHaveAttribute('aria-pressed', 'true')

	// Today is outside this week, so the default is the first day with Meals.
	await user.click(screen.getByRole('link', { name: 'Plan tab' }))
	expect(
		screen.getByRole('button', {
			name: 'Show Wednesday, Apr 8, 1 Meal planned',
		}),
	).toHaveAttribute('aria-pressed', 'true')
	expect(mobile.getByText('Banana Bread')).toBeVisible()
})

/**
 * Plan with a today that can change under it, as when data cached yesterday
 * is revalidated. `setTodayTo` hands it a new today.
 */
let setTodayTo: (today: string) => void = () => {}
function renderWithToday(entry: string, initialToday: string) {
	function Revalidated() {
		const [current, setCurrent] = useState(initialToday)
		useEffect(() => {
			setTodayTo = setCurrent
		}, [])
		return (
			<MealPlanCalendar
				weekDays={weekDays}
				meals={meals}
				today={current}
				renderHeader={(titleAction) => (
					<div data-testid="today-title">{titleAction}</div>
				)}
			/>
		)
	}
	server.use(
		http.get('*/resources/plan-choices', () =>
			HttpResponse.json({ recipes, menus }),
		),
	)
	const Stub = createRoutesStub([{ path: '/', Component: Revalidated }])
	render(<Stub initialEntries={[entry]} />)
	return within(screen.getByTestId('mobile-plan'))
}

/** The strip's day button `name` is the one picked. */
function expectSelected(name: string) {
	expect(screen.getByRole('button', { name })).toHaveAttribute(
		'aria-pressed',
		'true',
	)
}

test('a later today in the same week moves the selected day to it', async () => {
	renderWithToday('/', '2026-04-07')
	expectSelected('Show Today, Apr 7, no Meals planned')
	await act(async () => setTodayTo('2026-04-08'))
	expectSelected('Show Today, Apr 8, 1 Meal planned')
})

test.each([
	{ name: 'a picked day', entry: '/?day=2026-04-09' },
	{ name: 'a link to a Meal that is gone', entry: '/?mealId=meal-gone' },
])('a later today leaves $name where it is', async ({ entry }) => {
	renderWithToday(entry, '2026-04-07')
	const before = entry.includes('day=')
		? 'Show Thursday, Apr 9, 1 Meal planned'
		: 'Show Today, Apr 7, no Meals planned'
	expectSelected(before)
	await act(async () => setTodayTo('2026-04-08'))
	expectSelected(
		entry.includes('day=') ? before : 'Show Tuesday, Apr 7, no Meals planned',
	)
})

test('an earlier today (an older cached entry) leaves the selected day where it is', async () => {
	renderWithToday('/', '2026-04-08')
	expectSelected('Show Today, Apr 8, 1 Meal planned')
	await act(async () => setTodayTo('2026-04-07'))
	expectSelected('Show Wednesday, Apr 8, 1 Meal planned')
})

test('a later today leaves the day alone while a sheet is open', async () => {
	const user = userEvent.setup()
	renderWithToday('/', '2026-04-07')
	await user.click(
		within(screen.getByTestId('today-title')).getByRole('button', {
			name: 'Add Meal to Tuesday, Apr 7',
		}),
	)
	const sheet = await screen.findByRole('dialog', { name: 'Add Meal' })

	await act(async () => setTodayTo('2026-04-08'))

	expectSelected('Show Tuesday, Apr 7, no Meals planned')
	expect(sheet).toBeInTheDocument()
	expect(screen.getByRole('dialog', { name: 'Add Meal' })).toBe(sheet)
})

test('Edit details submits the date and stored-zone clock time, and keeps validation errors visible', async () => {
	const user = userEvent.setup()
	let submitted: Record<string, FormDataEntryValue> | undefined
	const meal = {
		...meals[0]!,
		servingAt: '2026-04-08T01:30:00.000Z',
		servingTimeZone: 'Europe/Berlin',
	}
	renderCalendar(
		async ({ request }) => {
			submitted = Object.fromEntries(await request.formData())
			return {
				status: 'error',
				submission: { error: { date: ['Pick a valid date'] } },
			}
		},
		{ calendarMeals: [meal], useDefaultChoices: false },
	)
	const mobile = within(screen.getByTestId('mobile-plan'))
	await user.click(
		mobile.getByRole('button', { name: 'Meal actions for Banana Bread' }),
	)
	await user.click(
		await screen.findByRole('menuitem', { name: 'Edit details' }),
	)
	expect(mobile.getByLabelText('Date')).toHaveValue('2026-04-08')
	expect(mobile.getByLabelText('Serving time')).toHaveValue('03:30')
	fireEvent.change(mobile.getByLabelText('Date'), {
		target: { value: '2026-04-17' },
	})
	await user.click(mobile.getByRole('button', { name: 'Save' }))
	await waitFor(() =>
		expect(submitted).toMatchObject({
			intent: 'updateMealDetails',
			mealId: meal.id,
			date: '2026-04-17',
			time: '03:30',
			timeZone: 'Europe/Berlin',
		}),
	)
	expect(await mobile.findByText('Pick a valid date')).toBeVisible()
	expect(mobile.getByLabelText('Date')).toHaveValue('2026-04-17')
	await user.click(mobile.getByRole('button', { name: 'Cancel' }))
	expect(mobile.queryByLabelText('Date')).not.toBeInTheDocument()
})

test('mobile focuses the first planned day and switches days without a long agenda', async () => {
	const user = userEvent.setup()
	renderCalendar(undefined, { useDefaultChoices: false })
	const mobile = screen.getByTestId('mobile-plan')
	const wednesday = screen.getByRole('button', {
		name: 'Show Wednesday, Apr 8, 1 Meal planned',
	})
	const thursday = screen.getByRole('button', {
		name: 'Show Thursday, Apr 9, 1 Meal planned',
	})
	const monday = screen.getByRole('button', {
		name: 'Show Monday, Apr 6, no Meals planned',
	})
	const weekPicker = document.querySelector('[data-slot="mobile-week-days"]')

	expect(within(weekPicker as HTMLElement).getAllByRole('button')).toHaveLength(
		7,
	)
	expect(within(mobile).getByRole('heading', { name: 'Apr 8' })).toBeVisible()
	expect(within(mobile).getByText('Banana Bread')).toBeVisible()
	expect(within(mobile).queryByText('Bolognese')).not.toBeInTheDocument()
	expect(wednesday).toHaveAttribute('aria-pressed', 'true')
	expect(thursday).toHaveAttribute('aria-pressed', 'false')
	expect(monday).toHaveAccessibleName('Show Monday, Apr 6, no Meals planned')

	await user.click(thursday)

	expect(within(mobile).getByRole('heading', { name: 'Apr 9' })).toBeVisible()
	expect(within(mobile).getByText('Bolognese')).toBeVisible()
	expect(within(mobile).queryByText('Banana Bread')).not.toBeInTheDocument()
	expect(wednesday).toHaveAttribute('aria-pressed', 'false')
	expect(thursday).toHaveAttribute('aria-pressed', 'true')
})

test('shares one in-flight and successful choice request across Plan controls', async () => {
	let requestCount = 0
	let releaseResponse = () => {}
	const responseGate = new Promise<void>((resolve) => {
		releaseResponse = resolve
	})
	server.use(
		http.get('*/resources/plan-choices', async () => {
			requestCount++
			await responseGate
			return HttpResponse.json({ recipes, menus })
		}),
	)
	const user = userEvent.setup()
	renderCalendar(undefined, { useDefaultChoices: false })
	const desktop = screen.getByTestId('desktop-plan')

	expect(requestCount).toBe(0)
	await user.click(titlePlus('Wednesday, Apr 8'))
	expect(addMealSheet().getByRole('status')).toHaveTextContent(
		'Loading Recipes and Menus',
	)
	await user.click(
		within(desktop).getByRole('button', {
			name: 'Add Meal to Monday, Apr 6',
		}),
	)
	expect(within(desktop).getByRole('status')).toHaveTextContent(
		'Loading Recipes and Menus',
	)
	expect(requestCount).toBe(1)

	releaseResponse()
	await addMealSheet().findByPlaceholderText('Search Recipes and Menus…')
	await within(desktop).findByPlaceholderText('Search Recipes and Menus…')
	await user.click(addMealSheet().getByRole('button', { name: 'Close' }))
	await waitFor(() =>
		expect(
			screen.queryByRole('dialog', { name: 'Add Meal' }),
		).not.toBeInTheDocument(),
	)
	await user.click(titlePlus('Wednesday, Apr 8'))
	expect(
		addMealSheet().getByPlaceholderText('Search Recipes and Menus…'),
	).toBeVisible()
	expect(requestCount).toBe(1)
})

test('shows the existing empty choice state after a successful request', async () => {
	server.use(
		http.get('*/resources/plan-choices', () =>
			HttpResponse.json({ recipes: [], menus: [] }),
		),
	)
	const user = userEvent.setup()
	renderCalendar(undefined, { useDefaultChoices: false })

	await user.click(titlePlus('Wednesday, Apr 8'))
	expect(
		await addMealSheet().findByText('No Recipes or Menus found'),
	).toBeVisible()
	expect(addMealSheet().getByRole('link', { name: 'New Recipe' })).toBeVisible()
})

test('the Plan title + opens the real picker in a sheet for the day showing', async () => {
	const user = userEvent.setup()
	let submittedDate: FormDataEntryValue | null = null
	renderCalendar(async ({ request }) => {
		const formData = await request.formData()
		submittedDate = formData.get('date')
		return null
	})

	await user.click(titlePlus('Wednesday, Apr 8'))
	// A sheet even where the day's panel would open in place: the title row
	// has no room for it.
	const composer = addMealSheet()
	expect(composer.getByText('Wednesday · Apr 8')).toBeVisible()
	expect(composer.getByText(/^Label/)).toHaveTextContent('Label (optional)')
	await user.type(
		await composer.findByPlaceholderText('Search Recipes and Menus…'),
		'hreb salad',
	)
	expect(composer.queryByText('Banana Bread')).not.toBeInTheDocument()
	await user.click(composer.getByRole('button', { name: /Herb Salad/ }))

	await waitFor(() => expect(submittedDate).toBe('2026-04-08'))
})

test('mobile finds a saved Menu by one of its Recipes and adds it to the selected day', async () => {
	const user = userEvent.setup()
	let submitted: Record<string, FormDataEntryValue> = {}
	renderCalendar(async ({ request }) => {
		submitted = Object.fromEntries(await request.formData())
		return { status: 'success' as const }
	})

	await user.click(titlePlus('Wednesday, Apr 8'))
	const composer = addMealSheet()
	await user.click(composer.getByRole('button', { name: 'Dinner' }))
	await user.type(
		await composer.findByPlaceholderText('Search Recipes and Menus…'),
		'garlic flatbrad',
	)

	expect(composer.getByText('Menus')).toBeVisible()
	const recipeChoice = composer.getByRole('button', {
		name: /Garlic Flatbread/,
	})
	const menuChoice = composer.getByRole('button', {
		name: /Friday Supper/,
	})
	expect(
		recipeChoice.compareDocumentPosition(menuChoice) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy()
	await user.click(menuChoice)

	await waitFor(() =>
		expect(submitted).toMatchObject({
			intent: 'addMenu',
			date: '2026-04-08',
			menuId: 'menu-1',
			label: 'dinner',
		}),
	)
	await waitFor(() =>
		expect(
			screen.queryByRole('dialog', { name: 'Add Meal' }),
		).not.toBeInTheDocument(),
	)
})

test('mobile explains a stale empty Menu and lets the user retry', async () => {
	const user = userEvent.setup()
	let attempts = 0
	renderCalendar(async () => {
		attempts++
		return attempts === 1
			? {
					status: 'error' as const,
					menuError:
						'This Menu has nothing to plan yet. Add a Recipe or note first.',
				}
			: { status: 'success' as const }
	})

	await user.click(titlePlus('Wednesday, Apr 8'))
	const composer = addMealSheet()
	await composer.findByPlaceholderText('Search Recipes and Menus…')
	await user.click(composer.getByRole('button', { name: /Friday Supper/ }))

	expect(await composer.findByRole('alert')).toHaveTextContent(
		'This Menu has nothing to plan yet. Add a Recipe or note first.',
	)
	expect(screen.getByRole('dialog', { name: 'Add Meal' })).toBeVisible()
	expect(composer.getByRole('button', { name: /Friday Supper/ })).toBeEnabled()

	await user.click(composer.getByRole('button', { name: /Friday Supper/ }))
	await waitFor(() =>
		expect(
			screen.queryByRole('dialog', { name: 'Add Meal' }),
		).not.toBeInTheDocument(),
	)
	expect(attempts).toBe(2)
})

// The quick-add closes optimistically, so the result is reported after the
// fact, and only when the Recipe was already planned.
test('mobile reports an already-planned Recipe and links to that Meal', async () => {
	const user = userEvent.setup()
	const info = vi.spyOn(toast, 'info')
	let submittedRecipeId: FormDataEntryValue | null = null
	renderCalendar(
		async ({ request }) => {
			const formData = await request.formData()
			submittedRecipeId = formData.get('recipeId')
			// Herb Salad is the one the day already holds, at its own 2x.
			const created = submittedRecipeId !== 'recipe-2'
			return {
				status: 'success' as const,
				meal: {
					id: created ? 'meal-new' : 'meal-1',
					created,
					scaleMultiplier: created ? 1 : 2,
					href: `/plan?weekStart=2026-04-06&mealId=${created ? 'meal-new' : 'meal-1'}`,
				},
			}
		},
		{
			extraRoutes: [
				{
					path: '/plan',
					Component: function PlanTarget() {
						const [searchParams] = useSearchParams()
						return <p>{`Focused ${searchParams.get('mealId')}`}</p>
					},
				},
			],
		},
	)

	async function addOnWednesday(name: RegExp, search: string) {
		await user.click(titlePlus('Wednesday, Apr 8'))
		const composer = addMealSheet()
		await user.click(composer.getByRole('button', { name: 'Dinner' }))
		await user.type(
			await composer.findByPlaceholderText('Search Recipes and Menus…'),
			search,
		)
		await user.click(composer.getByRole('button', { name }))
	}

	// A genuinely new Meal says nothing beyond the Meal appearing in Plan.
	await addOnWednesday(/Garlic Flatbread/, 'garlic')
	await waitFor(() => expect(submittedRecipeId).toBe('recipe-3'))

	await addOnWednesday(/Herb Salad/, 'herb salad')
	await waitFor(() =>
		expect(info).toHaveBeenCalledWith(
			'Already planned',
			expect.objectContaining({
				// The planned 2x, not the 1x this submission would have created.
				description: 'Wednesday, Apr 8 Dinner · 2×',
			}),
		),
	)
	expect(info).toHaveBeenCalledTimes(1)

	const viewAction = info.mock.calls[0]?.[1]?.action as {
		label: string
		onClick: (event: unknown) => void
	}
	expect(viewAction.label).toBe('View')
	await act(async () => viewAction.onClick({}))
	expect(screen.getByText('Focused meal-1')).toBeVisible()
})

test('the Plan title + follows the day showing', async () => {
	const user = userEvent.setup()
	renderCalendar()
	const mobile = screen.getByTestId('mobile-plan')
	expect(titlePlus('Wednesday, Apr 8')).toBeVisible()

	await user.click(
		screen.getByRole('button', {
			name: 'Show Thursday, Apr 9, 1 Meal planned',
		}),
	)

	expect(titlePlus('Thursday, Apr 9')).toBeVisible()
	expect(
		within(screen.getByTestId('plan-title')).queryByRole('button', {
			name: 'Add Meal to Wednesday, Apr 8',
		}),
	).not.toBeInTheDocument()
	// The Add Meal at the foot of the day adds to it too.
	await user.click(within(mobile).getByRole('button', { name: 'Add Meal' }))
	expect(
		within(screen.getByRole('dialog', { name: 'Add Meal' })).getByText(
			'Thursday · Apr 9',
		),
	).toBeVisible()
})

test('a Meal with snapshot notes can remove its only Recipe', () => {
	const meal = makeMeal({
		id: 'meal-with-note',
		dateStr: '2026-04-08',
		title: 'Banana Bread',
	})
	meal.noteItems = [
		{
			id: 'note-1',
			text: 'Serve with cultured butter',
			order: 1,
			sectionId: null,
			shoppingLines: [],
		},
	]
	renderCalendar(undefined, { calendarMeals: [meal] })
	const desktop = screen.getByTestId('desktop-plan')

	expect(
		within(desktop).getByRole('button', {
			name: 'Remove Banana Bread from this Meal',
		}),
	).toBeVisible()
})

test('mobile keeps Add Meal open and shows an offline error when addTextMeal fails', async () => {
	const user = userEvent.setup()
	renderCalendar(
		async ({ request }) => {
			const formData = await request.formData()
			if (formData.get('intent') === 'addTextMeal') {
				return { status: 'error', offline: true }
			}
			return null
		},
		{ calendarMeals: [] },
	)

	await user.click(
		within(screen.getByTestId('mobile-plan')).getByRole('button', {
			name: 'Add Meal',
		}),
	)
	const sheet = screen.getByRole('dialog', { name: 'Add Meal' })
	await user.click(within(sheet).getByRole('tab', { name: 'Text' }))
	const input = within(sheet).getByRole('textbox', { name: 'Meal text' })
	await user.type(input, 'Leftovers')
	await user.click(within(sheet).getByRole('button', { name: 'Add' }))

	await expect(within(sheet).findByRole('alert')).resolves.toHaveTextContent(
		'You’re offline, so this Meal wasn’t added.',
	)
	expect(input).toHaveValue('Leftovers')
})
