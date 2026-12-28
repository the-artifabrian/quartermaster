import { createId } from '@paralleldrive/cuid2'
import { data, redirect } from 'react-router'
import { SharedRecipeView } from '#app/components/shared-recipe.tsx'
import { getUserId } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { isDemoUserId } from '#app/utils/demo-guard.server.ts'
import { NOT_A_DEMO_HOUSEHOLD } from '#app/utils/demo.ts'
import { getShareImageUrl } from '#app/utils/image-route.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { isUniqueConstraintError } from '#app/utils/menu-validation.ts'
import { sharedRecipeSelect } from '#app/utils/share-menu.server.ts'
import { parseUseMetricCookie } from '#app/utils/units-cookie.ts'
import { writeTransaction } from '#app/utils/write-transaction.server.ts'
import {
	copyRecipeImage,
	deleteRecipeImage,
} from '#app/utils/storage.server.ts'
import { type Route } from './+types/share.$recipeId.ts'

/**
 * The Household's own copy of a shared Recipe: the Recipe itself when it is
 * already this Household's, or the copy saved from it. A Recipe that only
 * shares the title is a different Recipe.
 */
function findSavedRecipe(householdId: string, recipeId: string) {
	return prisma.recipe.findFirst({
		where: {
			householdId,
			OR: [{ id: recipeId }, { copiedFromRecipeId: recipeId }],
		},
		select: { id: true },
	})
}

export const meta: Route.MetaFunction = ({ loaderData, matches }) => {
	const recipe = loaderData?.recipe
	const title = recipe?.title
		? `${recipe.title} | Quartermaster`
		: 'Recipe | Quartermaster'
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
			content: `${origin}/share/${recipe.id}`,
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

export async function loader({ params, request }: Route.LoaderArgs) {
	const { recipeId } = params
	const userId = await getUserId(request)

	// A Recipe whose Household is gone isn't anyone's to share, and a demo's
	// isn't shared at all.
	const recipe = await prisma.recipe.findFirst({
		where: { id: recipeId, household: { is: NOT_A_DEMO_HOUSEHOLD } },
		select: sharedRecipeSelect,
	})

	if (!recipe) {
		throw new Response('Recipe not found', { status: 404 })
	}

	let savedRecipeId: string | null = null
	if (userId) {
		const member = await prisma.householdMember.findFirst({
			where: { userId },
			select: { householdId: true },
		})
		if (member) {
			savedRecipeId =
				(await findSavedRecipe(member.householdId, recipeId))?.id ?? null
		}
	}

	return {
		recipe,
		isLoggedIn: Boolean(userId),
		alreadySaved: Boolean(savedRecipeId),
		savedRecipeId,
		useMetric: parseUseMetricCookie(request.headers.get('cookie')),
	}
}

export async function action({ params, request }: Route.ActionArgs) {
	const { userId, householdId } = await requireUserWithHousehold(request)
	const { recipeId } = params

	const recipe = await prisma.recipe.findFirst({
		where: { id: recipeId, household: { is: NOT_A_DEMO_HOUSEHOLD } },
		include: {
			ingredients: true,
			instructions: true,
			image: true,
		},
	})

	if (!recipe) {
		throw new Response('Recipe not found', { status: 404 })
	}

	// Prevent duplicates from double-clicks or resubmits
	const existing = await findSavedRecipe(householdId, recipe.id)
	if (existing) {
		return redirect(`/recipes/${existing.id}`)
	}

	// The copy gets its own bytes under the recipient's key, as Menu sharing
	// does, so the source editing or deleting its picture never touches it. A
	// demo user's copy stores no file: it shows the source's, as demo copies
	// show the template's, and the refcount keeps it while either shows it.
	const newRecipeId = createId()
	const sharesSourcePhoto = await isDemoUserId(userId)
	let imageObjectKey: string | null = null
	let newRecipe: { id: string }
	try {
		imageObjectKey = recipe.image
			? sharesSourcePhoto
				? recipe.image.objectKey
				: await copyRecipeImage(recipe.image.objectKey, userId, newRecipeId)
			: null
		newRecipe = await writeTransaction(prisma, async (tx) => {
			// A demo copy takes the source's photo key, so it reads the key again
			// here: since the read above, the source may have been deleted or its
			// photo replaced, and with nothing else showing the old file, it is
			// gone. Inside the transaction no delete can come between this read
			// and the copy, and the count a delete makes after its rows go sees
			// the copy.
			const photo = sharesSourcePhoto
				? await tx.recipeImage.findUnique({
						where: { recipeId: recipe.id },
						select: { objectKey: true, altText: true },
					})
				: recipe.image && imageObjectKey
					? { objectKey: imageObjectKey, altText: recipe.image.altText }
					: null
			return tx.recipe.create({
				data: {
					id: newRecipeId,
					title: recipe.title,
					description: recipe.description,
					activeTime: recipe.activeTime,
					totalTime: recipe.totalTime,
					yieldAmount: recipe.yieldAmount,
					yieldLabel: recipe.yieldLabel,
					isFavorite: false,
					sourceUrl: recipe.sourceUrl,
					rawText: recipe.rawText,
					copiedFromRecipeId: recipe.id,
					userId,
					householdId,
					ingredients: {
						create: recipe.ingredients.map((ing) => ({
							name: ing.name,
							amount: ing.amount,
							unit: ing.unit,
							notes: ing.notes,
							isHeading: ing.isHeading,
							order: ing.order,
						})),
					},
					instructions: {
						create: recipe.instructions.map((inst) => ({
							content: inst.content,
							order: inst.order,
						})),
					},
					...(photo ? { image: { create: photo } } : {}),
				},
				select: { id: true },
			})
		})
	} catch (error) {
		// The staged copy belongs only to this attempt.
		if (imageObjectKey && !sharesSourcePhoto) {
			await deleteRecipeImage(imageObjectKey).catch(() => {})
		}
		// A concurrent save of the same Recipe won the unique key.
		if (isUniqueConstraintError(error)) {
			const saved = await findSavedRecipe(householdId, recipe.id)
			if (saved) return redirect(`/recipes/${saved.id}`)
		}
		console.error('Failed to save shared Recipe:', error)
		return data(
			{ error: 'Couldn’t save this Recipe. Try again.' },
			{ status: 500 },
		)
	}

	return redirect(`/recipes/${newRecipe.id}`)
}

export default function SharedRecipeRoute({
	loaderData,
}: Route.ComponentProps) {
	return <SharedRecipeView key={loaderData.recipe.id} loaderData={loaderData} />
}
