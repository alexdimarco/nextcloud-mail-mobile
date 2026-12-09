/**
 * SPDX-FileCopyrightText: 2026 Alex DiMarco
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handToSafari, inIosHomeScreenApp, safariAddress } from '../../src/safari.js'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15'

describe('handing an address to Safari from the iPhone home-screen app', () => {
	it('knows the iPhone or iPad home-screen app, and nothing else', () => {
		expect(inIosHomeScreenApp({ userAgent: IPHONE, standalone: true })).toBe(true)
		// An iPad says it is a Mac with a touch screen
		expect(inIosHomeScreenApp({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5, standalone: true })).toBe(true)

		// Safari itself
		expect(inIosHomeScreenApp({ userAgent: IPHONE, standalone: false })).toBe(false)
		// Android's home-screen app, and a Mac
		expect(inIosHomeScreenApp({ userAgent: ANDROID })).toBe(false)
		expect(inIosHomeScreenApp({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0, standalone: true })).toBe(false)
	})

	it('gives Safari the whole address but the part after "#"', () => {
		expect(safariAddress('https://cloud.example/index.php/apps/mail/api/messages/9/attachment/2'))
			.toBe('x-safari-https://cloud.example/index.php/apps/mail/api/messages/9/attachment/2')
		expect(safariAddress('https://cloud.example:8443/apps/mail_mobile/?print=2%2F9#/msg/2/9'))
			.toBe('x-safari-https://cloud.example:8443/apps/mail_mobile/?print=2%2F9')
	})

	it('reads a relative address against this page', () => {
		expect(safariAddress('/index.php/apps/mail/api/messages/9/attachment/2', 'https://cloud.example/apps/mail_mobile/#/msg/2/9'))
			.toBe('x-safari-https://cloud.example/index.php/apps/mail/api/messages/9/attachment/2')
	})

	it('has no Safari address for plain http', () => {
		expect(safariAddress('http://cloud.example/index.php/apps/mail/api/messages/9/attachment/2')).toBe(null)
		expect(safariAddress('/apps/mail_mobile/', 'http://cloud.example/')).toBe(null)
	})

	describe('handing the address over', () => {
		let visibility
		function setVisibility(value) {
			visibility = value
			document.dispatchEvent(new Event('visibilitychange'))
		}

		beforeEach(() => {
			vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility ?? 'visible')
		})

		afterEach(() => {
			visibility = undefined
			vi.useRealTimers()
			vi.restoreAllMocks()
		})

		it('opens the address at once, and is done when Safari takes over', async () => {
			const open = vi.fn()
			const handed = handToSafari('x-safari-https://cloud.example/', { open, wait: 60_000 })

			expect(open).toHaveBeenCalledWith('x-safari-https://cloud.example/')
			setVisibility('hidden')

			await expect(handed).resolves.toBe(true)
		})

		it('says so when the page is still in front after the wait', async () => {
			vi.useFakeTimers()
			const handed = handToSafari('x-safari-https://cloud.example/', { open: vi.fn(), wait: 2500 })

			vi.advanceTimersByTime(2500)

			await expect(handed).resolves.toBe(false)
		})
	})
})
