/**
 * The favicons in every size and format search engines and browsers read, from the one source mark
 * (public/darkgrade_favicon_dark.svg): Google lists ICO and PNG but not SVG for the search-result icon, and
 * iOS reads only a PNG apple-touch-icon. Writes the same set into darkgrade.com's public folder and the docs'
 * assets, so both hosts serve stable URLs. Run `bun run favicons` after changing the mark.
 */
import { Resvg } from '@resvg/resvg-js'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '../public/darkgrade_favicon_dark.svg'), 'utf8')
const OUT = [join(here, '../public'), join(here, '../../docs/assets/favicons')]

const png = (size: number) => new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng()

/** An .ico of PNG images (Vista and later read PNG entries): a 6-byte header, a 16-byte entry per image, then the images. */
function ico(sizes: number[]) {
    const images = sizes.map(png)
    const header = Buffer.alloc(6 + 16 * images.length)
    header.writeUInt16LE(0, 0)
    header.writeUInt16LE(1, 2)
    header.writeUInt16LE(images.length, 4)
    let offset = header.length
    images.forEach((image, i) => {
        const at = 6 + 16 * i
        header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], at)
        header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], at + 1)
        header.writeUInt16LE(1, at + 4)
        header.writeUInt16LE(32, at + 6)
        header.writeUInt32LE(image.length, at + 8)
        header.writeUInt32LE(offset, at + 12)
        offset += image.length
    })
    return Buffer.concat([header, ...images])
}

const files: Record<string, Buffer> = {
    'favicon.ico': ico([16, 32, 48]),
    'favicon-16x16.png': png(16),
    'favicon-32x32.png': png(32),
    'favicon-48x48.png': png(48),
    'favicon-96x96.png': png(96),
    'apple-touch-icon.png': png(180),
    'android-chrome-192x192.png': png(192),
    'android-chrome-512x512.png': png(512),
}

for (const dir of OUT) {
    mkdirSync(dir, { recursive: true })
    for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data)
}
console.log(`favicons: ${Object.keys(files).length} files into ${OUT.length} folders`)
