import { type SubmissionResult } from '@conform-to/react'
import { useId, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { ErrorList } from '#app/components/forms.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Chip } from '#app/components/ui/chip.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { Label } from '#app/components/ui/label.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { MEAL_TYPES, MEAL_TYPE_LABELS, type MealType } from '#app/utils/date.ts'
import { servingWallTime } from '#app/utils/serving-time.ts'
import { type PlanMeal } from './meal-card.tsx'

export type MealDetailsMovedInfo = {
	targetDateStr: string
	sameWeek: boolean
	mealHref: string
	undoFields: Record<string, string>
}

export function MealDetailsForm({
	meal,
	onDone,
	onMoved,
	onSubmitMove,
	inSheet = false,
}: {
	meal: PlanMeal
	onDone: () => void
	/** Called when saving Edit details changed the Meal's date (for Undo toast). */
	onMoved?: (info: MealDetailsMovedInfo) => void
	/** Submits a date-changing save via a route-level fetcher so cross-week moves survive unmount. */
	onSubmitMove?: (formData: FormData) => boolean
	/** A sheet closes by its own Close and puts Save full width. */
	inSheet?: boolean
}) {
	const labelGroupId = useId()
	const [label, setLabel] = useState<MealType | null>(
		(meal.label as MealType | null) ?? null,
	)
	const fetcher = useFetcher<{
		status: string
		moved?: boolean
		sameWeek?: boolean
		targetDate?: string
		mealHref?: string
		submission?: SubmissionResult
	}>()
	// Use the stored zone for an existing time; the browser names a new time.
	const [timeZone] = useState(
		() =>
			meal.servingTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
	)

	const submittedFormRef = useRef<FormData | null>(null)
	useFetcherSettled(fetcher, (data) => {
		const submitted = submittedFormRef.current
		submittedFormRef.current = null
		if (data?.status === 'success') {
			if (data.moved && data.targetDate && data.mealHref && onMoved) {
				// Preserve the newly saved fields when Undo moves the Meal back to its original date.
				const undoFields: Record<string, string> = {
					intent: 'updateMealDetails',
					mealId: meal.id,
					date: meal.dateStr,
					timeZone,
				}
				const savedLabel = submitted?.get('label')
				if (typeof savedLabel === 'string' && savedLabel) {
					undoFields.label = savedLabel
				}
				const savedTime = submitted?.get('time')
				if (typeof savedTime === 'string' && savedTime) {
					undoFields.time = savedTime
				}
				const savedGuests = submitted?.get('guestCount')
				if (typeof savedGuests === 'string' && savedGuests) {
					undoFields.guestCount = savedGuests
				}
				const savedText = submitted?.get('text')
				if (typeof savedText === 'string' && savedText) {
					undoFields.text = savedText
				}
				onMoved({
					targetDateStr: data.targetDate,
					sameWeek: Boolean(data.sameWeek),
					mealHref: data.mealHref,
					undoFields,
				})
			}
			onDone()
		}
	})

	const defaultTime =
		meal.servingAt && meal.servingTimeZone
			? servingWallTime(new Date(meal.servingAt), meal.servingTimeZone)
			: ''

	return (
		<fetcher.Form
			method="POST"
			className="space-y-3"
			onSubmit={(event) => {
				const formData = new FormData(event.currentTarget)
				const nextDate = formData.get('date')
				if (
					onSubmitMove &&
					typeof nextDate === 'string' &&
					nextDate &&
					nextDate !== meal.dateStr
				) {
					event.preventDefault()
					if (onSubmitMove(formData)) onDone()
					return
				}
				submittedFormRef.current = formData
			}}
		>
			<input type="hidden" name="intent" value="updateMealDetails" />
			<input type="hidden" name="mealId" value={meal.id} />
			<input type="hidden" name="timeZone" value={timeZone} />
			<input type="hidden" name="label" value={label ?? ''} />
			{onMoved ? <input type="hidden" name="noRedirect" value="true" /> : null}

			<div>
				<Label htmlFor={`date-${meal.id}`} className="mb-1 block">
					Date
				</Label>
				<Input
					id={`date-${meal.id}`}
					type="date"
					name="date"
					required
					defaultValue={meal.dateStr}
					className="desktop:h-9 h-11"
				/>
			</div>

			<div>
				<p
					id={labelGroupId}
					className="text-muted-foreground text-label mb-1.5 font-semibold"
				>
					Label <span className="font-normal">(optional)</span>
				</p>
				<div
					role="group"
					aria-labelledby={labelGroupId}
					className="flex flex-wrap gap-2"
				>
					{MEAL_TYPES.map((type) => (
						<Chip
							key={type}
							pressed={label === type}
							onClick={() => setLabel(label === type ? null : type)}
						>
							{MEAL_TYPE_LABELS[type]}
						</Chip>
					))}
				</div>
			</div>

			<div>
				<Label htmlFor={`time-${meal.id}`} className="mb-1 block">
					Serving time
				</Label>
				<Input
					id={`time-${meal.id}`}
					type="time"
					name="time"
					defaultValue={defaultTime}
					className="desktop:h-9 h-11"
				/>
			</div>

			<div>
				<Label htmlFor={`guests-${meal.id}`} className="mb-1 block">
					Guests
				</Label>
				<Input
					id={`guests-${meal.id}`}
					type="number"
					inputMode="numeric"
					enterKeyHint="done"
					name="guestCount"
					min={1}
					max={999}
					defaultValue={meal.guestCount ?? ''}
					className="desktop:h-9 h-11"
				/>
			</div>

			{meal.genericText != null && (
				<div>
					<Label htmlFor={`text-${meal.id}`} className="mb-1 block">
						Text
					</Label>
					<Input
						id={`text-${meal.id}`}
						name="text"
						defaultValue={meal.genericText}
						maxLength={200}
						className="desktop:h-9 h-11"
					/>
				</div>
			)}

			{/* The Meal editor keeps its 14px error line. */}
			<div role="alert" className="[&_li]:text-sm">
				<ErrorList
					errors={Object.values(fetcher.data?.submission?.error ?? {}).flat()}
				/>
			</div>
			{inSheet ? (
				<Button
					type="submit"
					className="w-full"
					disabled={fetcher.state !== 'idle'}
				>
					{fetcher.state !== 'idle' ? 'Saving…' : 'Save'}
				</Button>
			) : (
				<div className="flex justify-end gap-2">
					<Button type="button" variant="ghost" size="sm" onClick={onDone}>
						Cancel
					</Button>
					<Button type="submit" size="sm" disabled={fetcher.state !== 'idle'}>
						{fetcher.state !== 'idle' ? 'Saving…' : 'Save'}
					</Button>
				</div>
			)}
		</fetcher.Form>
	)
}
