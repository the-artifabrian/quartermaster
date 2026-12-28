import { invariantResponse } from '@epic-web/invariant'
import { data, Link, redirect, useFetcher } from 'react-router'
import { MenuContents } from '#app/components/menu-contents.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { getUserId } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { NOT_A_DEMO_HOUSEHOLD } from '#app/utils/demo.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { cn } from '#app/utils/misc.tsx'
import { findSavedMenu, saveSharedMenu } from '#app/utils/share-menu.server.ts'
import { type Route } from './+types/share.menus.$menuId.ts'
import { PushLink } from '#app/components/push-link.tsx'

export const meta: Route.MetaFunction = ({ loaderData }) => [
	{ title: `${loaderData?.menu.title ?? 'Menu'} | Quartermaster` },
	{
		name: 'description',
		content: loaderData?.menu.description || 'A shared Menu on Quartermaster',
	},
	{ property: 'og:title', content: loaderData?.menu.title ?? 'Menu' },
	{ property: 'og:type', content: 'article' },
]

export async function loader({ params, request }: Route.LoaderArgs) {
	// A demo's Menu isn't shared, and answers as a missing one does.
	const menu = await prisma.menu.findFirst({
		where: { id: params.menuId, household: NOT_A_DEMO_HOUSEHOLD },
		select: {
			id: true,
			title: true,
			description: true,
			defaultGuestCount: true,
			householdId: true,
			sections: {
				orderBy: { order: 'asc' },
				select: {
					id: true,
					name: true,
					items: {
						orderBy: { order: 'asc' },
						select: {
							id: true,
							kind: true,
							recipeTitle: true,
							scaleMultiplier: true,
							note: true,
							recipe: {
								select: {
									id: true,
									title: true,
									householdId: true,
									yieldAmount: true,
									yieldLabel: true,
									image: { select: { objectKey: true } },
								},
							},
							shoppingLines: {
								orderBy: { order: 'asc' },
								select: { id: true, name: true, quantity: true, unit: true },
							},
						},
					},
				},
			},
		},
	})
	invariantResponse(menu, 'Menu not found', { status: 404 })
	const userId = await getUserId(request)
	const member = userId
		? await prisma.householdMember.findFirst({
				where: { userId },
				select: { householdId: true },
			})
		: null
	const saved = member ? await findSavedMenu(member.householdId, menu.id) : null
	return {
		isLoggedIn: Boolean(userId),
		savedMenuId: saved?.id ?? null,
		menu: {
			id: menu.id,
			title: menu.title,
			description: menu.description,
			defaultGuestCount: menu.defaultGuestCount,
			sections: menu.sections.map((section) => ({
				...section,
				items: section.items.map((item) => ({
					...item,
					recipe:
						item.recipe?.householdId === menu.householdId
							? {
									id: item.recipe.id,
									title: item.recipe.title,
									yieldAmount: item.recipe.yieldAmount,
									yieldLabel: item.recipe.yieldLabel,
									image: item.recipe.image,
								}
							: null,
				})),
			})),
		},
	}
}

export async function action({ params, request }: Route.ActionArgs) {
	const { userId, householdId } = await requireUserWithHousehold(request)
	let savedId: string
	try {
		savedId = await saveSharedMenu({
			menuId: params.menuId,
			userId,
			householdId,
		})
	} catch (error) {
		if (error instanceof Response) {
			return data({ error: await error.text() }, { status: error.status })
		}
		console.error('Unable to save shared Menu', error)
		return data(
			{ error: 'Couldn’t save this Menu and its Recipes. Try again.' },
			{ status: 500 },
		)
	}
	return redirect(`/recipes/menus/${savedId}`)
}

// The page's one button is full width and 48px on a phone, as Add to Plan is
// on a Menu's own page.
const phoneButton = 'phone:h-12 phone:w-full font-semibold'

export default function SharedMenu({ loaderData }: Route.ComponentProps) {
	const { menu, savedMenuId, isLoggedIn } = loaderData
	const save = useFetcher<typeof action>()
	const redirectQuery = new URLSearchParams({
		redirectTo: `/share/menus/${menu.id}`,
	})
	return (
		<div
			className={cn(
				'container max-w-2xl py-6 md:pb-6',
				isLoggedIn
					? 'pb-[calc(var(--bottom-nav-h)+1rem+var(--bottom-nav-inset))]'
					: 'pb-[calc(3rem+var(--safe-bottom))]',
			)}
		>
			<p className="text-muted-foreground mb-2 text-sm">
				Shared on{' '}
				<Link to="/" className="text-primary hover:underline">
					Quartermaster
				</Link>
			</p>
			<h1 className="text-menu-title font-serif break-words">{menu.title}</h1>
			{menu.defaultGuestCount && (
				<p className="text-muted-foreground text-label mt-2 inline-flex items-center gap-1.5">
					<Icon
						name="avatar"
						size="sm"
						aria-hidden="true"
						className="shrink-0"
					/>
					Usually for {menu.defaultGuestCount} guests
				</p>
			)}
			{menu.description && (
				<p className="text-muted-foreground mt-3 break-words whitespace-pre-wrap">
					{menu.description}
				</p>
			)}
			<div className="mt-5">
				{savedMenuId ? (
					<Button asChild className={phoneButton}>
						<PushLink to={`/recipes/menus/${savedMenuId}`}>
							Open my Menu
						</PushLink>
					</Button>
				) : isLoggedIn ? (
					<save.Form method="POST">
						<Button
							type="submit"
							disabled={save.state !== 'idle'}
							className={phoneButton}
						>
							<Icon name="plus" />
							{save.state !== 'idle' ? 'Saving…' : 'Save to your Menus'}
						</Button>
					</save.Form>
				) : (
					<div className="flex flex-col gap-2 sm:flex-row">
						<Button asChild className={phoneButton}>
							<Link to={`/signup?${redirectQuery}`}>Sign up</Link>
						</Button>
						<Button asChild variant="outline" className={phoneButton}>
							<Link to={`/login?${redirectQuery}`}>Log in</Link>
						</Button>
					</div>
				)}
				{!savedMenuId && (
					<p className="text-muted-foreground text-label mt-2">
						Save your own copy of this Menu and its Recipes.
					</p>
				)}
				{save.data?.error && (
					<p
						role="alert"
						className="text-foreground-destructive text-label mt-2"
					>
						{save.data.error}
					</p>
				)}
			</div>
			<MenuContents menu={menu} sharedMenuId={menu.id} />
		</div>
	)
}
