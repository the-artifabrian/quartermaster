import { type SubmissionResult } from '@conform-to/react'
import { useState } from 'react'
import { useFetcher } from 'react-router'
import { ErrorList } from '#app/components/forms.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { Label } from '#app/components/ui/label.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { MEAL_TYPES, MEAL_TYPE_LABELS } from '#app/utils/date.ts'
import { servingWallTime } from '#app/utils/serving-time.ts'
import { type PlanMeal } from './meal-card.tsx'

export function MealDetailsForm({
	meal,
	onDone,
	inSheet = false,
}: {
	meal: PlanMeal
	onDone: () => void
	/** A sheet closes by its own Close and puts Save full width. */
	inSheet?: boolean
}) {
	const fetcher = useFetcher<{
		status: string
		submission?: SubmissionResult
	}>()
	// Use the stored zone for an existing time; the browser names a new time.
	const [timeZone] = useState(
		() =>
			meal.servingTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
	)

	useFetcherSettled(fetcher, (data) => {
		if (data?.status === 'success') onDone()
	})

	const defaultTime =
		meal.servingAt && meal.servingTimeZone
			? servingWallTime(new Date(meal.servingAt), meal.servingTimeZone)
			: ''

	return (
		<fetcher.Form method="POST" className="space-y-3">
			<input type="hidden" name="intent" value="updateMealDetails" />
			<input type="hidden" name="mealId" value={meal.id} />
			<input type="hidden" name="timeZone" value={timeZone} />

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
				<Label htmlFor={`label-${meal.id}`} className="mb-1 block">
					Label
				</Label>
				<select
					id={`label-${meal.id}`}
					name="label"
					defaultValue={meal.label ?? ''}
					className="border-input bg-background desktop:h-9 h-11 w-full rounded-md border px-2 text-base"
				>
					<option value="">No label</option>
					{MEAL_TYPES.map((type) => (
						<option key={type} value={type}>
							{MEAL_TYPE_LABELS[type]}
						</option>
					))}
				</select>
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
