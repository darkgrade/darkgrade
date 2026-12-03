import { evaluate } from '@mdx-js/mdx'
import rehypeShiki from '@shikijs/rehype'
import type { Element, Root as HastRoot } from 'hast'
import { toString } from 'hast-util-to-string'
import type { Code, Root as MdastRoot } from 'mdast'
import * as runtime from 'react/jsx-runtime'
import remarkGfm from 'remark-gfm'
import type { Pluggable } from 'unified'
import { visit } from 'unist-util-visit'
import { mdxComponents } from '@/components/mdx'
import { remarkBlocks, slugger } from './content'

/** A ```mermaid fence becomes <Mermaid chart="…" />, drawn in the browser. */
function remarkMermaid() {
    return (tree: MdastRoot) => {
        visit(tree, 'code', (node: Code, index, parent) => {
            if (node.lang !== 'mermaid' || !parent || index === undefined) return
            parent.children[index] = {
                type: 'mdxJsxFlowElement',
                name: 'Mermaid',
                attributes: [{ type: 'mdxJsxAttribute', name: 'chart', value: node.value }],
                children: [],
            } as unknown as Code
        })
    }
}

/** Heading ids as Mintlify writes them, so every anchor that was shared keeps working. */
function rehypeHeadingIds() {
    return (tree: HastRoot) => {
        const slug = slugger()
        visit(tree, 'element', (node: Element) => {
            if (!/^h[1-6]$/.test(node.tagName)) return
            node.properties.id = slug(toString(node))
        })
    }
}

const shiki: Pluggable = [
    rehypeShiki,
    {
        themes: { light: 'github-light', dark: 'dark-plus' },
        defaultColor: false,
        lazy: true,
        fallbackLanguage: 'text',
        defaultLanguage: 'text',
        transformers: [
            {
                pre(this: { options: { lang: string; meta?: { __raw?: string } } }, node: Element) {
                    node.properties['data-language'] = this.options.lang
                    if (this.options.meta?.__raw) node.properties['data-meta'] = this.options.meta.__raw
                },
            },
        ],
    },
]

export async function renderMdx(source: string) {
    const { default: Content } = await evaluate(source, {
        ...runtime,
        remarkPlugins: [remarkGfm, remarkBlocks, remarkMermaid],
        rehypePlugins: [rehypeHeadingIds, shiki],
        development: false,
    })
    return <Content components={mdxComponents} />
}
