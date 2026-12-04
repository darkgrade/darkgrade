import { search } from '@/lib/search'
import { runSearch } from '@/lib/tools'
import { describe, expect, test } from 'bun:test'

const path = (q: string, at = 0) => search(q)[at]?.url.replace('https://darkgrade.com/docs', '')

describe('what an agent asks search_darkgrade', () => {
    // Each of these led with something else: "what is Slate" with the Slate errors table, "what is PTP" with the
    // PTP/IP page, "install Studio" with Install Slate.
    test.each([
        ['what is slate', '/slate'],
        ['what is Slate?', '/slate'],
        ['what is Studio', '/studio'],
        ['what is the CLI', '/cli'],
        ['what is MCP', '/ai'],
        ['what is PTP', '/slate/getting_started/what-is-ptp'],
        ['what is ptp used for', '/slate/getting_started/what-is-ptp'],
        ['MCP server', '/ai'],
        ['install Studio', '/studio'],
        ['download Studio', '/studio'],
        ['terminal', '/cli'],
    ])('%p leads with the page that says what it is', (query, page) => {
        expect(path(query)).toBe(page)
    })

    // And these already led with the right section; they still do.
    test.each([
        ['0x2019', '/overview/errors#ptp-device-busy-0x2019'],
        ['ptpcamerad', '/overview/errors#could-not-claim-the-usb-device'],
        ['PC Remote', '/overview/errors#sony-camera-not-detected-set-usb-to-pc-remote'],
        ['how do I get Studio', '/overview/faq#how-do-i-get-studio'],
        ['what is Darkgrade', '/overview/faq#what-is-darkgrade'],
        ['gphoto2', '/slate/getting_started/compared'],
        ['tethr', '/slate/getting_started/compared#tethr'],
        ['Smart Shooter', '/studio/compared#smart-shooter'],
    ])('%p still leads with %p', (query, section) => {
        expect(path(query)).toBe(section)
    })

    test('a named page’s hit is its opening: the sentence that defines it, once', () => {
        const slate = search('what is slate')[0]
        expect(slate.title).toBe('Darkgrade Slate')
        expect(slate.content).toStartWith('Slate (@darkgrade/slate) is a TypeScript library')
        expect(slate.content.split('is a TypeScript library').length).toBe(2)
        expect(search('what is PTP')[0].content).toStartWith('PTP, the Picture Transfer Protocol (ISO 15740)')
        expect(runSearch('MCP server').text).toStartWith('Title: MCP quickstart\n')
    })

    test('asking how to install Studio says the download is not public', () => {
        const both = search('install Studio').slice(0, 2)
        expect(both.map(h => h.url.replace('https://darkgrade.com/docs', ''))).toEqual([
            '/studio',
            '/overview/faq#how-do-i-get-studio',
        ])
        for (const hit of both) expect(hit.content).toContain('not public yet')
    })

    test('in a longer question the page its words point to is second, after the best section', () => {
        expect(path('write my own MCP server')).toBe('/ai/server#write-the-server')
        expect(path('write my own MCP server', 1)).toBe('/ai')
        expect(path('how do I change ISO from the terminal')).toBe('/functionality/exposure#iso')
        expect(search('how do I change ISO from the terminal').map(h => h.path)).toContain('/cli/index')
    })

    test('a product’s word inside a longer question does not pull its first page to the top', () => {
        expect(path('slate errors')).toBe('/overview/errors#slate-errors')
        expect(path('is slate on npm')).toBe('/overview/faq#is-slate-on-npm')
    })
})
