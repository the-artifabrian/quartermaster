import { type RefObject, useEffect, useLayoutEffect } from 'react'

const useIsomorphicLayoutEffect =
	typeof document !== 'undefined' ? useLayoutEffect : useEffect

const PHONE_QUERY = '(width < 48rem)'
const HEIGHT_VAR = '--pinned-header-height'
const BOTTOM_VAR = '--pinned-header-bottom'

/**
 * Measures a phone's sticky header block and publishes its height and resting
 * bottom edge on `:root`, so focus scroll margins and top toasts clear it
 * without hard-coded `rem` offsets.
 */
export function usePinnedHeaderOffset(
	ref: RefObject<HTMLElement | null>,
	enabled = true,
) {
	useIsomorphicLayoutEffect(() => {
		if (
			!enabled ||
			typeof window === 'undefined' ||
			typeof window.matchMedia !== 'function'
		) {
			return
		}

		const el = ref.current
		if (!el) return

		const rootStyle = document.documentElement.style
		const media = window.matchMedia(PHONE_QUERY)

		function clear() {
			rootStyle.removeProperty(HEIGHT_VAR)
			rootStyle.removeProperty(BOTTOM_VAR)
		}

		function measure() {
			if (!media.matches) {
				clear()
				return
			}
			const height = el!.getBoundingClientRect().height
			let restingBottom: number
			if (window.scrollY > 0) {
				const previousPosition = el!.style.position
				el!.style.position = 'static'
				restingBottom = el!.getBoundingClientRect().bottom + window.scrollY
				if (previousPosition) el!.style.position = previousPosition
				else el!.style.removeProperty('position')
			} else {
				restingBottom = el!.getBoundingClientRect().bottom
			}
			rootStyle.setProperty(HEIGHT_VAR, `${Math.ceil(height)}px`)
			rootStyle.setProperty(BOTTOM_VAR, `${Math.ceil(restingBottom)}px`)
		}

		measure()

		const observer =
			typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
		observer?.observe(el)
		const siteHeader = document.querySelector('[data-site-header]')
		if (siteHeader) observer?.observe(siteHeader)

		window.addEventListener('resize', measure)
		media.addEventListener('change', measure)

		return () => {
			observer?.disconnect()
			window.removeEventListener('resize', measure)
			media.removeEventListener('change', measure)
			clear()
		}
	}, [ref, enabled])
}
