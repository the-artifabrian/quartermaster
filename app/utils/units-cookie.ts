import * as cookie from 'cookie'

/** Cookie holding the cook's preferred unit display (imperial vs metric). */
export const useMetricCookieName = 'qm_use_metric'

export function parseUseMetricCookie(cookieHeader: string | null): boolean {
	if (!cookieHeader) return false
	return cookie.parseCookie(cookieHeader)[useMetricCookieName] === '1'
}

export function serializeUseMetricCookie(useMetric: boolean): string {
	return cookie.stringifySetCookie({
		name: useMetricCookieName,
		value: useMetric ? '1' : '0',
		path: '/',
		maxAge: 31536000,
		sameSite: 'lax',
	})
}

export function writeUseMetricCookie(useMetric: boolean): void {
	if (typeof document === 'undefined') return
	document.cookie = serializeUseMetricCookie(useMetric)
}
