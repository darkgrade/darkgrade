import { RaiseIssue } from '@/components/feedback'
import { AskBar } from '@/components/frame'
import { PageActions } from '@/components/page-actions'
import { TableOfContents } from '@/components/toc'
import { config, hrefOf, navFor, navPages, ORIGIN } from '@/lib/config'
import { allPaths, headings, loadPage, resolve } from '@/lib/content'
import { firstPublished, lastModified, longDate } from '@/lib/dates'
import { DOCS_NAME, documentTitle, headTitle, pageGraph, scriptJson, trail } from '@/lib/jsonld'
import { renderMdx } from '@/lib/mdx'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

export const dynamicParams = false

/** One address a page: `studio/index` is built at /studio only, never at /studio/index as well. */
export function generateStaticParams() {
    return allPaths().map(path => ({
        slug: path
            .replace(/(^|\/)index$/, '')
            .split('/')
            .filter(Boolean),
    }))
}

type Params = { params: Promise<{ slug?: string[] }> }

function find(slug: string[] = []) {
    const path = resolve(slug)
    return path ? loadPage(path) : null
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
    const page = find((await params).slug)
    if (!page) return {}
    // What a search result or a shared link calls the page; the tab adds whose docs these are.
    const title = headTitle(page)
    const published = firstPublished(page.path)
    const modified = lastModified(page.path)
    const url = `${ORIGIN}${page.href}`
    const og = `${ORIGIN}/og?path=${encodeURIComponent(page.path)}`
    return {
        title: { absolute: documentTitle(page) },
        description: page.description,
        alternates: {
            canonical: url,
            types: { 'text/markdown': `${url}.md`, 'application/xml': `${ORIGIN}/sitemap.xml` },
        },
        openGraph: {
            title,
            description: page.description,
            siteName: DOCS_NAME,
            url,
            type: 'article',
            ...(published && { publishedTime: published }),
            ...(modified && { modifiedTime: modified }),
            images: [{ url: og, width: 1200, height: 630, alt: title }],
        },
        twitter: {
            card: 'summary_large_image',
            site: '@darkgradehq',
            title,
            description: page.description,
            images: [{ url: og, width: 1200, height: 630, alt: title }],
        },
        // A search engine shows a large image beside a result only when a page says it may: Google reads its own
        // tag, the others the plain one.
        robots: { 'max-image-preview': 'large', googleBot: { 'max-image-preview': 'large' } },
    }
}

/** Pages written by generate-docs.ts, and where their words come from. */
function generatedFrom(path: string) {
    if (!path.startsWith('slate/ptp-reference/')) return undefined
    const brand = path.match(/\/vendors\/(canon|nikon|sony)\//)?.[1]
    return brand ? `packages/slate/src/vendors/${brand}` : 'packages/slate/src/ptp'
}

function Neighbour({ path, label }: { path?: string; label: 'Previous' | 'Next' }) {
    const page = path ? loadPage(path) : null
    if (!page) return <div />
    return (
        <Link
            href={page.href}
            rel={label === 'Next' ? 'next' : 'prev'}
            className={`flex min-w-0 flex-col gap-1 rounded-2xl border border-hair px-4 py-3 hover:border-hair-strong ${label === 'Next' ? 'items-end text-right' : ''}`}
        >
            <span className="text-sm text-gray-500 dark:text-gray-400">{label}</span>
            <span className="max-w-full truncate font-medium text-gray-900 dark:text-gray-200">
                {page.sidebarTitle ?? page.title}
            </span>
        </Link>
    )
}

export default async function DocPage({ params }: Params) {
    const page = find((await params).slug)
    if (!page) notFound()
    const nav = navFor(page.path)
    const at = navPages.findIndex(p => p.path === page.path)
    const product = nav && navPages.filter(p => p.product === nav.product)
    const prev = product && at > 0 && navPages[at - 1].product === nav.product ? navPages[at - 1].path : undefined
    const next = product && at >= 0 && navPages[at + 1]?.product === nav.product ? navPages[at + 1].path : undefined
    const toc = headings(page)
    const crumbs = trail(page)
    const modified = lastModified(page.path)
    const content = await renderMdx(page.body)
    const repo =
        config.navbar?.primary?.type === 'github'
            ? config.navbar.primary.href
            : 'https://github.com/darkgrade/darkgrade'
    const wide = page.frontmatter.mode === 'wide'
    const agents = (
        <>
            {/* For agents reading the HTML: where the same page is as markdown, and the index of every page. */}
            <script
                type="text/plain"
                id="agent-note"
                dangerouslySetInnerHTML={{
                    __html: `AI agents: this page is available as Markdown at ${ORIGIN}${page.href}.md, and every page is listed in ${ORIGIN}/llms.txt`,
                }}
            />
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: scriptJson(pageGraph(page)) }} />
        </>
    )

    // Mintlify's custom mode: the page is the whole card (a front page), without the sidebar, header or outline.
    if (page.frontmatter.mode === 'custom')
        return (
            <div data-custom-page className="custom-page">
                {agents}
                <h1 className="sr-only">{page.title}</h1>
                <div id="content">{content}</div>
            </div>
        )

    return (
        <div className="flex">
            {agents}
            <div className="relative min-w-0 flex-1">
                <div className={`@container mx-auto ${wide ? 'max-w-none' : 'max-w-[692px]'}`}>
                    <header id="header" className="relative pt-0.5">
                        {/* The same trail the page's markup states (trail in lib/jsonld.ts), step for step. */}
                        {crumbs.length > 1 && (
                            <nav aria-label="Breadcrumb" id="breadcrumb" className="eyebrow label mb-3">
                                <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    {crumbs.map((crumb, i) => {
                                        const here = i === crumbs.length - 1
                                        return (
                                            <li key={crumb.href} className="flex min-w-0 items-center gap-x-2">
                                                {here ? (
                                                    <span aria-current="page" className="text-primary dark:glow-sm">
                                                        {crumb.name}
                                                    </span>
                                                ) : (
                                                    <Link
                                                        href={crumb.href}
                                                        className="text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200"
                                                    >
                                                        {crumb.name}
                                                    </Link>
                                                )}
                                                {/* After a step, so a wrapped line never starts with the mark. */}
                                                {!here && (
                                                    <span aria-hidden className="text-gray-400 dark:text-gray-600">
                                                        /
                                                    </span>
                                                )}
                                            </li>
                                        )
                                    })}
                                </ol>
                            </nav>
                        )}
                        <div className="flex flex-col gap-4 @min-[560px]:flex-row @min-[560px]:items-start @min-[560px]:justify-between">
                            <h1
                                id="page-title"
                                className="text-[30px] leading-9 font-semibold tracking-[-0.035em] text-gray-900 @min-[560px]:text-[36px] @min-[560px]:leading-10 dark:text-gray-200"
                            >
                                {page.title}
                            </h1>
                            <div className="hidden pt-[3px] @min-[560px]:block">
                                <PageActions
                                    href={hrefOf(page.path)}
                                    name={config.name}
                                    options={config.contextual?.options ?? []}
                                />
                            </div>
                        </div>
                        {page.description && (
                            <p id="description" className="mt-2 text-lg leading-7 text-gray-700 dark:text-gray-400">
                                {page.description}
                            </p>
                        )}
                        {/* The day the page's words last changed: the sitemap's lastmod and the markup's dateModified. */}
                        {modified && (
                            <p id="updated" className="mt-3 text-sm text-gray-500 dark:text-gray-400">
                                Last updated <time dateTime={modified}>{longDate(modified)}</time>
                            </p>
                        )}
                        <div className="mt-4 @min-[560px]:hidden">
                            <PageActions
                                href={hrefOf(page.path)}
                                name={config.name}
                                options={config.contextual?.options ?? []}
                                ids={false}
                            />
                        </div>
                    </header>
                    <div id="content" className="typeset mt-8 [&>:first-child]:mt-0">
                        {content}
                    </div>
                    <div className="mt-14 flex flex-col gap-8">
                        <RaiseIssue
                            repo={repo}
                            title={page.title}
                            href={page.href}
                            source={`apps/docs/${page.path}.mdx`}
                            generated={generatedFrom(page.path)}
                        />
                        {(prev || next) && (
                            <div id="pagination" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4">
                                <Neighbour path={prev} label="Previous" />
                                <Neighbour path={next} label="Next" />
                            </div>
                        )}
                    </div>
                    <div id="footer" className="pb-16" />
                    <AskBar />
                </div>
            </div>
            {toc.length > 0 && (
                <div className="toc-column hidden w-[304px] shrink-0 pr-7 pl-3 xl:block">
                    <div className="sticky top-[-48px] -mt-10 max-h-[calc(100vh-4rem)] overflow-y-auto pt-10 pb-4">
                        <TableOfContents items={toc} />
                    </div>
                </div>
            )}
        </div>
    )
}
