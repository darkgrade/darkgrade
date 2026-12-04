// scripts/indexnow.ts against fixture sitemaps, with a stand-in for the network: nothing here reaches IndexNow.
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { changed, parse } from '../scripts/indexnow'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, 'fixtures')
const CHANGED = ['https://darkgrade.com', 'https://darkgrade.com/studio', 'https://darkgrade.com/docs/cli/mcp']

function run(env: Record<string, string>, ...extra: string[]) {
    const folder = mkdtempSync(join(tmpdir(), 'indexnow-'))
    const state = join(folder, 'state.json')
    const log = join(folder, 'network.jsonl')
    if (!extra.includes('--first')) copyFileSync(join(FIXTURES, 'indexnow-previous.json'), state)
    const { INDEXNOW: _off, ...inherited } = process.env
    const result = spawnSync(
        'bun',
        [
            '--preload',
            join(FIXTURES, 'network.ts'),
            join(HERE, '..', 'scripts', 'indexnow.ts'),
            '--sitemap',
            join(FIXTURES, 'sitemap-main.xml'),
            '--sitemap',
            join(FIXTURES, 'sitemap-docs.xml'),
            '--state',
            state,
            ...extra.filter(argument => argument !== '--first'),
        ],
        { env: { ...inherited, ...env, NETWORK_LOG: log } }
    )
    return {
        code: result.status,
        lines: result.stdout.toString().trim().split('\n'),
        requests: existsSync(log)
            ? readFileSync(log, 'utf8')
                  .trim()
                  .split('\n')
                  .map(line => JSON.parse(line))
            : [],
        state: existsSync(state) ? (JSON.parse(readFileSync(state, 'utf8')) as Record<string, string>) : undefined,
    }
}

test('a page is reported when it is new or its date moved, never when it has no date and was already known', () => {
    const now = parse(readFileSync(join(FIXTURES, 'sitemap-main.xml'), 'utf8'))
    expect(now['https://darkgrade.com/studio']).toBe('')
    expect(changed(JSON.parse(readFileSync(join(FIXTURES, 'indexnow-previous.json'), 'utf8')), now)).toEqual(
        CHANGED.slice(0, 2)
    )
})

test('switched off, it prints only the added and changed pages and makes no request', () => {
    const { code, lines, requests, state } = run({})
    expect(code).toBe(0)
    expect(lines.slice(0, -1)).toEqual(CHANGED)
    expect(lines.at(-1)).toContain('nothing sent')
    expect(requests).toEqual([])
    expect(state).toEqual(JSON.parse(readFileSync(join(FIXTURES, 'indexnow-previous.json'), 'utf8')))
})

test('switched on, it posts those pages once with the key and records the sitemaps', () => {
    const { code, requests, state } = run({ INDEXNOW: '1' })
    expect(code).toBe(0)
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://api.indexnow.org/indexnow')
    const body = JSON.parse(requests[0].body)
    expect(body.urlList).toEqual(CHANGED)
    expect(body.host).toBe('darkgrade.com')
    expect(existsSync(join(HERE, '..', 'public', `${body.key}.txt`))).toBe(true)
    expect(readFileSync(join(HERE, '..', 'public', `${body.key}.txt`), 'utf8')).toBe(body.key)
    expect(body.keyLocation).toBe(`https://darkgrade.com/${body.key}.txt`)
    expect(state?.['https://darkgrade.com']).toBe('2026-12-04T00:23:52.000Z')
    expect(state?.['https://darkgrade.com/blog']).toBeUndefined()
})

test('a first run records the pages and submits none', () => {
    const { code, requests, state } = run({ INDEXNOW: '1' }, '--first')
    expect(code).toBe(0)
    expect(requests).toEqual([])
    expect(Object.keys(state ?? {})).toHaveLength(7)
})
