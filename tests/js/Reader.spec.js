/**
 * SPDX-FileCopyrightText: 2026 Nextcloud GmbH and Nextcloud contributors
 * SPDX-FileCopyrightText: 2026 Alex DiMarco
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { mount, shallowMount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Reader from '../../src/views/Reader.vue'
import { forgetEverything, recallMessage } from '../../src/memory.js'
import { l10nMocks } from './l10n.js'

const message = {
	accountId: 1,
	mailboxId: 2,
	uid: 42,
	messageId: '<abc@example.com>',
	subject: 'Quarterly numbers',
	from: [{ label: 'Alice', email: 'alice@example.com' }],
	to: [{ label: 'Me', email: 'me@example.com' }, { label: 'Bob', email: 'bob@example.com' }],
	cc: [{ label: 'Carol', email: 'carol@example.com' }, { email: 'support@example.com' }],
	body: '<p>Numbers</p><img src="https://cloud.example/apps/mail/img/1" data-cid="logo@example">',
	hasHtmlBody: true,
	dateInt: 1700000000,
	attachments: [{ id: '2', fileName: 'q.pdf', size: 1024, downloadUrl: 'https://cloud.example/index.php/apps/mail/api/messages/9/attachment/2' }],
	inlineAttachments: [{ id: '3', fileName: 'logo.png', size: 512, cid: 'logo@example' }],
}

vi.mock('../../src/api/mail.js', () => ({
	fetchMessage: vi.fn(),
	setFlags: vi.fn(),
	deleteMessage: vi.fn(),
	htmlBodyUrl: (id) => `/html/${id}`,
	createPinnedTag: vi.fn(),
	setPinned: vi.fn(),
	setJunk: vi.fn(),
	isPinned: (envelope) => !!envelope?.tags?.$pinned,
	PINNED_LABEL: '$pinned',
	PINNED_TAG_NAME: 'Pinned',
}))

vi.mock('../../src/print.js', () => ({
	printMessage: vi.fn(),
	removePrintFrame: vi.fn(),
	safariPrintAddress: vi.fn(),
}))

vi.mock('../../src/safari.js', () => ({
	inIosHomeScreenApp: vi.fn(() => false),
	safariAddress: vi.fn(),
	handToSafari: vi.fn(),
}))

// The message's account; the junk tests give it a junk folder
const accountMock = vi.hoisted(() => ({ trashMailboxId: 3 }))

vi.mock('../../src/store.js', () => ({
	store: {
		accounts: [{
			id: 1,
			emailAddress: 'me@example.com',
			aliases: [{ id: 7, alias: 'support@example.com' }],
		}, {
			id: 2,
			emailAddress: 'other@example.org',
			aliases: [{ id: 8, alias: 'sales@example.org' }],
		}],
		currentEnvelope: null,
		authError: null,
		offline: false,
		printOnOpen: null,
	},
	accountFor: () => accountMock,
	findMailbox: () => ({ databaseId: 2, accountId: 1 }),
}))

describe('mobile Reader reply and forward', () => {
	let wrapper

	beforeEach(async () => {
		forgetEverything()
		const { fetchMessage } = await import('../../src/api/mail.js')
		fetchMessage.mockResolvedValue({ ...message })
		wrapper = shallowMount(Reader, {
			propsData: { messageId: 9 },
			mocks: l10nMocks,
		})
		await wrapper.vm.$nextTick()
		await wrapper.vm.$nextTick()
	})

	it('replies to the sender only', () => {
		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0]).toMatchObject({
			to: [{ label: 'Alice', email: 'alice@example.com' }],
			subject: 'Re: Quarterly numbers',
			inReplyToMessageId: '<abc@example.com>',
		})
		expect(wrapper.emitted('reply')[0][0].cc).toBeUndefined()
	})

	it('replies to all, dropping our own account and alias addresses', () => {
		wrapper.vm.replyAll()

		expect(wrapper.emitted('reply')[0][0]).toMatchObject({
			to: [
				{ label: 'Alice', email: 'alice@example.com' },
				{ label: 'Bob', email: 'bob@example.com' },
			],
			cc: [{ label: 'Carol', email: 'carol@example.com' }],
			subject: 'Re: Quarterly numbers',
		})
	})

	it('renders the reply all and forward buttons', () => {
		const labels = wrapper.findAll('.reader__action').wrappers.map((button) => button.text())

		expect(labels).toContain('Reply all')
		expect(labels).toContain('Forward')
	})

	it('offers reply all only when it reaches more than one person', async () => {
		expect(wrapper.vm.canReplyAll).toBe(true)

		await wrapper.setData({
			message: { ...message, to: [{ label: 'Me', email: 'me@example.com' }], cc: [] },
		})

		expect(wrapper.vm.canReplyAll).toBe(false)
	})

	it('forwards the body with both regular and inline attachments', () => {
		wrapper.vm.forward()

		const payload = wrapper.emitted('forward')[0][0]
		expect(payload.subject).toBe('Fwd: Quarterly numbers')
		expect(payload.to).toEqual([])
		expect(payload.forwardedHtml).toContain('Forwarded message')
		expect(payload.forwardedHtml).toContain('data-cid="logo@example"')
		expect(payload.attachments).toEqual([
			{ type: 'message-attachment', id: '2', mailboxId: 2, uid: 42, fileName: 'q.pdf', size: 1024 },
		])
		expect(payload.inlineAttachments).toEqual([
			{ type: 'message-attachment-inline', id: '3', mailboxId: 2, uid: 42, fileName: 'logo.png', size: 512 },
		])
	})

	it('escapes the forward header instead of injecting markup', async () => {
		await wrapper.setData({
			message: { ...message, subject: '<script>alert(1)</script>' },
		})

		wrapper.vm.forward()

		expect(wrapper.emitted('forward')[0][0].forwardedHtml).toContain('&lt;script&gt;')
	})
})

describe('mobile Reader answers from the address the mail was sent to', () => {
	let wrapper

	async function open(fields) {
		forgetEverything()
		const { fetchMessage } = await import('../../src/api/mail.js')
		fetchMessage.mockResolvedValue({ ...message, ...fields })
		wrapper = shallowMount(Reader, {
			propsData: { messageId: 9 },
			mocks: l10nMocks,
		})
		await wrapper.vm.$nextTick()
		await wrapper.vm.$nextTick()
	}

	it('replies from the alias the mail was sent to', async () => {
		await open({ to: [{ email: 'support@example.com' }], cc: [] })

		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0]).toMatchObject({ accountId: 1, aliasId: 7 })
	})

	it('replies from the account itself when the mail was sent to its main address', async () => {
		// To has the main address first, Cc the alias: the main address wins
		await open({})

		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0].aliasId).toBe(null)
	})

	it('finds the alias in Cc', async () => {
		await open({ to: [{ email: 'bob@example.com' }], cc: [{ email: 'support@example.com' }] })

		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0].aliasId).toBe(7)
	})

	it('matches the alias whatever its letter case', async () => {
		await open({ to: [{ email: 'Support@Example.COM' }], cc: [] })

		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0].aliasId).toBe(7)
	})

	it('never picks an alias of another account', async () => {
		// The mail sits in account 1; sending as account 2's alias through
		// account 1 would be refused or go out from the wrong server
		await open({ to: [{ email: 'sales@example.org' }], cc: [] })

		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0]).toMatchObject({ accountId: 1, aliasId: null })
	})

	it('uses the account itself when none of its addresses is visible (Bcc)', async () => {
		await open({ to: [{ email: 'list@lists.example.net' }], cc: [] })

		wrapper.vm.reply()

		expect(wrapper.emitted('reply')[0][0].aliasId).toBe(null)
	})

	it('replies to all and forwards from the alias too', async () => {
		await open({ to: [{ email: 'support@example.com' }, { email: 'bob@example.com' }], cc: [] })

		wrapper.vm.replyAll()
		wrapper.vm.forward()

		expect(wrapper.emitted('reply')[0][0].aliasId).toBe(7)
		expect(wrapper.emitted('forward')[0][0].aliasId).toBe(7)
	})
})

describe('mobile Reader on a slow or dead connection', () => {
	let api
	let store

	async function mountReader(messageId) {
		const wrapper = shallowMount(Reader, { propsData: { messageId }, mocks: l10nMocks })
		for (let i = 0; i < 4; i++) {
			await Promise.resolve()
		}
		await wrapper.vm.$nextTick()
		return wrapper
	}

	beforeEach(async () => {
		forgetEverything()
		api = await import('../../src/api/mail.js')
		;({ store } = await import('../../src/store.js'))
		api.fetchMessage.mockReset()
		store.offline = false
	})

	it('shows a message opened earlier in the visit at once, before Mail answers', async () => {
		api.fetchMessage.mockResolvedValueOnce({ ...message })
		;(await mountReader(9)).destroy()
		api.fetchMessage.mockReturnValueOnce(new Promise(() => {}))

		const again = shallowMount(Reader, { propsData: { messageId: 9 }, mocks: l10nMocks })

		expect(again.text()).toContain('Quarterly numbers')
		expect(again.text()).not.toContain('Loading')
	})

	it('keeps showing that copy when the connection drops', async () => {
		api.fetchMessage.mockResolvedValueOnce({ ...message })
		;(await mountReader(9)).destroy()
		store.offline = true
		api.fetchMessage.mockRejectedValueOnce({ code: 'ERR_NETWORK' })

		const again = await mountReader(9)

		expect(again.text()).toContain('Quarterly numbers')
		expect(again.vm.error).toBe(null)
	})

	it('says there is no connection and offers to try again', async () => {
		store.offline = true
		api.fetchMessage.mockRejectedValueOnce({ code: 'ERR_NETWORK' })

		const reader = await mountReader(11)

		expect(reader.text()).toContain('No connection to the server, so this message could not be loaded.')
		api.fetchMessage.mockResolvedValueOnce({ ...message })
		await reader.find('.reader__retry').trigger('click')
		for (let i = 0; i < 4; i++) {
			await Promise.resolve()
		}
		await reader.vm.$nextTick()
		expect(reader.text()).toContain('Quarterly numbers')
	})

	it('tries again when the page asks it to', async () => {
		api.fetchMessage.mockResolvedValue({ ...message })
		const reader = await mountReader(9)

		await reader.setProps({ refreshTick: 1 })

		expect(api.fetchMessage).toHaveBeenCalledTimes(2)
	})
})

describe('mobile Reader star', () => {
	let api
	let store

	async function open({ flagged = false, listed = null } = {}) {
		api.fetchMessage.mockResolvedValue({ ...message, flags: { seen: true, flagged } })
		store.currentEnvelope = listed
		const wrapper = shallowMount(Reader, { propsData: { messageId: 9 }, mocks: l10nMocks })
		for (let i = 0; i < 4; i++) {
			await wrapper.vm.$nextTick()
		}
		return wrapper
	}

	function star(wrapper) {
		return wrapper.find('.reader__action--star')
	}

	beforeEach(async () => {
		forgetEverything()
		api = await import('../../src/api/mail.js')
		;({ store } = await import('../../src/store.js'))
		api.setFlags.mockReset()
		api.setFlags.mockResolvedValue(undefined)
	})

	it('shows a starred message as starred, also when opened from a notification', async () => {
		const wrapper = await open({ flagged: true })

		expect(star(wrapper).text()).toBe('★')
		expect(star(wrapper).attributes('aria-pressed')).toBe('true')
		expect(star(wrapper).attributes('aria-label')).toBe('Star')
		expect(star(wrapper).classes()).toContain('reader__action--starred')
	})

	it('stars it in Mail, and the list and the copy kept for this visit follow', async () => {
		const listed = { databaseId: 9, flags: { seen: true, flagged: false } }
		const wrapper = await open({ listed })

		await star(wrapper).trigger('click')
		await wrapper.vm.$nextTick()

		expect(api.setFlags).toHaveBeenCalledWith(9, { flagged: true })
		expect(star(wrapper).text()).toBe('★')
		expect(listed.flags.flagged).toBe(true)
		expect(recallMessage(9).flags.flagged).toBe(true)
	})

	it('never changes the list entry of another message', async () => {
		const other = { databaseId: 4, flags: { seen: true, flagged: false } }
		const wrapper = await open({ listed: other })

		await star(wrapper).trigger('click')

		expect(other.flags.flagged).toBe(false)
	})

	it('puts the star back as it was when Mail does not take it', async () => {
		const wrapper = await open({ flagged: true })
		api.setFlags.mockRejectedValueOnce(new Error('Request failed with status 500'))

		await wrapper.vm.toggleFlagged()

		expect(wrapper.vm.flagged).toBe(true)
		expect(wrapper.vm.flagging).toBe(false)
	})

	it('ignores a second tap while the first is on its way', async () => {
		const wrapper = await open()
		let answer
		api.setFlags.mockReturnValueOnce(new Promise((resolve) => {
			answer = resolve
		}))

		const first = wrapper.vm.toggleFlagged()
		await wrapper.vm.toggleFlagged()
		answer()
		await first

		expect(api.setFlags).toHaveBeenCalledTimes(1)
		expect(wrapper.vm.flagged).toBe(true)
	})
})

describe('mobile Reader junk', () => {
	let api

	async function open() {
		api.fetchMessage.mockResolvedValue({ ...message, flags: { seen: true } })
		const wrapper = shallowMount(Reader, { propsData: { messageId: 9 }, mocks: l10nMocks })
		for (let i = 0; i < 4; i++) {
			await wrapper.vm.$nextTick()
		}
		return wrapper
	}

	function junkButton(wrapper) {
		return wrapper.findAll('.reader__action').filter((button) => /junk/i.test(button.text())).at(0)
	}

	beforeEach(async () => {
		forgetEverything()
		api = await import('../../src/api/mail.js')
		api.setJunk.mockReset()
		api.setJunk.mockResolvedValue(undefined)
		accountMock.junkMailboxId = 5
	})

	it('moves the message to junk, and goes back to the list', async () => {
		const wrapper = await open()

		expect(junkButton(wrapper).text()).toBe('Junk')
		await junkButton(wrapper).trigger('click')
		await wrapper.vm.$nextTick()

		expect(api.setJunk).toHaveBeenCalledWith(9, true)
		expect(wrapper.emitted('deleted')).toHaveLength(1)
	})

	it('in the junk folder, says "Not junk" and moves it back to the inbox', async () => {
		accountMock.junkMailboxId = 2
		const wrapper = await open()

		expect(junkButton(wrapper).text()).toBe('Not junk')
		await junkButton(wrapper).trigger('click')

		expect(api.setJunk).toHaveBeenCalledWith(9, false)
	})

	it('is not offered when the account has no junk folder', async () => {
		delete accountMock.junkMailboxId
		const wrapper = await open()

		expect(wrapper.findAll('.reader__action').filter((button) => /junk/i.test(button.text()))).toHaveLength(0)
	})

	it('stays on the message and says so when the move did not work', async () => {
		api.setJunk.mockRejectedValueOnce(new Error('Request failed with status 500'))
		const wrapper = await open()

		await junkButton(wrapper).trigger('click')
		await wrapper.vm.$nextTick()
		await wrapper.vm.$nextTick()

		expect(wrapper.emitted('deleted')).toBeUndefined()
		expect(wrapper.find('.reader__notice').text()).toBe('Could not move the message to junk.')
		expect(junkButton(wrapper).attributes('disabled')).toBeUndefined()
	})
})

describe('mobile Reader pin', () => {
	let api
	let store

	const PINNED_TAGS = { $pinned: { id: 9, imapLabel: '$pinned', displayName: 'Pinned' } }

	async function open(listed = null) {
		api.fetchMessage.mockResolvedValue({ ...message, flags: { seen: true } })
		store.currentEnvelope = listed
		const wrapper = shallowMount(Reader, { propsData: { messageId: 9 }, mocks: l10nMocks })
		for (let i = 0; i < 4; i++) {
			await wrapper.vm.$nextTick()
		}
		return wrapper
	}

	async function settle(wrapper) {
		for (let i = 0; i < 4; i++) {
			await wrapper.vm.$nextTick()
		}
	}

	function pin(wrapper) {
		return wrapper.find('.reader__action--icon')
	}

	beforeEach(async () => {
		forgetEverything()
		api = await import('../../src/api/mail.js')
		;({ store } = await import('../../src/store.js'))
		store.pinnedTagId = null
		api.createPinnedTag.mockReset()
		api.createPinnedTag.mockResolvedValue({ id: 9, imapLabel: '$pinned', displayName: 'Pinned' })
		api.setPinned.mockReset()
		api.setPinned.mockResolvedValue(undefined)
	})

	it('shows a message pinned in the list as pinned', async () => {
		const wrapper = await open({ databaseId: 9, flags: { seen: true }, tags: PINNED_TAGS })

		expect(pin(wrapper).attributes('aria-pressed')).toBe('true')
		expect(pin(wrapper).attributes('aria-label')).toBe('Pin')
		expect(pin(wrapper).classes()).toContain('reader__action--pinned')
	})

	it('pins: asks Mail for the tag first, then the list follows', async () => {
		const listed = { databaseId: 9, flags: { seen: true }, tags: [] }
		const wrapper = await open(listed)

		await pin(wrapper).trigger('click')
		await settle(wrapper)

		expect(api.setPinned).toHaveBeenCalledWith(9, true)
		const [askedForTag] = api.createPinnedTag.mock.invocationCallOrder
		const [pinned] = api.setPinned.mock.invocationCallOrder
		expect(askedForTag).toBeLessThan(pinned)
		expect(store.pinnedTagId).toBe(9)
		expect(listed.tags.$pinned).toBeTruthy()
		expect(pin(wrapper).attributes('aria-pressed')).toBe('true')
		expect(wrapper.emitted('pinned')).toEqual([[true]])
	})

	it('unpins without asking for the tag, and keeps the message\'s other tags', async () => {
		const listed = { databaseId: 9, flags: { seen: true }, tags: { ...PINNED_TAGS, $label1: { id: 1 } } }
		const wrapper = await open(listed)

		await pin(wrapper).trigger('click')
		await settle(wrapper)

		expect(api.createPinnedTag).not.toHaveBeenCalled()
		expect(api.setPinned).toHaveBeenCalledWith(9, false)
		expect(Object.keys(listed.tags)).toEqual(['$label1'])
		expect(pin(wrapper).attributes('aria-pressed')).toBe('false')
	})

	it('puts the pin back as it was, and says so, when Mail does not take it', async () => {
		api.setPinned.mockRejectedValueOnce(new Error('Request failed with status 403'))
		const wrapper = await open()

		await pin(wrapper).trigger('click')
		await settle(wrapper)

		expect(pin(wrapper).attributes('aria-pressed')).toBe('false')
		expect(wrapper.find('.reader__notice').text()).toBe('Could not pin the message.')
		expect(wrapper.emitted('pinned')).toBeUndefined()
	})

	it('ignores a second tap while the first is on its way', async () => {
		let finish
		api.setPinned.mockReturnValueOnce(new Promise((resolve) => {
			finish = resolve
		}))
		const wrapper = await open()

		await pin(wrapper).trigger('click')
		await settle(wrapper)
		wrapper.vm.togglePinned()
		finish()
		await settle(wrapper)

		expect(api.setPinned).toHaveBeenCalledTimes(1)
		expect(pin(wrapper).attributes('aria-pressed')).toBe('true')
	})

	it('never changes the list entry of another message', async () => {
		const other = { databaseId: 4, flags: { seen: true }, tags: [] }
		const wrapper = await open(other)

		await pin(wrapper).trigger('click')
		await settle(wrapper)

		expect(other.tags).toEqual([])
	})
})

describe('mobile Reader print', () => {
	let printing
	let safari

	async function open(overrides = {}) {
		const api = await import('../../src/api/mail.js')
		api.fetchMessage.mockResolvedValue({ ...message, ...overrides })
		const wrapper = mount(Reader, { propsData: { messageId: 9 }, mocks: l10nMocks })
		await settle(wrapper)
		return wrapper
	}

	async function settle(wrapper) {
		for (let i = 0; i < 4; i++) {
			await wrapper.vm.$nextTick()
		}
	}

	function printButton(wrapper) {
		return wrapper.find('.reader__action--print')
	}

	beforeEach(async () => {
		forgetEverything()
		printing = await import('../../src/print.js')
		printing.printMessage.mockReset()
		printing.printMessage.mockResolvedValue(undefined)
		printing.removePrintFrame.mockReset()
		printing.safariPrintAddress.mockReset()
		printing.safariPrintAddress.mockReturnValue('x-safari-https://cloud.example/apps/mail_mobile/?print=2%2F9')
		safari = await import('../../src/safari.js')
		safari.inIosHomeScreenApp.mockReset()
		safari.inIosHomeScreenApp.mockReturnValue(false)
		safari.handToSafari.mockReset()
		safari.handToSafari.mockResolvedValue(true)
		const { store } = await import('../../src/store.js')
		store.printOnOpen = null
	})

	it('waits for an HTML message\'s frame, then prints the message as shown', async () => {
		const wrapper = await open()
		expect(printButton(wrapper).attributes('aria-label')).toBe('Print')
		expect(printButton(wrapper).attributes('title')).toBe('Print or save as PDF')
		expect(printButton(wrapper).attributes('disabled')).toBeDefined()

		await wrapper.find('iframe').trigger('load')
		expect(printButton(wrapper).attributes('disabled')).toBeUndefined()
		await printButton(wrapper).trigger('click')
		await settle(wrapper)

		expect(printing.printMessage).toHaveBeenCalledTimes(1)
		const [printed, body] = printing.printMessage.mock.calls[0]
		expect(printed).toMatchObject({ subject: 'Quarterly numbers', dateInt: 1700000000 })
		expect(body).toBe(wrapper.find('iframe').element)
	})

	it('prints a plain-text message from the text shown', async () => {
		const wrapper = await open({ hasHtmlBody: false, body: 'Numbers attached' })
		expect(printButton(wrapper).attributes('disabled')).toBeUndefined()

		await printButton(wrapper).trigger('click')
		await settle(wrapper)

		const [, body] = printing.printMessage.mock.calls[0]
		expect(body).toBe(wrapper.find('.reader__plain').element)
		expect(body.textContent).toBe('Numbers attached')
	})

	it('says so when the print screen cannot be opened', async () => {
		printing.printMessage.mockRejectedValueOnce(new Error('print blocked'))
		const wrapper = await open({ hasHtmlBody: false, body: 'Numbers attached' })

		await printButton(wrapper).trigger('click')
		await settle(wrapper)

		expect(wrapper.find('.reader__notice').text()).toBe('Could not print the message.')
		expect(printButton(wrapper).attributes('disabled')).toBeUndefined()
	})

	it('ignores a second tap while the print is being prepared', async () => {
		let finish
		printing.printMessage.mockReturnValueOnce(new Promise((resolve) => {
			finish = resolve
		}))
		const wrapper = await open({ hasHtmlBody: false, body: 'Numbers attached' })

		await printButton(wrapper).trigger('click')
		expect(printButton(wrapper).attributes('disabled')).toBeDefined()
		wrapper.vm.print()
		finish()
		await settle(wrapper)

		expect(printing.printMessage).toHaveBeenCalledTimes(1)
		expect(printButton(wrapper).attributes('disabled')).toBeUndefined()
	})

	it('removes the print frame when the message is left', async () => {
		const wrapper = await open()

		wrapper.destroy()

		expect(printing.removePrintFrame).toHaveBeenCalledTimes(1)
	})

	describe('in the iPhone home-screen app, where iOS ignores printing', () => {
		beforeEach(() => {
			safari.inIosHomeScreenApp.mockReturnValue(true)
		})

		it('hands the message to Safari straight from the tap, and does not print here', async () => {
			const wrapper = await open()
			await wrapper.find('iframe').trigger('load')

			// Nothing may wait first: iOS opens Safari only straight from a tap
			printButton(wrapper).element.click()
			expect(safari.handToSafari).toHaveBeenCalledWith('x-safari-https://cloud.example/apps/mail_mobile/?print=2%2F9')
			await settle(wrapper)

			expect(printing.safariPrintAddress).toHaveBeenCalledWith(window.location.href, 2, 9)
			expect(printing.printMessage).not.toHaveBeenCalled()
			expect(wrapper.find('.reader__notice').exists()).toBe(false)
			expect(printButton(wrapper).attributes('disabled')).toBeUndefined()
		})

		it('says how to print when Safari did not open', async () => {
			safari.handToSafari.mockResolvedValue(false)
			const wrapper = await open({ hasHtmlBody: false, body: 'Numbers attached' })

			await printButton(wrapper).trigger('click')
			await settle(wrapper)

			expect(wrapper.find('.reader__notice').text())
				.toBe('The home-screen app cannot print on iPhone or iPad. Open this message in Safari to print it or save it as a PDF.')
		})

		it('says the same on a server without https, which Safari cannot be handed', async () => {
			printing.safariPrintAddress.mockReturnValue(null)
			const wrapper = await open({ hasHtmlBody: false, body: 'Numbers attached' })

			await printButton(wrapper).trigger('click')
			await settle(wrapper)

			expect(safari.handToSafari).not.toHaveBeenCalled()
			expect(wrapper.find('.reader__notice').text()).toContain('Open this message in Safari')
		})
	})

	describe('opened in Safari to print the message', () => {
		it('prints once the message is shown, and only once', async () => {
			const { store } = await import('../../src/store.js')
			store.printOnOpen = 9
			const wrapper = await open()
			expect(printing.printMessage).not.toHaveBeenCalled()

			await wrapper.find('iframe').trigger('load')
			await settle(wrapper)
			expect(printing.printMessage).toHaveBeenCalledTimes(1)
			expect(printing.printMessage.mock.calls[0][1]).toBe(wrapper.find('iframe').element)
			expect(store.printOnOpen).toBe(null)

			// The frame loading again (a refresh) does not print again
			await wrapper.find('iframe').trigger('load')
			await settle(wrapper)
			expect(printing.printMessage).toHaveBeenCalledTimes(1)
		})

		it('prints a plain-text message as soon as it is shown', async () => {
			const { store } = await import('../../src/store.js')
			store.printOnOpen = 9
			const wrapper = await open({ hasHtmlBody: false, body: 'Numbers attached' })
			await settle(wrapper)

			expect(printing.printMessage).toHaveBeenCalledTimes(1)
			expect(printing.printMessage.mock.calls[0][1]).toBe(wrapper.find('.reader__plain').element)
		})

		it('does not print a different message', async () => {
			const { store } = await import('../../src/store.js')
			store.printOnOpen = 10
			const wrapper = await open()

			await wrapper.find('iframe').trigger('load')
			await settle(wrapper)

			expect(printing.printMessage).not.toHaveBeenCalled()
			expect(store.printOnOpen).toBe(10)
		})
	})
})

describe('mobile Reader attachments', () => {
	const DOWNLOAD = 'https://cloud.example/index.php/apps/mail/api/messages/9/attachment/2'
	let safari

	async function open() {
		const api = await import('../../src/api/mail.js')
		api.fetchMessage.mockResolvedValue({ ...message })
		const wrapper = mount(Reader, { propsData: { messageId: 9 }, mocks: l10nMocks, attachTo: document.body })
		await settle(wrapper)
		return wrapper
	}

	async function settle(wrapper) {
		for (let i = 0; i < 4; i++) {
			await wrapper.vm.$nextTick()
		}
	}

	// Taps the attachment; says whether the link was left to open it.
	// jsdom cannot open a link, so the tap is stopped after the reader saw it.
	function tap(wrapper) {
		const link = wrapper.find('.reader__attachment').element
		let leftToLink
		const after = (event) => {
			leftToLink = !event.defaultPrevented
			event.preventDefault()
		}
		window.addEventListener('click', after)
		link.click()
		window.removeEventListener('click', after)
		return leftToLink
	}

	beforeEach(async () => {
		forgetEverything()
		safari = await import('../../src/safari.js')
		safari.inIosHomeScreenApp.mockReset()
		safari.inIosHomeScreenApp.mockReturnValue(false)
		safari.safariAddress.mockReset()
		safari.safariAddress.mockReturnValue(`x-safari-https://${DOWNLOAD.slice('https://'.length)}`)
		safari.handToSafari.mockReset()
		safari.handToSafari.mockResolvedValue(true)
	})

	it('links each attachment to Mail\'s download', async () => {
		const wrapper = await open()

		const link = wrapper.find('.reader__attachment')
		expect(link.attributes('href')).toBe(DOWNLOAD)
		expect(link.text()).toContain('q.pdf')
		wrapper.destroy()
	})

	it('lets the link open the attachment outside the iPhone home-screen app', async () => {
		const wrapper = await open()

		expect(tap(wrapper)).toBe(true)

		expect(safari.handToSafari).not.toHaveBeenCalled()
		wrapper.destroy()
	})

	describe('in the iPhone home-screen app, which cannot download a file', () => {
		beforeEach(() => {
			safari.inIosHomeScreenApp.mockReturnValue(true)
		})

		it('hands the attachment to Safari straight from the tap', async () => {
			const wrapper = await open()

			// Nothing may wait first: iOS opens Safari only straight from a tap
			expect(tap(wrapper)).toBe(false)
			expect(safari.safariAddress).toHaveBeenCalledWith(DOWNLOAD)
			expect(safari.handToSafari).toHaveBeenCalledWith('x-safari-https://cloud.example/index.php/apps/mail/api/messages/9/attachment/2')
			await settle(wrapper)

			expect(wrapper.find('.reader__notice').exists()).toBe(false)
			wrapper.destroy()
		})

		it('says how to open it when Safari did not open', async () => {
			safari.handToSafari.mockResolvedValue(false)
			const wrapper = await open()

			tap(wrapper)
			await settle(wrapper)

			expect(wrapper.find('.reader__notice').text())
				.toBe('The home-screen app cannot open attachments on iPhone or iPad. Open this message in Safari to open or save them.')
			wrapper.destroy()
		})

		it('says the same on a server without https, which Safari cannot be handed', async () => {
			safari.safariAddress.mockReturnValue(null)
			const wrapper = await open()

			tap(wrapper)
			await settle(wrapper)

			expect(safari.handToSafari).not.toHaveBeenCalled()
			expect(wrapper.find('.reader__notice').text()).toContain('Open this message in Safari')
			wrapper.destroy()
		})
	})
})
