import { LIBGPHOTO2_DEFINE, LIBGPHOTO2_REVISION, ptpH } from '@/ptp-notes'
import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'

// The PTP reference says "Also known as `PTP_OC_CANON_EOS_GetEvent` in libgphoto2" and links the line. Each such
// name must be libgphoto2's own, at that line of the pinned ptp.h, for the same code as the entry it sits under.
// The header's constants are vendored in ptp-libgphoto2.json as [name, code, line]; with LIBGPHOTO2_PTP_H set to
// a ptp.h of that revision, the vendored list itself is checked against the file line by line.
const root = join(import.meta.dir, '..')
const vendored = JSON.parse(readFileSync(join(root, 'ptp-libgphoto2.json'), 'utf8')) as {
    revision: string
    names: [name: string, code: number, line: number][]
}
const walk = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory()
            ? walk(join(directory, entry.name))
            : entry.name.endsWith('.mdx')
              ? [join(directory, entry.name)]
              : []
    )
const pages = walk(join(root, 'slate/ptp-reference'))
const KIND: Record<string, string> = { operation: 'OC', response: 'RC', event: 'EC', property: 'DPC' }

describe('libgphoto2 names in the PTP reference', () => {
    test('every alias is in the pinned ptp.h at the linked line, with the code of its entry', () => {
        expect(vendored.revision).toBe(LIBGPHOTO2_REVISION)
        const at = new Map(vendored.names.map(([name, code, line]) => [`${name}@${line}`, code]))
        let aliases = 0
        for (const page of pages.filter(path => /-definitions\.mdx$/.test(path))) {
            const kind = /(operation|response|event|property)-definitions\.mdx$/.exec(page)?.[1]
            let code: number | undefined
            for (const line of readFileSync(page, 'utf8').split('\n')) {
                const heading = /^## .+ \(`(0x[0-9a-f]+)`\)$/.exec(line)
                if (heading) code = Number.parseInt(heading[1]!, 16)
                if (!line.startsWith('**Also known as**')) continue
                const links = [...line.matchAll(/\[`(\w+)`\]\((\S+?)#L(\d+)\) in libgphoto2/g)]
                expect(links.length, `${page}: ${line}`).toBeGreaterThan(0)
                for (const [, name, href, lineNumber] of links) {
                    aliases++
                    const where = `${page}: ${name}`
                    expect(`${href}#L${lineNumber}`, where).toBe(ptpH(Number(lineNumber)))
                    expect(at.get(`${name}@${lineNumber}`), where).toBe(code)
                    // A property Nikon keeps in its operations file is still a property.
                    if (kind && !name!.startsWith('PTP_DPC_'))
                        expect(name!.startsWith(`PTP_${KIND[kind]}_`), where).toBe(true)
                }
            }
        }
        expect(aliases).toBeGreaterThan(300)
    })

    test('the code lookup carries only names an entry links, on the row of the same code', () => {
        const linked = new Set<string>()
        for (const page of pages.filter(path => /-definitions\.mdx$/.test(path)))
            for (const [, name] of readFileSync(page, 'utf8').matchAll(
                /\[`(PTP_\w+)`\]\(https:\/\/github\.com\/gphoto/g
            ))
                linked.add(name!)
        const rows = readFileSync(join(root, 'slate/ptp-reference/code-index.mdx'), 'utf8').split('\n')
        const codes = new Map(vendored.names.map(([name, code]) => [name, code]))
        const named = new Set<string>()
        for (const row of rows) {
            const code = /^\| `(0x[0-9a-f]+)` \|/.exec(row)?.[1]
            if (!code) continue
            for (const [, name] of row.matchAll(/<br \/>`(PTP_\w+)`/g)) {
                named.add(name!)
                expect(linked.has(name!), `${code}: ${name} is linked from no entry`).toBe(true)
                expect(codes.get(name!), `${code}: ${name}`).toBe(Number.parseInt(code, 16))
            }
        }
        // Every name an entry links is on the lookup too (one name can sit on two rows of one code).
        expect(named.size).toBe(linked.size)
    })

    test("Canon's event read is findable by libgphoto2's name beside 0x9116", () => {
        const canon = readFileSync(
            join(root, 'slate/ptp-reference/vendors/canon/canon-operation-definitions.mdx'),
            'utf8'
        )
        const entry = canon.split(/^(?=## )/m).find(section => section.includes('(`0x9116`)'))!
        expect(entry).toContain(`[\`PTP_OC_CANON_EOS_GetEvent\`](${ptpH(428)}) in libgphoto2`)
    })

    // Run with LIBGPHOTO2_PTP_H=<camlibs/ptp2/ptp.h at the pinned revision> to check the vendored list itself.
    const header = process.env.LIBGPHOTO2_PTP_H
    test.skipIf(!header || !existsSync(header ?? ''))('the vendored list is the header, line for line', () => {
        const lines = readFileSync(header!, 'utf8').split('\n')
        const defined = lines.filter(line => LIBGPHOTO2_DEFINE.test(line)).length
        expect(vendored.names.length).toBe(defined)
        for (const [name, code, line] of vendored.names) {
            const match = LIBGPHOTO2_DEFINE.exec(lines[line - 1] ?? '')
            expect(match?.[1], `line ${line}`).toBe(name)
            expect(Number.parseInt(match?.[2] ?? '', 16), name).toBe(code)
        }
    })
})
