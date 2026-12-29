import { useRef } from 'react'
import { useFetcher } from 'react-router'
import { Icon } from '#app/components/ui/icon.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { HouseholdClientInput } from '#app/utils/household-client.tsx'
import { LATER } from '#app/utils/shopping-horizon.ts'

export function WarningBanner({
	actionData,
	onDismiss,
	onMoved,
	onAddAnyway,
	addAnywayDisabled = false,
	compact = false,
}: {
	actionData: Record<string, unknown>
	onDismiss: () => void
	onMoved?: () => void
	onAddAnyway?: () => void
	addAnywayDisabled?: boolean
	/** Compact single-row inline prompt for the mobile add sheet footer. */
	compact?: boolean
}) {
	const moveFetcher = useFetcher()
	const forceFetcher = useFetcher()
	const addAnywaySentRef = useRef(false)
	if (!addAnywayDisabled) addAnywaySentRef.current = false
	useFetcherSettled(moveFetcher, (data) => {
		if (data?.status === 'success') {
			onMoved?.()
			onDismiss()
		}
	})
	useFetcherSettled(forceFetcher, (data) => {
		if (data?.status === 'success') {
			onMoved?.()
			onDismiss()
		}
	})

	if (actionData.warningType === 'move_to_section') {
		const targetHorizon = actionData.targetHorizon as string
		const targetLabel = targetHorizon === LATER ? 'Later' : 'Next shop'
		const existingLabel =
			actionData.existingHorizon === LATER ? 'Later' : 'Next shop'
		return (
			<div
				className={
					compact
						? 'bg-muted mb-2 flex flex-wrap items-center gap-x-2 rounded-md pr-1 pl-2.5 text-sm min-[360px]:flex-nowrap'
						: 'bg-muted mb-3 flex flex-wrap items-center gap-x-2 rounded-md py-1 pr-1 pl-3 text-sm sm:flex-nowrap sm:py-0'
				}
			>
				<p
					className={
						compact
							? 'text-foreground order-1 min-w-0 flex-1 py-1 font-medium min-[360px]:truncate min-[360px]:py-0'
							: 'text-foreground order-1 min-w-0 flex-1 py-1 font-medium sm:py-0'
					}
				>
					{compact
						? `${actionData.existingName as string} in ${existingLabel}`
						: `${actionData.existingName as string} is already in ${existingLabel}.`}
				</p>
				<moveFetcher.Form
					method="POST"
					className={
						compact
							? 'order-3 shrink-0 basis-full min-[360px]:order-2 min-[360px]:basis-auto'
							: 'order-3 shrink-0 basis-full sm:order-2 sm:basis-auto'
					}
				>
					<HouseholdClientInput />
					<input type="hidden" name="intent" value="move" />
					<input
						type="hidden"
						name="itemId"
						value={actionData.itemId as string}
					/>
					<input type="hidden" name="horizon" value={targetHorizon} />
					<button
						type="submit"
						disabled={moveFetcher.state !== 'idle'}
						className={
							compact
								? 'text-primary hover:text-primary/80 inline-flex min-h-11 items-center font-semibold whitespace-nowrap underline underline-offset-2 disabled:opacity-50 min-[360px]:px-1.5'
								: 'text-primary hover:text-primary/80 inline-flex min-h-11 items-center font-semibold whitespace-nowrap underline underline-offset-2 disabled:opacity-50 sm:px-1.5'
						}
					>
						Move to {targetLabel}
					</button>
				</moveFetcher.Form>
				<button
					type="button"
					onClick={onDismiss}
					aria-label="Cancel"
					className={
						compact
							? 'text-muted-foreground hover:text-foreground order-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full min-[360px]:order-3'
							: 'text-muted-foreground hover:text-foreground order-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full sm:order-3'
					}
				>
					<Icon name="cross-1" size="sm" />
				</button>
			</div>
		)
	}

	if (actionData.warningType === 'already_on_list') {
		const qty = actionData.existingQuantity
			? `${actionData.existingQuantity}${actionData.existingUnit ? ` ${actionData.existingUnit}` : ''}`
			: null
		return (
			<div
				className={
					compact
						? 'bg-muted mb-2 flex flex-wrap items-center gap-x-2 rounded-md pr-1 pl-2.5 text-sm min-[360px]:flex-nowrap'
						: 'bg-muted mb-3 flex flex-wrap items-center gap-x-2 rounded-md py-1 pr-1 pl-3 text-sm sm:flex-nowrap sm:py-0'
				}
			>
				<p
					className={
						compact
							? 'text-foreground order-1 min-w-0 flex-1 py-1 font-medium min-[360px]:truncate min-[360px]:py-0'
							: 'text-foreground order-1 min-w-0 flex-1 py-1 font-medium sm:py-0'
					}
				>
					{compact
						? `${actionData.existingName as string} already on list${qty ? ` (${qty})` : ''}`
						: `${actionData.existingName as string} is already on Shopping${qty ? ` (${qty})` : ''}.`}
				</p>
				{onAddAnyway ? (
					<div
						className={
							compact
								? 'order-3 shrink-0 basis-full min-[360px]:order-2 min-[360px]:basis-auto'
								: 'order-3 shrink-0 basis-full sm:order-2 sm:basis-auto'
						}
					>
						<button
							type="button"
							disabled={addAnywayDisabled}
							onClick={() => {
								if (addAnywayDisabled || addAnywaySentRef.current) return
								addAnywaySentRef.current = true
								onAddAnyway()
							}}
							className={
								compact
									? 'text-primary hover:text-primary/80 inline-flex min-h-11 shrink-0 items-center font-semibold whitespace-nowrap underline underline-offset-2 disabled:opacity-50 min-[360px]:px-1.5'
									: 'text-primary hover:text-primary/80 inline-flex min-h-11 shrink-0 items-center font-semibold whitespace-nowrap underline underline-offset-2 disabled:opacity-50 sm:px-1.5'
							}
						>
							Add anyway
						</button>
					</div>
				) : (
					<forceFetcher.Form
						method="POST"
						className={
							compact
								? 'order-3 shrink-0 basis-full min-[360px]:order-2 min-[360px]:basis-auto'
								: 'order-3 shrink-0 basis-full sm:order-2 sm:basis-auto'
						}
					>
						<HouseholdClientInput />
						<input type="hidden" name="intent" value="add" />
						<input type="hidden" name="force" value="true" />
						<input
							type="hidden"
							name="horizon"
							value={(actionData.targetHorizon as string) ?? ''}
						/>
						<input
							type="hidden"
							name="name"
							value={
								(actionData.submittedName as string) ??
								(actionData.existingName as string) ??
								''
							}
						/>
						{actionData.submittedQuantity ? (
							<input
								type="hidden"
								name="quantity"
								value={String(actionData.submittedQuantity)}
							/>
						) : null}
						{actionData.submittedUnit ? (
							<input
								type="hidden"
								name="unit"
								value={String(actionData.submittedUnit)}
							/>
						) : null}
						<button
							type="submit"
							disabled={addAnywayDisabled || forceFetcher.state !== 'idle'}
							className={
								compact
									? 'text-primary hover:text-primary/80 inline-flex min-h-11 items-center font-semibold whitespace-nowrap underline underline-offset-2 disabled:opacity-50 min-[360px]:px-1.5'
									: 'text-primary hover:text-primary/80 inline-flex min-h-11 items-center font-semibold whitespace-nowrap underline underline-offset-2 disabled:opacity-50 sm:px-1.5'
							}
						>
							Add anyway
						</button>
					</forceFetcher.Form>
				)}
				<button
					type="button"
					onClick={onDismiss}
					aria-label="Cancel"
					className={
						compact
							? 'text-muted-foreground hover:text-foreground order-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full min-[360px]:order-3'
							: 'text-muted-foreground hover:text-foreground order-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full sm:order-3'
					}
				>
					<Icon name="cross-1" size="sm" />
				</button>
			</div>
		)
	}

	return null
}
