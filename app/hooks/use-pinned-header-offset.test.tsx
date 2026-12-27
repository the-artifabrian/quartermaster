/**
 * @vitest-environment jsdom
 */
import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { usePinnedHeaderOffset } from './use-pinned-header-offset.ts'

type MediaListener = () => void
type ResizeCallback = (entries: ResizeObserverEntry[]) => void

let matchesPhone = true
let mediaListeners = new Set<MediaListener>()
let resizeCallbacks: ResizeCallback[] = []
let observedElements: Element[] = []
let disconnectSpy = vi.fn()

function mockMatchMedia(initialMatches: boolean) {
	matchesPhone = initialMatches
	mediaListeners = new Set()
	Object.defineProperty(window, 'matchMedia', {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => ({
			get matches() {
				return query === '(width < 48rem)' ? matchesPhone : false
			},
			media: query,
			onchange: null,
			addEventListener: (_type: string, listener: MediaListener) => {
				mediaListeners.add(listener)
			},
			removeEventListener: (_type: string, listener: MediaListener) => {
				mediaListeners.delete(listener)
			},
			addListener: (listener: MediaListener) => mediaListeners.add(listener),
			removeListener: (listener: MediaListener) =>
				mediaListeners.delete(listener),
			dispatchEvent: () => true,
		})),
	})
}

function setPhoneMatch(next: boolean) {
	matchesPhone = next
	for (const listener of mediaListeners) listener()
}

function triggerResizeObserver() {
	for (const cb of resizeCallbacks) cb([])
}

function TestHeader({
	enabled = true,
	showHeader = true,
	sticky = true,
}: {
	enabled?: boolean
	showHeader?: boolean
	sticky?: boolean
}) {
	const ref = useRef<HTMLDivElement>(null)
	usePinnedHeaderOffset(ref, sticky ? enabled : { enabled, sticky })
	return showHeader ? <div ref={ref} data-testid="pinned" /> : null
}

function mockRect(el: HTMLElement, rect: Partial<DOMRect>) {
	el.getBoundingClientRect = () =>
		({
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 390,
			width: 390,
			height: 0,
			bottom: 0,
			toJSON: () => ({}),
			...rect,
		}) as DOMRect
}

beforeEach(() => {
	resizeCallbacks = []
	observedElements = []
	disconnectSpy = vi.fn()
	mockMatchMedia(true)
	Object.defineProperty(window, 'scrollY', {
		writable: true,
		configurable: true,
		value: 0,
	})
	globalThis.ResizeObserver = class {
		cb: ResizeCallback
		constructor(cb: ResizeCallback) {
			this.cb = cb
			resizeCallbacks.push(cb)
		}
		observe(el: Element) {
			observedElements.push(el)
		}
		unobserve() {}
		disconnect() {
			disconnectSpy()
		}
	} as unknown as typeof ResizeObserver
})

afterEach(() => {
	document.documentElement.style.removeProperty('--pinned-header-height')
	document.documentElement.style.removeProperty('--pinned-header-bottom')
	document.body.innerHTML = ''
	vi.restoreAllMocks()
})

test('measures height and bottom at scrollY 0 and rounds up', () => {
	const { getByTestId } = render(<TestHeader showHeader />)
	const el = getByTestId('pinned')
	mockRect(el, { height: 83.2, bottom: 128.4 })

	act(() => {
		window.dispatchEvent(new Event('resize'))
	})

	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('84px')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('129px')
})

test('measures resting bottom using position static when scrolled and restores inline style', () => {
	const { getByTestId } = render(<TestHeader showHeader />)
	const el = getByTestId('pinned')
	el.style.position = 'sticky'
	Object.defineProperty(window, 'scrollY', {
		writable: true,
		configurable: true,
		value: 300,
	})

	const seenPositions: string[] = []
	el.getBoundingClientRect = () => {
		seenPositions.push(el.style.position)
		if (el.style.position === 'static') {
			return {
				x: 0,
				y: -150,
				top: -150,
				left: 0,
				right: 390,
				width: 390,
				height: 80,
				bottom: -70,
				toJSON: () => ({}),
			} as DOMRect
		}
		return {
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 390,
			width: 390,
			height: 80,
			bottom: 80,
			toJSON: () => ({}),
		} as DOMRect
	}

	act(() => {
		window.dispatchEvent(new Event('resize'))
	})

	expect(seenPositions).toContain('static')
	expect(el.style.position).toBe('sticky')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('80px')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('230px')
})

test('removes inline position if none existed when measuring while scrolled', () => {
	const { getByTestId } = render(<TestHeader showHeader />)
	const el = getByTestId('pinned')
	Object.defineProperty(window, 'scrollY', {
		writable: true,
		configurable: true,
		value: 100,
	})
	mockRect(el, { height: 60, bottom: 50 })

	act(() => {
		window.dispatchEvent(new Event('resize'))
	})

	expect(el.style.position).toBe('')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('150px')
})

test('observes pinned element and site header, updating when ResizeObserver fires', () => {
	const siteHeader = document.createElement('header')
	siteHeader.setAttribute('data-site-header', '')
	document.body.appendChild(siteHeader)

	const { getByTestId } = render(<TestHeader showHeader />)
	const el = getByTestId('pinned')
	expect(observedElements).toContain(el)
	expect(observedElements).toContain(siteHeader)

	mockRect(el, { height: 136, bottom: 180 })
	act(() => {
		triggerResizeObserver()
	})

	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('136px')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('180px')
})

test('clears properties when switching to wide viewport and restores on phone', () => {
	const { getByTestId } = render(<TestHeader showHeader />)
	const el = getByTestId('pinned')
	mockRect(el, { height: 90, bottom: 110 })

	act(() => {
		window.dispatchEvent(new Event('resize'))
	})
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('90px')

	act(() => {
		setPhoneMatch(false)
	})
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('')

	act(() => {
		setPhoneMatch(true)
	})
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('90px')
})

test('clears properties and disconnects when disabled or unmounted', () => {
	const { getByTestId, rerender, unmount } = render(
		<TestHeader enabled showHeader />,
	)
	const el = getByTestId('pinned')
	mockRect(el, { height: 70, bottom: 100 })

	act(() => {
		window.dispatchEvent(new Event('resize'))
	})
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('70px')

	rerender(<TestHeader enabled={false} showHeader />)
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('')
	expect(disconnectSpy).toHaveBeenCalled()

	rerender(<TestHeader enabled showHeader />)
	act(() => {
		window.dispatchEvent(new Event('resize'))
	})
	unmount()
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('')
})

test('no-ops cleanly when matchMedia or ResizeObserver is unavailable', () => {
	const originalMatchMedia = window.matchMedia
	const originalResizeObserver = globalThis.ResizeObserver
	// @ts-expect-error testing missing API
	window.matchMedia = undefined
	// @ts-expect-error testing missing API
	globalThis.ResizeObserver = undefined

	expect(() => render(<TestHeader showHeader />)).not.toThrow()
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('')

	window.matchMedia = originalMatchMedia
	globalThis.ResizeObserver = originalResizeObserver
})

test('tracks visible bottom clamped to 0 on scroll when sticky is false', () => {
	const { getByTestId } = render(<TestHeader showHeader sticky={false} />)
	const el = getByTestId('pinned')

	Object.defineProperty(window, 'scrollY', {
		writable: true,
		configurable: true,
		value: 20,
	})
	mockRect(el, { height: 60, bottom: 40 })
	act(() => {
		window.dispatchEvent(new Event('scroll'))
	})
	return new Promise<void>((resolve) => {
		requestAnimationFrame(() => {
			expect(
				document.documentElement.style.getPropertyValue(
					'--pinned-header-bottom',
				),
			).toBe('40px')

			mockRect(el, { height: 60, bottom: -120 })
			act(() => {
				window.dispatchEvent(new Event('scroll'))
			})
			requestAnimationFrame(() => {
				expect(
					document.documentElement.style.getPropertyValue(
						'--pinned-header-bottom',
					),
				).toBe('0px')
				resolve()
			})
		})
	})
})

test('on desktop (>= 48rem) sets --pinned-header-bottom from [data-site-header] when present', () => {
	mockMatchMedia(false)
	const siteHeader = document.createElement('header')
	siteHeader.setAttribute('data-site-header', '')
	mockRect(siteHeader, { height: 64, bottom: 64 })
	document.body.appendChild(siteHeader)

	render(<TestHeader showHeader />)
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-height'),
	).toBe('')
	expect(
		document.documentElement.style.getPropertyValue('--pinned-header-bottom'),
	).toBe('64px')
})
