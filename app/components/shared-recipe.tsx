import { Img } from 'openimg/react'
import { useEffect, useState } from 'react'
import {
	Link,
	useFetcher,
	useRouteLoaderData,
	useSearchParams,
} from 'react-router'
import { IngredientList } from '#app/components/recipe-ingredient-list.tsx'
import { RecipeInstructionsList } from '#app/components/recipe-instructions-list.tsx'
import {
	RecipeFacts,
	RecipeMetadataCard,
} from '#app/components/recipe-metadata-card.tsx'
import {
	hasConvertibleUnitsOrTemps,
	RecipeIngredientsControls,
} from '#app/components/recipe-scale-control.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import {
	formatScaleMultiplier,
	ScaleMultiplierSchema,
} from '#app/utils/menu-validation.ts'
import { IMG_SIZES } from '#app/utils/image-route.ts'
import { cn } from '#app/utils/misc.tsx'
import { getRecipeJsonLd } from '#app/utils/recipe-detail.ts'
import {
	parseUseMetricCookie,
	writeUseMetricCookie,
} from '#app/utils/units-cookie.ts'

import { type SharedRecipe } from '#app/utils/share-menu.server.ts'

export function SharedRecipeView({
	loaderData,
	menuContext,
}: {
	loaderData: {
		recipe: SharedRecipe
		isLoggedIn: boolean
		alreadySaved: boolean
		savedRecipeId?: string | null
		useMetric?: boolean
	}
	menuContext?: {
		id: string
		title: string
		note: string | null
		scaleMultiplier: number
	}
}) {
	const { recipe, isLoggedIn, alreadySaved, savedRecipeId } = loaderData
	const saveFetcher = useFetcher<{ error?: string }>()
	const saveError = saveFetcher.data?.error ?? null
	const rootData = useRouteLoaderData('root') as
		{ requestInfo?: { origin?: string } } | undefined
	const origin = rootData?.requestInfo?.origin
	const recipeJsonLd = getRecipeJsonLd(recipe, origin)
	const [searchParams, setSearchParams] = useSearchParams()
	const [checkedIngredients, setCheckedIngredients] = useState<Set<string>>(
		() => new Set(),
	)
	const [checkedSteps, setCheckedSteps] = useState<Set<string>>(() => new Set())
	const [ingredientsExpanded, setIngredientsExpanded] = useState(true)
	const [useMetric, setUseMetric] = useState(loaderData.useMetric ?? false)
	const canConvertMetric = hasConvertibleUnitsOrTemps(recipe)
	const hasCookingChecks = checkedIngredients.size > 0 || checkedSteps.size > 0

	useEffect(() => {
		try {
			const legacy = localStorage.getItem('qm-use-metric')
			if (legacy === null) return
			if (
				parseUseMetricCookie(document.cookie) === false &&
				legacy === 'true'
			) {
				setUseMetric(true)
				writeUseMetricCookie(true)
			}
			localStorage.removeItem('qm-use-metric')
		} catch {
			// Ignore storage errors in private/restricted browsing contexts.
		}
	}, [])

	function toggleMetric() {
		setUseMetric((prev) => {
			const next = !prev
			writeUseMetricCookie(next)
			try {
				localStorage.removeItem('qm-use-metric')
			} catch {
				// Ignore storage errors in private/restricted browsing contexts.
			}
			return next
		})
	}

	function resetCookingChecks() {
		setCheckedIngredients(new Set())
		setCheckedSteps(new Set())
	}

	const scaleParam = ScaleMultiplierSchema.safeParse(searchParams.get('scale'))
	const ratio = scaleParam.success
		? scaleParam.data
		: (menuContext?.scaleMultiplier ?? 1)

	function updateScaleMultiplier(scaleMultiplier: number) {
		setSearchParams(
			(prev) => {
				// Drop the old `servings` parameter whenever an interaction writes the
				// canonical multiplier URL.
				prev.delete('servings')
				if (scaleMultiplier === 1 && !menuContext) {
					prev.delete('scale')
				} else {
					prev.set('scale', formatScaleMultiplier(scaleMultiplier))
				}
				return prev
			},
			{ replace: true },
		)
	}

	function toggleIngredient(id: string) {
		setCheckedIngredients((prev) => {
			const next = new Set(prev)
			if (next.has(id)) {
				next.delete(id)
			} else {
				next.add(id)
			}
			return next
		})
	}

	function toggleStep(id: string) {
		setCheckedSteps((prev) => {
			const next = new Set(prev)
			if (next.has(id)) {
				next.delete(id)
			} else {
				next.add(id)
			}
			return next
		})
	}

	return (
		<>
			<script
				type="application/ld+json"
				dangerouslySetInnerHTML={{
					__html: JSON.stringify(recipeJsonLd).replace(/</g, '\\u003c'),
				}}
			/>

			<div className="container-content wide:w-full pt-4 pb-20 md:pt-6 md:pb-6">
				{menuContext && (
					<div className="mb-4">
						<Link
							to={`/share/menus/${menuContext.id}`}
							className="text-primary inline-flex items-center gap-1 text-sm hover:underline"
						>
							<Icon name="chevron-left" size="sm" />
							{menuContext.title}
						</Link>
						{menuContext.note && (
							<p className="text-muted-foreground mt-2 whitespace-pre-wrap">
								{menuContext.note}
							</p>
						)}
					</div>
				)}
				<p className="text-muted-foreground mb-2 text-sm">
					Shared{recipe.user.name ? ` by ${recipe.user.name}` : ''} on{' '}
					<Link to="/" className="text-primary hover:underline">
						Quartermaster
					</Link>
				</p>

				{/* On a wider screen the title, description and facts make one
				    column beside the photo, which is cut to their height, as on a
				    Recipe's own page. Print keeps its own order. */}
				<div
					data-recipe-header=""
					className={cn(
						'wide:grid wide:grid-rows-[auto_auto_auto_1fr] wide:items-start wide:gap-x-8',
						recipe.image
							? 'wide:grid-cols-[minmax(0,1fr)_40%] wide:lg:grid-cols-[minmax(0,1fr)_360px]'
							: 'wide:grid-cols-[minmax(0,1fr)]',
					)}
				>
					<div className="wide:contents flex flex-col md:flex-row md:items-start md:gap-8">
						<div className="wide:contents min-w-0 flex-1">
							<h1 className="text-recipe-title wide:col-start-1 wide:row-start-1 font-serif leading-(--text-recipe-title--line-height) tracking-[-0.02em]">
								{recipe.title}
							</h1>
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
							<div className="phone:mb-5 wide:relative wide:order-none wide:col-start-2 wide:row-span-4 wide:row-start-1 wide:m-0 wide:w-auto wide:min-h-50 wide:self-stretch wide:@container order-first -mx-4 mb-5 shrink-0 sm:-mx-8 md:order-none md:mx-0 md:mb-0 md:w-[45%] lg:w-100">
								<Img
									src={`/resources/images?objectKey=${encodeURIComponent(recipe.image.objectKey)}`}
									alt={recipe.image.altText ?? recipe.title}
									className="wide:border-border phone:aspect-auto phone:h-61 wide:absolute wide:inset-x-0 wide:top-0 wide:h-full wide:max-h-[100cqw] wide:aspect-auto wide:rounded-md wide:border aspect-[16/10] w-full object-cover"
									{...IMG_SIZES.hero}
								/>
							</div>
						)}
					</div>
					{recipe.description && (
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
						className="phone:flex wide:flex wide:col-start-1 wide:row-start-3 mt-4 hidden"
					/>
				</div>

				<div className="phone:mt-6.5 phone:gap-4 mt-4 grid gap-5 md:mt-8 lg:grid-cols-[6fr_7fr] lg:gap-6">
					{/* Under the pinned header (includes DemoBanner height when shown). */}
					<div className="min-w-0 lg:sticky lg:top-[calc(var(--pinned-header-bottom,4rem)+1rem)] lg:self-start">
						<div>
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
									canAddToShopping={false}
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
						/>

						{hasCookingChecks ? (
							<div
								data-testid="cooking-finish-actions"
								className="border-border/40 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3 print:hidden"
							>
								<button
									type="button"
									onClick={resetCookingChecks}
									className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
								>
									<Icon name="reset" size="sm" />
									Reset cooking checks
								</button>
							</div>
						) : null}
					</div>
				</div>

				{menuContext ? (
					<div className="mt-10">
						<Button asChild>
							<Link to={`/share/menus/${menuContext.id}`}>Back to Menu</Link>
						</Button>
					</div>
				) : (
					<div className="mt-12 mb-8 text-center">
						<div className="bg-muted inline-block rounded-lg px-8 py-6">
							{isLoggedIn ? (
								<>
									<p className="font-serif text-lg">Like this Recipe?</p>
									<p className="text-muted-foreground mt-1 text-sm">
										Save it to your Recipes, then put it on your Plan.
									</p>
									<div className="mt-4 flex justify-center">
										{alreadySaved ? (
											savedRecipeId ? (
												<Button asChild variant="outline">
													<Link to={`/recipes/${savedRecipeId}`}>
														Open in your Recipes
													</Link>
												</Button>
											) : (
												<Button disabled variant="outline">
													<Icon name="check" className="size-3.5">
														Already saved
													</Icon>
												</Button>
											)
										) : (
											<saveFetcher.Form method="POST">
												<Button
													type="submit"
													disabled={saveFetcher.state !== 'idle'}
												>
													<Icon name="plus" className="size-3.5">
														Save to your Recipes
													</Icon>
												</Button>
											</saveFetcher.Form>
										)}
									</div>
									{saveError ? (
										<p
											role="alert"
											className="text-foreground-destructive text-label mt-3"
										>
											{saveError}
										</p>
									) : null}
								</>
							) : (
								<>
									<p className="font-serif text-lg">Like this Recipe?</p>
									<p className="text-muted-foreground mt-1 text-sm">
										Sign up to save it to your own Recipes and plan it for the
										week.
									</p>
									<div className="mt-4 flex justify-center gap-3">
										<Button asChild>
											<Link to="/signup">Sign up</Link>
										</Button>
										<Button asChild variant="outline">
											<Link to="/login">Log in</Link>
										</Button>
									</div>
								</>
							)}
						</div>
					</div>
				)}
			</div>
		</>
	)
}
