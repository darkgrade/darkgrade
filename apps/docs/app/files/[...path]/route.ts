import { ROOT } from '@/lib/config'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'

// Images and other files that sit beside the pages (`/assets/logo.svg`), served from where they are, as Mintlify does.
const TYPES: Record<string, string> = {
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.pdf': 'application/pdf',
    '.woff2': 'font/woff2',
}
const HIDDEN = ['node_modules', '.next', '.vercel', '.git', 'app', 'lib', 'components', 'tests']

export async function GET(_: Request, { params }: { params: Promise<{ path: string[] }> }) {
    const rel = normalize((await params).path.join('/'))
    const type = TYPES[extname(rel).toLowerCase()]
    const first = rel.split(sep)[0]
    if (!type || rel.startsWith('..') || HIDDEN.includes(first) || first.startsWith('.'))
        return new Response('Not found', { status: 404 })
    const file = join(ROOT, rel)
    try {
        if (!(await stat(file)).isFile()) throw new Error()
        return new Response(new Uint8Array(await readFile(file)), {
            headers: {
                'content-type': type,
                'cache-control': 'public, max-age=3600, s-maxage=31536000, stale-while-revalidate=86400',
            },
        })
    } catch {
        return new Response('Not found', { status: 404 })
    }
}
