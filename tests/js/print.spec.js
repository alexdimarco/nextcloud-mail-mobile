/**
 * SPDX-FileCopyrightText: 2026 Alex DiMarco
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	buildHeader,
	copyHtmlMessage,
	formatRecipients,
	handToSafari,
	PRINT_FRAME_ID,
	printIsIgnored,
	printMessage,
	printRequest,
	removePrintFrame,
	safariPrintAddress,
	waitForImages,
} from '../../src/print.js'

const message = {
	subject: 'Quarterly numbers',
	from: [{ label: 'Alice', email: 'alice@example.com' }],
	to: [{ label: 'Me', email: 'me@example.com' }, { email: 'bob@example.com' }],
	cc: [],
	dateInt: 1700000000,
}

// A reading frame as the reader shows it: Mail's sanitized page, with the
// reader's shrink-to-fit on its body
function readingFrame(html) {
	const frame = document.createElement('iframe')
	document.body.appendChild(frame)
	const doc = frame.contentDocument
	doc.open()
	doc.write(html)
	doc.close()
	return frame
}

// Start a print and catch its frame before it prints. The frame is made
// before printMessage waits for anything, so it is there at once.
function startPrint(body, { fail = false } = {}) {
	const done = printMessage(message, body)
	const frame = document.getElementById(PRINT_FRAME_ID)
	const print = vi.fn(() => {
		if (fail) {
			throw new Error('print blocked')
		}
	})
	frame.contentWindow.print = print
	// jsdom has no window focus
	frame.contentWindow.focus = vi.fn()
	return { done, frame, print }
}

afterEach(() => {
	removePrintFrame()
	document.body.innerHTML = ''
	vi.useRealTimers()
})

describe('print header', () => {
	function lines(header) {
		return [...header.querySelectorAll('.print-header__line')].map((line) => line.textContent)
	}

	it('names the subject, sender, recipients and date, and leaves out empty lines', () => {
		const header = buildHeader(document, message)

		expect(header.querySelector('.print-header__subject').textContent).toBe('Quarterly numbers')
		expect(lines(header)).toEqual([
			'From: Alice <alice@example.com>',
			'To: Me <me@example.com>, bob@example.com',
			`Date: ${new Date(1700000000 * 1000).toLocaleString()}`,
		])
	})

	it('adds Cc and Bcc when the message has them', () => {
		const header = buildHeader(document, {
			...message,
			cc: [{ label: 'Carol', email: 'carol@example.com' }],
			bcc: [{ email: 'boss@example.com' }],
		})

		expect(lines(header)).toContain('Cc: Carol <carol@example.com>')
		expect(lines(header)).toContain('Bcc: boss@example.com')
	})

	it('puts a crafted subject and name in as text, never as HTML', () => {
		const header = buildHeader(document, {
			...message,
			subject: '<img src=x onerror="alert(1)">',
			from: [{ label: '<b>IT</b> & Co', email: 'it@example.com' }],
		})

		expect(header.querySelector('img')).toBeNull()
		expect(header.querySelector('b')).toBeNull()
		expect(header.querySelector('.print-header__subject').textContent).toBe('<img src=x onerror="alert(1)">')
		expect(lines(header)[0]).toBe('From: <b>IT</b> & Co <it@example.com>')
	})

	it('says when there is no subject', () => {
		const header = buildHeader(document, { ...message, subject: '  ' })

		expect(header.querySelector('.print-header__subject').textContent).toBe('(No subject)')
	})

	it('shows an address alone when there is no other name for it', () => {
		expect(formatRecipients([
			{ label: 'bob@example.com', email: 'bob@example.com' },
			{ email: 'carol@example.com' },
			{ label: 'Dan', email: 'dan@example.com' },
		])).toBe('bob@example.com, carol@example.com, Dan <dan@example.com>')
		expect(formatRecipients(undefined)).toBe('')
	})
})

describe('print copy of an HTML message', () => {
	const page = '<!DOCTYPE html><html><head>'
		+ '<base href="https://cloud.example/apps/mail/api/messages/9/html">'
		+ '<meta http-equiv="refresh" content="0; url=https://elsewhere.example/">'
		+ '<style>body { color: red }</style><script>window.ran = true</script></head>'
		+ '<body style="zoom: 0.5; margin: 4px"><p>Numbers</p>'
		+ '<img src="../../../proxy?src=logo" srcset="a.png 1x, b.png 2x"><a href="/apps/files/">Files</a></body></html>'

	function source() {
		return new DOMParser().parseFromString(page, 'text/html')
	}

	it('keeps the message and its own styles, without scripts, base or meta', () => {
		const copy = copyHtmlMessage(source())

		expect(copy.tagName).toBe('HTML')
		expect(copy.querySelector('p').textContent).toBe('Numbers')
		expect(copy.querySelector('style').textContent).toContain('color: red')
		expect(copy.querySelector('script, base, meta')).toBeNull()
	})

	it('drops the reader\'s shrink-to-fit, so a wide email does not print small', () => {
		const body = copyHtmlMessage(source()).querySelector('body')

		expect(body.style.zoom).toBe('')
		expect(body.style.margin).toBe('4px')
	})

	it('makes relative addresses full, since the copy loses the message\'s base', () => {
		const copy = copyHtmlMessage(source())

		expect(copy.querySelector('img').getAttribute('src')).toBe('https://cloud.example/apps/mail/proxy?src=logo')
		expect(copy.querySelector('img').getAttribute('srcset'))
			.toBe('https://cloud.example/apps/mail/api/messages/9/a.png 1x, https://cloud.example/apps/mail/api/messages/9/b.png 2x')
		expect(copy.querySelector('a').getAttribute('href')).toBe('https://cloud.example/apps/files/')
	})

	it('never changes the message the reader shows', () => {
		const shown = source()

		copyHtmlMessage(shown)

		expect(shown.body.style.zoom).toBe('0.5')
		expect(shown.querySelector('script')).not.toBeNull()
	})
})

describe('printing a message', () => {
	const html = '<!DOCTYPE html><html><head><style>.big { font-size: 40px }</style></head>'
		+ '<body style="zoom: 0.5"><p class="big">Numbers</p></body></html>'

	it('prints a page of its own, in a frame where scripts cannot run', async () => {
		const { done, frame, print } = startPrint(readingFrame(html))
		await done

		const sandbox = frame.getAttribute('sandbox')
		expect(sandbox).toBe('allow-same-origin allow-modals')
		expect(sandbox).not.toContain('allow-scripts')
		expect(frame.getAttribute('aria-hidden')).toBe('true')
		expect(print).toHaveBeenCalledTimes(1)
		expect(frame.contentDocument.compatMode).toBe('CSS1Compat')
		expect(frame.contentDocument.title).toBe('Quarterly numbers')
	})

	it('puts the header first, and the message in a shadow root where its styles stay', async () => {
		const { done, frame } = startPrint(readingFrame(html))
		await done

		const doc = frame.contentDocument
		const [header, body] = doc.body.children
		expect(header.className).toBe('print-header')
		expect(header.querySelector('.print-header__subject').textContent).toBe('Quarterly numbers')
		expect(doc.querySelector('.big')).toBeNull()
		expect(body.shadowRoot.querySelector('.big').textContent).toBe('Numbers')
		expect(body.shadowRoot.querySelector('style').textContent).toContain('font-size: 40px')
		expect(body.shadowRoot.querySelector('body').style.zoom).toBe('')
	})

	it('prints plain text as the text and links shown', async () => {
		const shown = document.createElement('div')
		shown.className = 'reader__plain'
		shown.append('Hi <b>there</b>\n\nSee ', Object.assign(document.createElement('a'), { href: 'https://example.com/' }), '.')
		document.body.appendChild(shown)

		const { done, frame } = startPrint(shown)
		await done

		const text = frame.contentDocument.querySelector('.print-text')
		expect(text.textContent).toBe('Hi <b>there</b>\n\nSee .')
		expect(text.querySelector('b')).toBeNull()
		expect(text.querySelector('a').getAttribute('href')).toBe('https://example.com/')
	})

	it('removes the frame once the print screen closes', async () => {
		const { done, frame } = startPrint(readingFrame(html))
		await done
		expect(document.getElementById(PRINT_FRAME_ID)).toBe(frame)

		frame.contentWindow.dispatchEvent(new Event('afterprint'))

		expect(document.getElementById(PRINT_FRAME_ID)).toBeNull()
	})

	it('keeps the frame while the print screen is open, however long', async () => {
		vi.useFakeTimers()
		const { done, frame } = startPrint(readingFrame(html))
		await done

		vi.advanceTimersByTime(10 * 60 * 1000)

		expect(document.getElementById(PRINT_FRAME_ID)).toBe(frame)
	})

	it('replaces the frame of an earlier print', async () => {
		const first = startPrint(readingFrame(html))
		await first.done
		const second = startPrint(readingFrame(html))
		await second.done

		expect(document.querySelectorAll(`#${PRINT_FRAME_ID}`)).toHaveLength(1)
		expect(first.frame.isConnected).toBe(false)
	})

	it('removes the frame and rejects when the print screen cannot be opened', async () => {
		const { done } = startPrint(readingFrame(html), { fail: true })

		await expect(done).rejects.toThrow('print blocked')
		expect(document.getElementById(PRINT_FRAME_ID)).toBeNull()
	})
})

describe('waiting for images before printing', () => {
	function pendingImage(root) {
		const image = document.createElement('img')
		Object.defineProperty(image, 'complete', { value: false })
		root.appendChild(image)
		return image
	}

	it('is done at once when every image is there', async () => {
		await expect(waitForImages(document.createElement('div'))).resolves.toBe(true)
	})

	it('waits for images, also inside the message\'s shadow root', async () => {
		const root = document.createElement('div')
		const host = document.createElement('div')
		root.appendChild(host)
		const shadow = host.attachShadow({ mode: 'open' })
		const inside = pendingImage(shadow)
		const outside = pendingImage(root)

		let settled = false
		const waiting = waitForImages(root).then((value) => {
			settled = true
			return value
		})
		outside.dispatchEvent(new Event('load'))
		await Promise.resolve()
		expect(settled).toBe(false)

		inside.dispatchEvent(new Event('error'))
		await expect(waiting).resolves.toBe(true)
	})

	it('prints without an image whose server never answers', async () => {
		vi.useFakeTimers()
		const root = document.createElement('div')
		pendingImage(root)

		const waiting = waitForImages(root, 10_000)
		vi.advanceTimersByTime(10_000)

		await expect(waiting).resolves.toBe(false)
	})
})

describe('printing from the iPhone home-screen app', () => {
	const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
	const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
	const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15'

	let visibility
	function setVisibility(value) {
		visibility = value
		document.dispatchEvent(new Event('visibilitychange'))
	}

	afterEach(() => {
		visibility = undefined
	})

	it('knows print() does nothing only in the iPhone or iPad home-screen app', () => {
		expect(printIsIgnored({ userAgent: IPHONE, standalone: true })).toBe(true)
		// An iPad says it is a Mac with a touch screen
		expect(printIsIgnored({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5, standalone: true })).toBe(true)

		// Safari itself prints
		expect(printIsIgnored({ userAgent: IPHONE, standalone: false })).toBe(false)
		// Android's home-screen app and a Mac print
		expect(printIsIgnored({ userAgent: ANDROID })).toBe(false)
		expect(printIsIgnored({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0, standalone: true })).toBe(false)
	})

	it('gives Safari this page\'s address with the message to print, and nothing else from it', () => {
		const address = safariPrintAddress('https://cloud.example/index.php/apps/mail_mobile/?_r=123#/msg/2/9', 2, 9)

		expect(address).toBe('x-safari-https://cloud.example/index.php/apps/mail_mobile/?print=2%2F9')
		expect(safariPrintAddress('https://cloud.example:8443/apps/mail_mobile/', 2, 9))
			.toBe('x-safari-https://cloud.example:8443/apps/mail_mobile/?print=2%2F9')
	})

	it('has no Safari address for a page on plain http', () => {
		expect(safariPrintAddress('http://cloud.example/apps/mail_mobile/', 2, 9)).toBe(null)
	})

	it('reads the message to print from the address Safari opens, and only that', () => {
		const opened = safariPrintAddress('https://cloud.example/apps/mail_mobile/', 2, 9).replace('x-safari-https://', 'https://')

		expect(printRequest(opened)).toEqual({ mailboxId: 2, messageId: 9 })
		expect(printRequest('https://cloud.example/apps/mail_mobile/')).toBe(null)
		expect(printRequest('https://cloud.example/apps/mail_mobile/?print=2/9/1')).toBe(null)
		expect(printRequest('https://cloud.example/apps/mail_mobile/?print=two/9')).toBe(null)
		expect(printRequest('https://cloud.example/apps/mail_mobile/#/msg/2/9?print=2/9')).toBe(null)
		expect(printRequest('not an address')).toBe(null)
	})

	describe('handing the address to Safari', () => {
		beforeEach(() => {
			vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility ?? 'visible')
		})

		afterEach(() => {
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
