/**
 * SPDX-FileCopyrightText: 2026 Nextcloud GmbH and Nextcloud contributors
 * SPDX-FileCopyrightText: 2026 Alex DiMarco
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Print one message, or save it as a PDF from the phone's print screen.
//
// Adapted from the Nextcloud Mail app's src/util/printMessage.ts and the
// print code in its src/components/Thread.vue (Mail's main branch, commit
// 3780c80, 12 Nov 2026).
//
// The message is copied into a page of its own, in a hidden frame, and only
// that page is printed. Printing the phone page itself would not work: the
// message is shown in a frame, and a frame prints as one box that is cut off
// at the end of the first page.

import { translate as t } from '@nextcloud/l10n'
import { AS_TEXT } from './l10nText.js'

// Known to the tests
export const PRINT_FRAME_ID = 'mail-mobile-print-frame'
// No scripts, as in the reading frame. allow-same-origin lets this page
// fill the frame; allow-modals lets the frame open the print screen.
export const PRINT_FRAME_SANDBOX = 'allow-same-origin allow-modals'
// How long to wait for the message's images before printing without them
export const IMAGE_WAIT_MS = 10_000

// iPhone and iPad ignore print() in a web app opened from the home-screen
// icon: no print screen, no error. Safari prints, so the app hands the
// message to Safari instead. "x-safari-https://" is how a page asks iOS to
// open an address in Safari. Apple does not document it; it is reported to
// work on iOS 15, 17 and later, not on iOS 16, and there is none for http.
const SAFARI_PREFIX = 'x-safari-https://'
// The start-up parameter that opens a message and prints it, as
// "?print=<folder>/<message>". A query rather than the part after "#",
// so it survives Nextcloud's sign-in page if Safari is not signed in.
export const PRINT_PARAM = 'print'
// How long to wait for Safari to take over before saying it did not
export const SAFARI_WAIT_MS = 2500

const PAGE_MARGIN = '15mm'

// Off the screen rather than hidden: a frame that is not shown has no
// layout, and browsers print it blank. A4 minus the margins, so the copy
// is roughly page-shaped until the print screen lays it out for its paper.
const STAGING_STYLE = 'position: fixed; top: 0; inset-inline-start: -9999px;'
	+ ` width: calc(210mm - 2 * ${PAGE_MARGIN}); height: 297mm; border: 0;`

// Black on white whatever the phone's theme: a dark theme's light text
// would print on white paper
const DOCUMENT_STYLE = `
	@page { margin: ${PAGE_MARGIN}; }
	html { color: #000; background: #fff; }
	body { margin: 0; font-family: sans-serif; color: #000; }
	.print-header { margin: 0 0 16px; break-inside: avoid; break-after: avoid; }
	.print-header__subject { margin: 0 0 8px; font-size: 18px; font-weight: bold; }
	.print-header__line { margin: 0; font-size: 13px; line-height: 1.4; }
	.print-header__label { font-weight: bold; }
	.print-body { display: block; color: #000; }
	.print-text { white-space: pre-wrap; word-break: break-word; font-size: 14px; }
`

/**
 * @return {string} what a message without a subject is called
 */
function noSubject() {
	return t('mail_mobile', '(No subject)', {}, AS_TEXT)
}

// Attributes holding one address, and the one holding a list of them
const URL_ATTRIBUTES = ['src', 'href', 'poster', 'background']
const SRCSET = 'srcset'

/**
 * People as "Name <address>", or the address alone when there is no other
 * name, joined with commas.
 *
 * @param {Array<{label?: string, email: string}>} [recipients] the people
 * @return {string} the text for one header line
 */
export function formatRecipients(recipients) {
	return (recipients ?? [])
		.map(({ label, email }) => (label && label !== email ? `${label} <${email}>` : email))
		.join(', ')
}

/**
 * The header printed above the message: subject, From, To, Cc, Bcc and
 * date. Empty lines are left out. Every value goes in as text, never as
 * HTML, so a crafted subject or name prints as the characters it is.
 *
 * @param {Document} doc the print document
 * @param {object} message Mail's message: subject, from, to, cc, bcc, dateInt
 * @return {HTMLElement} the header
 */
export function buildHeader(doc, message) {
	const header = doc.createElement('div')
	header.className = 'print-header'

	const subject = doc.createElement('div')
	subject.className = 'print-header__subject'
	subject.textContent = message.subject?.trim() ? message.subject : noSubject()
	header.appendChild(subject)

	const addLine = (label, value) => {
		if (!value) {
			return
		}
		const line = doc.createElement('div')
		line.className = 'print-header__line'
		const name = doc.createElement('span')
		name.className = 'print-header__label'
		name.textContent = `${label} `
		line.append(name, doc.createTextNode(value))
		header.appendChild(line)
	}
	addLine(t('mail_mobile', 'From:', {}, AS_TEXT), formatRecipients(message.from))
	addLine(t('mail_mobile', 'To:', {}, AS_TEXT), formatRecipients(message.to))
	addLine(t('mail_mobile', 'Cc:', {}, AS_TEXT), formatRecipients(message.cc))
	addLine(t('mail_mobile', 'Bcc:', {}, AS_TEXT), formatRecipients(message.bcc))
	addLine(t('mail_mobile', 'Date:', {}, AS_TEXT), message.dateInt ? new Date(message.dateInt * 1000).toLocaleString() : '')

	return header
}

/**
 * @param {string} value an attribute's value
 * @param {string} base the address it is relative to
 * @return {string} the full address, or the value as it was if it is none
 */
function resolveUrl(value, base) {
	try {
		return new URL(value, base).href
	} catch {
		return value
	}
}

/**
 * A copy of an HTML message as the reading frame shows it, ready for the
 * print document.
 *
 * The whole <html> element is kept, so the email's own "html" and "body"
 * styles still apply. Scripts are removed, as are <base> (its addresses
 * are made full here instead), <meta> (nothing in it is needed once the
 * page is read, and it could ask for a reload) and the shrink-to-fit the
 * reader puts on wide emails, which would print them small.
 *
 * @param {Document} source the reading frame's document
 * @return {HTMLElement} the copy
 */
export function copyHtmlMessage(source) {
	const html = source.documentElement.cloneNode(true)
	html.querySelectorAll('script, base, meta').forEach((node) => node.remove())
	html.querySelector('body')?.style.removeProperty('zoom')

	const base = source.baseURI
	html.querySelectorAll([...URL_ATTRIBUTES, SRCSET].map((name) => `[${name}]`).join(', ')).forEach((node) => {
		for (const name of URL_ATTRIBUTES) {
			const value = node.getAttribute(name)
			if (value) {
				node.setAttribute(name, resolveUrl(value, base))
			}
		}
		const srcset = node.getAttribute(SRCSET)
		if (srcset) {
			node.setAttribute(SRCSET, srcset.split(',').map((candidate) => {
				const [url, ...sizes] = candidate.trim().split(/\s+/)
				return url ? [resolveUrl(url, base), ...sizes].join(' ') : candidate
			}).join(', '))
		}
	})
	return html
}

/**
 * Put the message body into the print document. An HTML message goes into
 * a shadow root: its CSS stays inside it and cannot restyle the header,
 * while its content still flows across pages (a frame would not).
 *
 * @param {HTMLElement} parent where the body goes, in the print document
 * @param {Element} body the reading frame (HTML mail) or the shown plain text
 */
function appendBody(parent, body) {
	const doc = parent.ownerDocument
	if (body.tagName === 'IFRAME') {
		const host = doc.createElement('div')
		host.className = 'print-body'
		parent.appendChild(host)
		host.attachShadow({ mode: 'open' }).appendChild(doc.importNode(copyHtmlMessage(body.contentDocument), true))
		return
	}
	// Plain text was built from text nodes and links: copied as it is
	const text = doc.importNode(body, true)
	text.className = 'print-body print-text'
	parent.appendChild(text)
}

/**
 * Every <img> below a root, inside shadow roots too
 *
 * @param {ParentNode} root where to look
 * @return {HTMLImageElement[]} the images
 */
function collectImages(root) {
	const images = [...root.querySelectorAll('img')]
	for (const element of root.querySelectorAll('*')) {
		if (element.shadowRoot) {
			images.push(...collectImages(element.shadowRoot))
		}
	}
	return images
}

/**
 * Wait until the images have loaded or failed: printing at once can leave
 * them blank. An image whose server never answers does not hold the print
 * back for longer than the time limit.
 *
 * @param {ParentNode} root where the images are
 * @param {number} limit how long to wait, in milliseconds
 * @return {Promise<boolean>} whether every image was done in time
 */
export async function waitForImages(root, limit = IMAGE_WAIT_MS) {
	const pending = collectImages(root).filter((image) => !image.complete)
	if (pending.length === 0) {
		return true
	}
	let timer
	const expired = new Promise((resolve) => {
		timer = setTimeout(() => resolve(false), limit)
	})
	const done = Promise.all(pending.map((image) => new Promise((resolve) => {
		image.addEventListener('load', resolve, { once: true })
		image.addEventListener('error', resolve, { once: true })
	}))).then(() => true)
	const settled = await Promise.race([done, expired])
	clearTimeout(timer)
	return settled
}

/**
 * Whether print() does nothing here: in a web app opened from the
 * home-screen icon of an iPhone or iPad. An iPad says it is a Mac, with a
 * touch screen.
 *
 * @param {Navigator} [nav] the browser's navigator
 * @return {boolean} true in the iPhone or iPad home-screen app
 */
export function printIsIgnored(nav = window.navigator) {
	const ios = /iPad|iPhone|iPod/.test(nav.userAgent)
		|| (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
	return ios && nav.standalone === true
}

/**
 * The address that opens this page in Safari on one message, to print it.
 *
 * @param {string} href this page's address
 * @param {number} mailboxId the message's folder
 * @param {number} messageId the message
 * @return {string|null} the address, or null when the page is not on https
 */
export function safariPrintAddress(href, mailboxId, messageId) {
	const url = new URL(href)
	if (url.protocol !== 'https:') {
		return null
	}
	const search = new URLSearchParams({ [PRINT_PARAM]: `${mailboxId}/${messageId}` })
	return `${SAFARI_PREFIX}${url.host}${url.pathname}?${search}`
}

/**
 * The message a page was opened to print, from safariPrintAddress()
 *
 * @param {string} href the page's address
 * @return {{mailboxId: number, messageId: number}|null} the message, or null
 */
export function printRequest(href) {
	let url
	try {
		url = new URL(href)
	} catch {
		return null
	}
	const match = /^(\d+)\/(\d+)$/.exec(url.searchParams.get(PRINT_PARAM) ?? '')
	return match ? { mailboxId: Number(match[1]), messageId: Number(match[2]) } : null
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
 * @param {string} address from safariPrintAddress()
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

/**
 * Remove the print frame, if there is one. Done when the print screen
 * closes, before the next print, and when the message is left.
 */
export function removePrintFrame() {
	document.getElementById(PRINT_FRAME_ID)?.remove()
}

/**
 * Open the phone's print screen for one message: a header, then the body
 * as it is shown. From there it can be printed or saved as a PDF.
 *
 * The frame stays until the print screen closes ("afterprint"). It is not
 * removed after a time limit: on a phone the print screen can stay open for
 * a while, and taking the frame away while it is printed empties the PDF.
 *
 * @param {object} message Mail's message: subject, from, to, cc, bcc, dateInt
 * @param {Element} body the reading frame (HTML mail) or the shown plain text
 * @return {Promise<void>} once the print screen was asked for; rejects when it could not be
 */
export async function printMessage(message, body) {
	removePrintFrame()

	const frame = document.createElement('iframe')
	frame.id = PRINT_FRAME_ID
	frame.setAttribute('sandbox', PRINT_FRAME_SANDBOX)
	// Off the screen but still on the page: kept from screen readers
	frame.setAttribute('aria-hidden', 'true')
	frame.setAttribute('tabindex', '-1')
	frame.style.cssText = STAGING_STYLE
	document.body.appendChild(frame)

	try {
		const doc = frame.contentDocument
		// The doctype keeps the page out of the browsers' old "quirks" layout
		doc.open()
		doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>')
		doc.close()
		// Offered as the PDF's file name
		doc.title = message.subject?.trim() || noSubject()

		const style = doc.createElement('style')
		style.textContent = DOCUMENT_STYLE
		doc.head.appendChild(style)

		doc.body.appendChild(buildHeader(doc, message))
		appendBody(doc.body, body)

		await waitForImages(doc)

		const view = frame.contentWindow
		view.addEventListener('afterprint', () => frame.remove(), { once: true })
		// Firefox prints the window that has the focus
		view.focus()
		view.print()
	} catch (error) {
		frame.remove()
		throw error
	}
}
