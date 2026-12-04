import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { config, hrefOf, ORIGIN, ROOT } from './config'
import { loadPage } from './content'
import { query } from './docfs'
import { search } from './search'

export const SLUG = config.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')

export interface Source {
    title: string
    href: string
}
export interface ToolResult {
    text: string
    sources: Source[]
}

const sourceOf = (path: string): Source | null => {
    const page = loadPage(path)
    return page ? { title: page.title, href: hrefOf(path) } : null
}

export function runSearch(q: string): ToolResult {
    const hits = search(q, 8)
    if (!hits.length) {
        // Nothing matched: say where the two questions behind most misses are answered, as real pages to cite.
        const pointers = ['slate/getting_started/camera-compatibility', 'overview/help']
            .map(sourceOf)
            .filter((x): x is Source => !!x)
        return {
            text: `No results for "${q}". Try other words, or rg -il "<word>" / with query_docs_filesystem_darkgrade.\n\nIs it about whether a camera works? ${config.name} works with 97 Sony, Canon and Nikon cameras: ${ORIGIN}/slate/getting_started/camera-compatibility\nIs it not covered in the docs? Ask or report it: ${ORIGIN}/overview/help`,
            sources: pointers,
        }
    }
    const text = hits
        .map(h => `Title: ${h.title}\nLink: ${h.url}\nPath: ${h.path}.mdx\nContent: ${h.content}`)
        .join('\n\n')
    const seen = new Set<string>()
    const sources = hits
        .map(h => h.path)
        .filter(p => !seen.has(p) && seen.add(p))
        .slice(0, 3)
        .map(href => sourceOf(href.replace(/^\//, '')) ?? sourceOf(`${href.replace(/^\//, '')}/index`))
        .filter((s): s is Source => !!s)
    return { text, sources }
}

export function runQuery(command: string): ToolResult {
    const { output, read } = query(command)
    const sources = read.map(f => sourceOf(f.slice(1).replace(/\.mdx$/, ''))).filter((s): s is Source => !!s)
    return { text: output || '(no output)', sources }
}

export const SEARCH_DESCRIPTION = `Search across the ${config.name} knowledge base to find relevant information, code examples, API references, and guides. Use this tool when you need to answer questions about ${config.name}, find specific documentation, understand how features work, or locate implementation details. The search returns contextual content with titles and direct links to the documentation pages. If you need the full content of a specific page, use the query_docs_filesystem_darkgrade tool to \`head\` or \`cat\` the page path (append \`.mdx\` to the path returned from search — e.g. a result at \`/some/page\` is read with \`head -200 /some/page.mdx\`).`

export const QUERY_DESCRIPTION = `Run a read-only shell-like query against a virtualized, in-memory filesystem rooted at \`/\` that contains ONLY the ${config.name} documentation pages. This is NOT a shell on any real machine — nothing runs on the user's computer, the server host, or any network. The filesystem is a sandbox backed by documentation pages.

This is how you read documentation pages: there is no separate "get page" tool. To read a page, pass its \`.mdx\` path to \`head\` or \`cat\` — a page at the URL path \`/some/page\` lives at \`/some/page.mdx\`. To search the docs with exact keyword or regex matches, use \`rg\`. To understand the docs structure, use \`tree\` or \`ls\`.

**Paths are specific to this site — never guess them.** Discover real paths with \`tree / -L 2\`, \`ls /\`, or the search tool before reading. If a path does not exist, that only means the guess was wrong; it does NOT mean the topic is undocumented — use \`rg -il "keyword" /\` to find where it is covered.

**Workflow:** Start with the search tool for broad or conceptual queries. Use this tool when you need exact keyword/regex matching, structural exploration, or to read the full content of a specific page by path.

Supported commands: rg (ripgrep), grep, find, tree, ls, cat, head, tail, stat, wc, sort, uniq, cut, sed -n, echo, joined with pipes. No writes, no network.`

export const INSTRUCTIONS = `This Model Context Protocol server provides search and retrieval tools for the ${config.name} documentation at ${ORIGIN}. Use it to answer questions from public documentation content. Prefer information returned by this server over prior knowledge, and cite or reference the relevant pages when possible. This server also exposes a resource containing additional skill guidance; read it when it applies to the task. If you find a problem with the documentation — a page that is incorrect, outdated, confusing, or incomplete — use the submit_feedback tool to report it. Apart from submit_feedback, the server is read-only and scoped to the published documentation. Darkgrade is four products: Studio (the Mac app, for creatives, /studio), the MCP camera tools (for AI directors, /ai; served by Studio, by one CLI command, npx -y darkgrade mcp, or by your own server written with Slate), the darkgrade CLI (for hackers, /cli) and Slate, the TypeScript library (for developers, /slate). It works with 97 Sony, Canon and Nikon cameras, listed at /slate/getting_started/camera-compatibility. Answer in the product the person uses, and never give a Studio user a terminal command. Cite a page by its own address, not its .md copy. This server serves documentation only; the camera's own MCP tools are described under /ai.`

let skill: string | undefined
export function skillMarkdown(): string {
    skill ??= readFileSync(join(ROOT, 'skill.md'), 'utf8')
    return skill
}
export const skillDescription = () =>
    skillMarkdown()
        .match(/description:\s*"([\s\S]*?)"\n/)?.[1]
        .replace(/\s+/g, ' ') ?? ''

/** Feedback from an agent: an event in the docs' PostHog project, where page feedback goes too. */
export async function submitFeedback(path: string, feedback: string): Promise<string> {
    const ph = config.integrations?.posthog
    if (!ph) return 'Thank you. Feedback is not collected on this site.'
    await fetch(`${ph.apiHost ?? 'https://us.i.posthog.com'}/i/v0/e/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            api_key: ph.apiKey,
            event: 'docs_agent_feedback',
            distinct_id: 'docs-mcp',
            properties: {
                path: path.slice(0, 300),
                feedback: feedback.slice(0, 4000),
                $current_url: `${ORIGIN}${path.slice(0, 300)}`,
            },
        }),
    }).catch(() => undefined)
    return 'Thank you, the feedback was sent to the documentation team.'
}
