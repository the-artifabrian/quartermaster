import { type RefObject, useEffect, useLayoutEffect } from 'react'

const useIsomorphicLayoutEffect =
	typeof document !== 'undefined' ? useLayoutEffect : useEffect

const PHONE_QUERY = '(width < 48rem)'
const HEIGHT_VAR = '--pinned-header-height'
const BOTTOM_VAR = '--pinned-header-bottom'

export type PinnedHeaderOffsetOptions = {
	enabled?: boolean
	/**
	 * When false (e.g. non-sticky phone title rows on Shopping or short Staples),
	 * publish the element's visible bottom (`Math.max(0, rect.bottom)`) on scroll
	 * so top toasts never float frozen mid-list.
	 */
	sticky?: boolean
}

/**
 * Measures a phone's sticky header block and publishes its height and resting
 * bottom edge on `:root`, so focus scroll margins and top toasts clear it
 * without hard-coded `rem` offsets. On desktop (`>= 48rem`), publishes
 * `[data-site-header]`'s bottom edge when present so top toasts clear the
 * sticky desktop nav bar.
 */
export function usePinnedHeaderOffset(
	ref: RefObject<HTMLElement | null>,
	options: boolean | PinnedHeaderOffsetOptions = true,
) {
	const enabled =
		typeof options === 'boolean' ? options : (options.enabled ?? true)
	const sticky = typeof options === 'boolean' ? true : (options.sticky ?? true)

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
		const siteHeader = document.querySelector('[data-site-header]')

		function clear() {
			rootStyle.removeProperty(HEIGHT_VAR)
			rootStyle.removeProperty(BOTTOM_VAR)
		}

		function measureDesktop() {
			rootStyle.removeProperty(HEIGHT_VAR)
			const header = document.querySelector('[data-site-header]')
			if (header) {
				const bottom = Math.max(
					0,
					Math.ceil(header.getBoundingClientRect().bottom),
				)
				rootStyle.setProperty(BOTTOM_VAR, `${bottom}px`)
			} else {
				rootStyle.removeProperty(BOTTOM_VAR)
			}
		}

		function measure() {
			if (!media.matches) {
				measureDesktop()
				return
			}
			const rect = el!.getBoundingClientRect()
			const height = rect.height
			let bottom: number
			if (!sticky) {
				bottom = Math.max(0, rect.bottom)
			} else if (window.scrollY > 0) {
				const previousPosition = el!.style.position
				el!.style.position = 'static'
				bottom = el!.getBoundingClientRect().bottom + window.scrollY
				if (previousPosition) el!.style.position = previousPosition
				else el!.style.removeProperty('position')
			} else {
				bottom = rect.bottom
			}
			rootStyle.setProperty(HEIGHT_VAR, `${Math.ceil(height)}px`)
			rootStyle.setProperty(BOTTOM_VAR, `${Math.ceil(bottom)}px`)
		}

		measure()

		let frame = 0
		function scheduleMeasure() {
			if (!frame) {
				frame = requestAnimationFrame(() => {
					frame = 0
					measure()
				})
			}
		}

		const observer =
			typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
		observer?.observe(el)
		if (siteHeader) observer?.observe(siteHeader)

		window.addEventListener('resize', measure)
		if (!sticky) {
			window.addEventListener('scroll', scheduleMeasure, { passive: true })
		}
		media.addEventListener('change', measure)

		return () => {
			if (frame) cancelAnimationFrame(frame)
			observer?.disconnect()
			window.removeEventListener('resize', measure)
			if (!sticky) {
				window.removeEventListener('scroll', scheduleMeasure)
			}
			media.removeEventListener('change', measure)
			if (!media.matches && document.querySelector('[data-site-header]')) {
				measureDesktop()
			} else {
				clear()
			}
		}
	}, [ref, enabled, sticky])
}
