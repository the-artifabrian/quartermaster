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
		if (compact) {
			return (
				<div className="bg-muted mb-2 flex items-center gap-2 rounded-md pr-1 pl-2.5 text-sm">
					<Icon
						name="question-mark-circled"
						className="text-primary size-4 shrink-0"
					/>
					<p className="min-w-0 flex-1 truncate font-medium">
						{actionData.existingName as string} in {existingLabel}
					</p>
					<moveFetcher.Form method="POST" className="shrink-0">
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
							className="text-primary inline-flex min-h-11 items-center px-1.5 font-medium whitespace-nowrap underline underline-offset-2 disabled:opacity-50"
						>
							Move to {targetLabel}
						</button>
					</moveFetcher.Form>
					<button
						type="button"
						onClick={onDismiss}
						aria-label="Cancel"
						className="text-muted-foreground hover:text-foreground inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full"
					>
						<Icon name="cross-1" size="sm" />
					</button>
				</div>
			)
		}
		return (
			<div className="bg-muted mb-3 flex items-start gap-2 rounded-md p-3">
				<Icon
					name="question-mark-circled"
					className="text-primary mt-0.5 size-4 shrink-0"
				/>
				<div className="flex-1 text-sm">
					<p className="font-medium">
						{actionData.existingName as string} is already in {existingLabel}.
					</p>
					<div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-3">
						<moveFetcher.Form method="POST">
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
								className="text-primary inline-flex min-h-11 items-center font-medium underline underline-offset-2 disabled:opacity-50"
							>
								Move to {targetLabel}
							</button>
						</moveFetcher.Form>
						<button
							type="button"
							onClick={onDismiss}
							className="inline-flex min-h-11 items-center underline underline-offset-2"
						>
							Cancel
						</button>
					</div>
				</div>
			</div>
		)
	}

	if (actionData.warningType === 'already_on_list') {
		const qty = actionData.existingQuantity
			? `${actionData.existingQuantity}${actionData.existingUnit ? ` ${actionData.existingUnit}` : ''}`
			: null
		if (compact) {
			return (
				<div className="bg-muted mb-2 flex items-center gap-2 rounded-md pr-1 pl-2.5 text-sm">
					<Icon
						name="question-mark-circled"
						className="text-primary size-4 shrink-0"
					/>
					<p className="min-w-0 flex-1 truncate font-medium">
						{actionData.existingName as string} already on list
						{qty ? ` (${qty})` : ''}
					</p>
					{onAddAnyway ? (
						<button
							type="button"
							disabled={addAnywayDisabled}
							onClick={() => {
								if (addAnywayDisabled || addAnywaySentRef.current) return
								addAnywaySentRef.current = true
								onAddAnyway()
							}}
							className="text-primary inline-flex min-h-11 shrink-0 items-center px-1.5 font-medium whitespace-nowrap underline underline-offset-2 disabled:opacity-50"
						>
							Add anyway
						</button>
					) : (
						<forceFetcher.Form method="POST" className="shrink-0">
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
								className="text-primary inline-flex min-h-11 items-center px-1.5 font-medium whitespace-nowrap underline underline-offset-2 disabled:opacity-50"
							>
								Add anyway
							</button>
						</forceFetcher.Form>
					)}
					<button
						type="button"
						onClick={onDismiss}
						aria-label="Cancel"
						className="text-muted-foreground hover:text-foreground inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full"
					>
						<Icon name="cross-1" size="sm" />
					</button>
				</div>
			)
		}
		return (
			<div className="bg-muted mb-3 flex items-start gap-2 rounded-md p-3">
				<Icon
					name="question-mark-circled"
					className="text-primary mt-0.5 size-4 shrink-0"
				/>
				<div className="flex-1 text-sm">
					<p className="font-medium">
						{actionData.existingName as string} is already on Shopping
						{qty ? ` (${qty})` : ''}.
					</p>
					<div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-3">
						{onAddAnyway ? (
							<button
								type="button"
								disabled={addAnywayDisabled}
								onClick={() => {
									if (addAnywayDisabled || addAnywaySentRef.current) return
									addAnywaySentRef.current = true
									onAddAnyway()
								}}
								className="text-primary inline-flex min-h-11 items-center font-medium underline underline-offset-2 disabled:opacity-50"
							>
								Add anyway
							</button>
						) : (
							<forceFetcher.Form method="POST">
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
									className="text-primary inline-flex min-h-11 items-center font-medium underline underline-offset-2 disabled:opacity-50"
								>
									Add anyway
								</button>
							</forceFetcher.Form>
						)}
						<button
							type="button"
							onClick={onDismiss}
							className="inline-flex min-h-11 items-center underline underline-offset-2"
						>
							Cancel
						</button>
					</div>
				</div>
			</div>
		)
	}

	return null
}
