import { type SubmissionResult } from '@conform-to/react'
import { parseWithZod } from '@conform-to/zod/v4'
import { useId, useState } from 'react'
import { useFetcher } from 'react-router'
import { toast } from 'sonner'
import { ErrorList } from '#app/components/forms.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Chip } from '#app/components/ui/chip.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { Label } from '#app/components/ui/label.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { MEAL_TYPES, MEAL_TYPE_LABELS, type MealType } from '#app/utils/date.ts'
import { MealDetailsSchema } from '#app/utils/meal-plan-validation.ts'
import { servingWallTime } from '#app/utils/serving-time.ts'
import { type PlanMeal } from './meal-card.tsx'

export function MealDetailsForm({
	meal,
	onDone,
	onSubmitMove,
	inSheet = false,
}: {
	meal: PlanMeal
	onDone: () => void
	/** Submits a valid date-changing save via a route-level fetcher so cross-week moves survive unmount. */
	onSubmitMove?: (formData: FormData) => boolean
	/** A sheet closes by its own Close and puts Save full width. */
	inSheet?: boolean
}) {
	const labelGroupId = useId()
	const [label, setLabel] = useState<MealType | null>(
		(meal.label as MealType | null) ?? null,
	)
	const [clientErrors, setClientErrors] = useState<string[]>([])
	const fetcher = useFetcher<{
		status: string
		offline?: boolean
		submission?: SubmissionResult
	}>()
	// Use the stored zone for an existing time; the browser names a new time.
	const [timeZone] = useState(
		() =>
			meal.servingTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
	)

	useFetcherSettled(fetcher, (data) => {
		if (data?.status === 'success') {
			onDone()
			return
		}
		if (data?.status === 'gone') {
			toast.info('That Meal was just deleted.')
			onDone()
		}
	})

	const defaultTime =
		meal.servingAt && meal.servingTimeZone
			? servingWallTime(new Date(meal.servingAt), meal.servingTimeZone)
			: ''

	const submissionErrors = Object.values(
		fetcher.data?.submission?.error ?? {},
	).flat()
	const fallbackError =
		fetcher.data?.status === 'error' && submissionErrors.length === 0
			? fetcher.data.offline
				? 'You’re offline, so changes weren’t saved.'
				: 'Couldn’t save changes. Try again.'
			: null
	const errors =
		clientErrors.length > 0
			? clientErrors
			: submissionErrors.length > 0
				? submissionErrors
				: fallbackError
					? [fallbackError]
					: []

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
					const submission = parseWithZod(formData, {
						schema: MealDetailsSchema,
					})
					if (submission.status !== 'success') {
						event.preventDefault()
						const reply = submission.reply()
						setClientErrors(
							Object.values(reply.error ?? {})
								.flat()
								.filter((msg): msg is string => typeof msg === 'string'),
						)
						return
					}
					setClientErrors([])
					event.preventDefault()
					if (onSubmitMove(formData)) onDone()
					return
				}
				setClientErrors([])
			}}
		>
			<input type="hidden" name="intent" value="updateMealDetails" />
			<input type="hidden" name="mealId" value={meal.id} />
			<input type="hidden" name="timeZone" value={timeZone} />
			<input type="hidden" name="label" value={label ?? ''} />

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
					className="text-muted-foreground text-label mb-1.5 block font-semibold"
				>
					Label (optional)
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
				<ErrorList errors={errors} />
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
