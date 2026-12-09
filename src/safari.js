/**
 * SPDX-FileCopyrightText: 2026 Alex DiMarco
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Hand an address over to Safari from the iPhone or iPad home-screen app.
//
// A web app opened from the home-screen icon cannot do everything Safari
// can. iOS ignores print() there, and a file download does nothing or gets
// stuck on an "Open in" screen. Safari does both, so the app hands the
// address to Safari, which keeps its own sign-in to Nextcloud.
//
// "x-safari-https://" is how a page asks iOS to open an address in Safari.
// Apple does not document it. It is reported to work on iOS 15, 17 and
// later, not on iOS 16, and there is none for http.

const SAFARI_PREFIX = 'x-safari-https://'
// How long to wait for Safari to take over before saying it did not
export const SAFARI_WAIT_MS = 2500

/**
 * Whether this page is the web app opened from the home-screen icon of an
 * iPhone or iPad. An iPad says it is a Mac, with a touch screen.
 *
 * @param {Navigator} [nav] the browser's navigator
 * @return {boolean} true in the iPhone or iPad home-screen app
 */
export function inIosHomeScreenApp(nav = window.navigator) {
	const ios = /iPad|iPhone|iPod/.test(nav.userAgent)
		|| (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
	return ios && nav.standalone === true
}

/**
 * The address that opens an https address in Safari. The part after "#"
 * is left out: it is this page's own and would not survive the sign-in.
 *
 * @param {string} address an address, absolute or relative to base
 * @param {string} [base] the address a relative one is read against
 * @return {string|null} the Safari address, or null when not on https
 */
export function safariAddress(address, base = window.location.href) {
	const url = new URL(address, base)
	if (url.protocol !== 'https:') {
		return null
	}
	return `${SAFARI_PREFIX}${url.host}${url.pathname}${url.search}`
}

/**
 * @param {string} address where this page goes; iOS gives an
 *     "x-safari-https://" address to Safari and this page stays
 */
function openAddress(address) {
	window.location.href = address
}

/**
 * Ask iOS to open an address in Safari. It must be called straight from
 * the tap. When Safari takes over, this page goes to the background.
 *
 * @param {string} address from safariAddress()
 * @param {object} [options] for the tests
 * @param {(address: string) => void} [options.open] how the address is opened
 * @param {number} [options.wait] how long to wait for Safari, in milliseconds
 * @return {Promise<boolean>} whether this page went to the background in time
 */
export function handToSafari(address, { open = openAddress, wait = SAFARI_WAIT_MS } = {}) {
	return new Promise((resolve) => {
		const hidden = () => document.visibilityState === 'hidden'
		// Ends the wait: stops listening and the timer
		const done = new AbortController()
		const finish = (left) => {
			done.abort()
			resolve(left)
		}
		document.addEventListener('visibilitychange', () => {
			if (hidden()) {
				finish(true)
			}
		}, { signal: done.signal })
		const timer = setTimeout(() => finish(hidden()), wait)
		done.signal.addEventListener('abort', () => clearTimeout(timer))
		open(address)
	})
}
