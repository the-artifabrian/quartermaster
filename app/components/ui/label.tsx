import * as LabelPrimitive from '@radix-ui/react-label'
import { cva } from 'class-variance-authority'
import * as React from 'react'

import { cn } from '#app/utils/misc.tsx'

// A field's label is the small label, muted. On a phone it has a line of its
// own above the field, with room under it.
const labelVariants = cva(
	'text-muted-foreground phone:mb-1.5 phone:block text-label leading-(--text-label--line-height) font-semibold peer-disabled:cursor-not-allowed peer-disabled:opacity-70',
)

const Label = ({
	className,
	...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) => (
	<LabelPrimitive.Root
		data-slot="label"
		className={cn(labelVariants(), className)}
		{...props}
	/>
)

export { Label }
