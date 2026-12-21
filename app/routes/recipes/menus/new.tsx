import { parseWithZod } from '@conform-to/zod/v4'
import { invariantResponse } from '@epic-web/invariant'
import { createId } from '@paralleldrive/cuid2'
import { isOfflineReply, saveUnlessOffline } from '#app/utils/offline-save.ts'
import { type NavBarHandle } from '#app/components/nav-bar.tsx'
import { menuNewNav } from '#app/utils/nav-back.ts'
import { data, replace, type ShouldRevalidateFunctionArgs } from 'react-router'
import {
	MENU_FORM_ID,
	MenuForm,
	type MenuBuilderSection,
} from '#app/components/menu-form.tsx'
import { prisma } from '#app/utils/db.server.ts'
import {
	clientLeaves,
	type EditScreenDone,
	isEditScreenDone,
} from '#app/utils/edit-screen.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import {
	DUPLICATE_MENU_TITLE_MESSAGE,
	isUniqueConstraintError,
	MenuBuilderSchema,
	menuTitleKey,
} from '#app/utils/menu-validation.ts'
import { writeTransaction } from '#app/utils/write-transaction.server.ts'
import { type Route } from './+types/new.ts'

export const handle: NavBarHandle = {
	nav: menuNewNav,
	navColumn: 'form',
	navForm: MENU_FORM_ID,
}

export const meta: Route.MetaFunction = () => {
	return [{ title: 'New Menu | Quartermaster' }]
}

// A Save that went through leaves the form for the new page (edit-screen.tsx),
// so there is nothing to reload it for.
export function shouldRevalidate({
	actionResult,
	defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
	if (isEditScreenDone(actionResult)) return false
	// Offline the reload would fail and replace the form with an error.
	if (isOfflineReply(actionResult)) return false
	return defaultShouldRevalidate
}

// A Save offline keeps the form and its edits (offline-save.ts).
export async function clientAction(args: Route.ClientActionArgs) {
	return saveUnlessOffline(args, MenuBuilderSchema)
}

export async function loader({ request }: Route.LoaderArgs) {
	const { householdId } = await requireUserWithHousehold(request)
	const recipes = await prisma.recipe.findMany({
		where: { householdId },
		select: {
			id: true,
			title: true,
			totalTime: true,
			yieldAmount: true,
			yieldLabel: true,
			isFavorite: true,
			image: { select: { objectKey: true } },
		},
		orderBy: { title: 'asc' },
	})
	const sections: MenuBuilderSection[] = [
		{ id: createId(), name: null, items: [] },
	]
	return { sections, recipes }
}

export async function action({ request }: Route.ActionArgs) {
	const { householdId } = await requireUserWithHousehold(request)

	const formData = await request.formData()
	const submission = parseWithZod(formData, { schema: MenuBuilderSchema })

	if (submission.status !== 'success') {
		return data({ result: submission.reply() }, { status: 400 })
	}

	const {
		title,
		description,
		defaultGuestCount,
		sections: rawSections,
	} = submission.value

	try {
		const sections = (
			rawSections?.length ? rawSections : [{ name: undefined, items: [] }]
		).map((section) => ({ ...section, items: section.items ?? [] }))

		const postedSectionIds = sections.flatMap((section) =>
			section.id != null ? [section.id] : [],
		)
		invariantResponse(
			new Set(postedSectionIds).size === postedSectionIds.length,
			'Invalid menu section',
			{ status: 400 },
		)

		const items = sections.flatMap((section) => section.items)
		const postedItemIds = items.flatMap((item) =>
			item.id != null ? [item.id] : [],
		)
		invariantResponse(
			new Set(postedItemIds).size === postedItemIds.length,
			'Invalid menu item',
			{ status: 400 },
		)

		const saved = await writeTransaction(prisma, async (tx) => {
			const referencedIds = [
				...new Set(
					items.flatMap((item) =>
						item.kind === 'recipe' && item.recipeId ? [item.recipeId] : [],
					),
				),
			]
			const referencedRecipes =
				referencedIds.length > 0
					? await tx.recipe.findMany({
							where: { id: { in: referencedIds }, householdId },
							select: { id: true, title: true },
						})
					: []
			const recipesById = new Map(
				referencedRecipes.map((recipe) => [recipe.id, recipe]),
			)
			if (referencedIds.some((id) => !recipesById.has(id))) {
				return { recipeGone: true as const }
			}

			// One atomic create: the Menu, its sections, and any Recipes or note
			// cards persist together or not at all. Always let Prisma mint new
			// ids so a crafted POST can never collide with another Household.
			const menu = await tx.menu.create({
				data: {
					title,
					titleKey: menuTitleKey(title),
					description: description ?? null,
					defaultGuestCount: defaultGuestCount ?? null,
					householdId,
				},
				select: { id: true },
			})

			for (const [sectionIndex, section] of sections.entries()) {
				const createdSection = await tx.menuSection.create({
					data: {
						menuId: menu.id,
						name: section.name ?? null,
						order: sectionIndex,
					},
					select: { id: true },
				})
				for (const [itemIndex, item] of section.items.entries()) {
					if (item.kind === 'note') {
						const lines = (item.shoppingLines ?? []).map((line, order) => ({
							name: line.name,
							quantity: line.quantity ?? null,
							unit: line.unit ?? null,
							order,
						}))
						await tx.menuItem.create({
							data: {
								kind: 'note',
								order: itemIndex,
								sectionId: createdSection.id,
								note: item.text!,
								shoppingLines: { create: lines },
							},
						})
						continue
					}
					if (!item.recipeId) continue
					const recipe = recipesById.get(item.recipeId)!
					await tx.menuItem.create({
						data: {
							kind: 'recipe',
							order: itemIndex,
							sectionId: createdSection.id,
							recipeId: recipe.id,
							recipeTitle: recipe.title,
							scaleMultiplier: item.scaleMultiplier,
							note: item.note ?? null,
						},
					})
				}
			}

			return { recipeGone: false as const, menuId: menu.id }
		})

		if (saved.recipeGone) {
			return data(
				{
					result: submission.reply({
						formErrors: ['That Recipe isn’t in your Recipes any more'],
					}),
				},
				{ status: 400 },
			)
		}

		// The new Menu takes the form's place: going back from it goes to the
		// page before the form. A hydrated form leaves by itself, sliding back
		// as an edit screen does (edit-screen.tsx).
		if (clientLeaves(formData)) {
			return data({
				done: `/recipes/menus/${saved.menuId}`,
			} satisfies EditScreenDone)
		}
		return replace(`/recipes/menus/${saved.menuId}`)
	} catch (error) {
		if (isUniqueConstraintError(error)) {
			return data(
				{
					result: submission.reply({
						fieldErrors: { title: [DUPLICATE_MENU_TITLE_MESSAGE] },
					}),
				},
				{ status: 400 },
			)
		}
		throw error
	}
}

export default function NewMenu({ loaderData }: Route.ComponentProps) {
	const { sections, recipes } = loaderData
	return (
		<div className="container-form py-6 pb-[calc(var(--bottom-nav-h)+1rem+var(--bottom-nav-inset))] md:pb-6">
			<h1 className="text-edit-title mb-6 font-serif">New Menu</h1>
			<MenuForm builder={{ sections, recipes }} />
		</div>
	)
}
