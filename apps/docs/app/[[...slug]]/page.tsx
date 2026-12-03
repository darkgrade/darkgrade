import { RaiseIssue } from '@/components/feedback'
import { AskBar } from '@/components/frame'
import { PageActions } from '@/components/page-actions'
import { TableOfContents } from '@/components/toc'
import { BASE_PATH, config, hrefOf, navFor, navPages, ORIGIN } from '@/lib/config'
import { allPaths, headings, loadPage, resolve } from '@/lib/content'
import { renderMdx } from '@/lib/mdx'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

export const dynamicParams = false

export function generateStaticParams() {
    return allPaths().flatMap(path => {
        const slug = path.split('/')
        return path.endsWith('/index') ? [{ slug }, { slug: slug.slice(0, -1) }] : [{ slug }]
    })
}

type Params = { params: Promise<{ slug?: string[] }> }

function find(slug: string[] = []) {
    const path = resolve(slug)
    return path ? loadPage(path) : null
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
    const page = find((await params).slug)
    if (!page) return {}
    const title = `${page.title} - ${config.name}`
    const division = navFor(page.path)?.groups.at(-1)
    const og = `${BASE_PATH}/og?${new URLSearchParams({ title: page.title, ...(division && { division }), ...(page.description && { description: page.description }) }).toString()}`
    return {
        title,
        description: page.description,
        alternates: { canonical: `${ORIGIN}${page.href}`, types: { 'text/markdown': `${ORIGIN}${page.href}.md` } },
        openGraph: {
            title,
            description: page.description,
            siteName: config.name,
            url: `${ORIGIN}${page.href}`,
            type: 'website',
            images: [{ url: og, width: 1200, height: 630 }],
        },
        twitter: { card: 'summary_large_image', title, description: page.description, images: [og] },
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
            className={`flex min-w-0 flex-col gap-1 rounded-xl border border-gray-200/70 px-4 py-3 hover:border-gray-500 dark:border-white/10 dark:hover:border-gray-500 ${label === 'Next' ? 'items-end text-right' : ''}`}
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
    const content = await renderMdx(page.body)
    const repo =
        config.navbar?.primary?.type === 'github'
            ? config.navbar.primary.href
            : 'https://github.com/darkgrade/darkgrade'
    const wide = page.frontmatter.mode === 'wide'

    return (
        <div className="flex">
            <div className="relative min-w-0 flex-1">
                <div className={`mx-auto ${wide ? 'max-w-none' : 'max-w-[576px]'}`}>
                    <header id="header" className="relative pt-0.5">
                        {nav?.groups.length ? (
                            <div className="eyebrow mb-2.5 text-sm font-semibold text-primary dark:text-primary-light">
                                {nav.groups.at(-1)}
                            </div>
                        ) : null}
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                            <h1
                                id="page-title"
                                className="text-2xl font-semibold tracking-[-0.025em] text-gray-900 sm:text-[36px] sm:leading-10 dark:text-gray-200"
                            >
                                {page.title}
                            </h1>
                            <div className="hidden pt-[3px] sm:block">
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
                        <div className="mt-4 sm:hidden">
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
                            <div id="pagination" className="grid grid-cols-2 gap-4">
                                <Neighbour path={prev} label="Previous" />
                                <Neighbour path={next} label="Next" />
                            </div>
                        )}
                    </div>
                    <footer
                        id="footer"
                        className="mt-10 border-t border-gray-100 pt-10 pb-16 dark:border-gray-800/50"
                    />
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
