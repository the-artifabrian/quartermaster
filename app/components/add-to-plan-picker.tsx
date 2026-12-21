import { useId, useState } from 'react'
import { Button } from '#app/components/ui/button.tsx'
import { Chip } from '#app/components/ui/chip.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import {
	addDaysUTC,
	formatShortDay,
	MEAL_TYPES,
	MEAL_TYPE_LABELS,
	type MealType,
	parseDate,
	serializeDate,
} from '#app/utils/date.ts'

const sectionLabelClass =
	'text-muted-foreground text-label mb-1.5 block font-semibold'

export type AddToPlanPickerProps = {
	/** The user's today as `yyyy-MM-dd`. */
	today: string
	/** Controlled selected date as `yyyy-MM-dd`. */
	date: string
	onDateChange: (date: string) => void
	/** Controlled optional Meal label. */
	label: MealType | null
	onLabelChange: (label: MealType | null) => void
	/** Shows Menu-only serving time and guest count fields. */
	showMenuOptions?: boolean
	/** Prefilled guest count for Menu planning context. */
	defaultGuestCount?: number | null
	/** Validation or server errors to display inside the picker. */
	errors?: string[]
	/** Whether the submit request is currently in flight. */
	submitting?: boolean
	/** Optional click handler for non-Form callers (Recipe detail). */
	onSubmit?: () => void
	/** Cancel handler for inline wide presentation (Menu detail). */
	onCancel?: () => void
	/** Whether rendered inside a BottomSheet. */
	inSheet?: boolean
	/** Shows the calendar icon on the submit button. */
	showIcon?: boolean
}

/**
 * Shared chip-based day + label picker with a native date input fallback for
 * weeks further out. Used by Recipe detail and Menu detail Add to Plan flows.
 */
export function AddToPlanPicker({
	today,
	date,
	onDateChange,
	label,
	onLabelChange,
	showMenuOptions = false,
	defaultGuestCount = null,
	errors = [],
	submitting = false,
	onSubmit,
	onCancel,
	inSheet = false,
	showIcon = false,
}: AddToPlanPickerProps) {
	const id = useId()
	const todayUTC = parseDate(today)
	const [timeZone] = useState(() =>
		typeof Intl !== 'undefined'
			? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
			: 'UTC',
	)
	const dayGroupLabelId = `${id}-day-label`
	const labelGroupLabelId = `${id}-meal-label`
	const dateInputId = `${id}-date`
	const timeInputId = `${id}-time`
	const guestsInputId = `${id}-guests`

	const submitContent = (
		<>
			{showIcon ? (
				<Icon
					name="calendar"
					size="sm"
					className={inSheet ? 'phone:size-5' : undefined}
				/>
			) : null}
			{submitting ? 'Adding…' : 'Add to Plan'}
		</>
	)

	return (
		<div className="space-y-3">
			<input type="hidden" name="label" value={label ?? ''} />
			{showMenuOptions ? (
				<input type="hidden" name="timeZone" value={timeZone} />
			) : null}

			<div>
				<p id={dayGroupLabelId} className={sectionLabelClass}>
					Day
				</p>
				<div
					role="group"
					aria-labelledby={dayGroupLabelId}
					className="flex flex-wrap gap-2"
				>
					{Array.from({ length: 7 }, (_, i) => {
						const d = addDaysUTC(todayUTC, i)
						const val = serializeDate(d)
						const chipText =
							i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : formatShortDay(d)
						return (
							<Chip
								key={val}
								onClick={() => onDateChange(val)}
								pressed={date === val}
							>
								{chipText}
							</Chip>
						)
					})}
				</div>
			</div>

			<div
				className={
					showMenuOptions ? 'grid grid-cols-1 gap-3 sm:grid-cols-3' : undefined
				}
			>
				<div>
					<label htmlFor={dateInputId} className={sectionLabelClass}>
						Date
					</label>
					<Input
						id={dateInputId}
						type="date"
						name="date"
						required
						value={date}
						onChange={(event) => onDateChange(event.target.value)}
					/>
				</div>

				{showMenuOptions ? (
					<>
						<div>
							<label htmlFor={timeInputId} className={sectionLabelClass}>
								Serving time
							</label>
							<Input id={timeInputId} type="time" name="time" />
						</div>
						<div>
							<label htmlFor={guestsInputId} className={sectionLabelClass}>
								Guests
							</label>
							<Input
								id={guestsInputId}
								type="number"
								inputMode="numeric"
								enterKeyHint="done"
								name="guestCount"
								min={1}
								max={999}
								defaultValue={defaultGuestCount ?? ''}
							/>
						</div>
					</>
				) : null}
			</div>

			<div>
				<p id={labelGroupLabelId} className={sectionLabelClass}>
					Label (optional)
				</p>
				<div
					role="group"
					aria-labelledby={labelGroupLabelId}
					className="flex flex-wrap gap-2"
				>
					{MEAL_TYPES.map((mt) => (
						<Chip
							key={mt}
							onClick={() => onLabelChange(label === mt ? null : mt)}
							pressed={label === mt}
						>
							{MEAL_TYPE_LABELS[mt]}
						</Chip>
					))}
				</div>
			</div>

			{showMenuOptions ? (
				<p className="text-muted-foreground text-label">
					The number of guests doesn’t change the amounts. You can change each
					Recipe’s scale on the Plan.
				</p>
			) : null}

			{errors.length > 0 ? (
				<ul
					role="alert"
					className="text-foreground-destructive text-label space-y-0.5"
				>
					{errors.map((error) => (
						<li key={error}>{error}</li>
					))}
				</ul>
			) : null}

			{inSheet || !onCancel ? (
				<Button
					type={onSubmit ? 'button' : 'submit'}
					className={
						showMenuOptions && inSheet
							? 'phone:h-12 mt-1 w-full font-semibold'
							: 'mt-1 w-full'
					}
					onClick={onSubmit}
					disabled={submitting}
				>
					{submitContent}
				</Button>
			) : (
				<div className="flex justify-end gap-2 pt-1">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="text-base"
						onClick={onCancel}
					>
						Cancel
					</Button>
					<Button
						type={onSubmit ? 'button' : 'submit'}
						size="sm"
						className="text-base"
						onClick={onSubmit}
						disabled={submitting}
					>
						{submitContent}
					</Button>
				</div>
			)}
		</div>
	)
}
