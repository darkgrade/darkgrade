# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/darkgrade_combo_dark.svg"><img style="height:30px;" src="assets/darkgrade_combo_light.svg"></picture></a>

Darkgrade Docs

The Darkgrade documentation site ([darkgrade.com/docs](https://darkgrade.com/docs)): our own Next.js app in
place of Mintlify, reading the same files. `docs.json` holds the site's settings and navigation (Mintlify's schema:
products, groups, redirects, navbar, contextual menu); the pages are the `.mdx` files under `slate/` and `studio/`,
written with Mintlify's components (`Card`, `CardGroup`, `Note`, `Tip`, `Warning`, `Steps`, `Tabs`, `CodeGroup`,
`Accordion`, `ParamField`, …), and `style.css` is loaded after the theme. Typography is `@kevinschaich/components`'
typeset; colours and faces are darkgrade.com's.

## What it serves

Every page at its file's path under `/docs` (`slate/index.mdx` at `/docs/slate`), and beside them what Mintlify
served for agents: `<page>.md`, `llms.txt`, `llms-full.txt`, `sitemap.xml`, `robots.txt`, `skill.md` and
`.well-known/agent-skills/`, `.well-known/mcp`, and the MCP server at `/docs/mcp` (`search_darkgrade`,
`query_docs_filesystem_darkgrade`, `submit_feedback`; the skill resource is `skill.md`, which Mintlify had
written). Images and files beside the pages are served from where they are (`/docs/assets/…`).

The assistant (⌘I, the bar under each page, Ask AI on a code block, Ask Assistant in ⌘K) is Claude Haiku on Amazon
Bedrock through the AI SDK's Bedrock Anthropic provider (InvokeModel; Mantle in the AI SDK serves only OpenAI's
open-weight models), answering only from the pages it searches and reads with the MCP server's two tools
(`app/api/assistant/route.ts`). It is not trained on the docs: it reads them as they are at each deploy.

## Run it

```sh
bun install                 # from the repository root
cd apps/docs
bun run dev                 # http://localhost:3333/docs
bun test tests              # the seam tests (MCP, .md pages, heading ids, redirects)
bun run build               # what Vercel runs
```

The assistant needs `AWS_BEARER_TOKEN_BEDROCK` (a Bedrock API key) in `.env.local`; without it the panel says it
could not answer.

## How it is published

A Vercel project with root directory `apps/docs` (framework Next.js) builds it; darkgrade.com reaches it through
the `/docs` rewrites in `apps/darkgrade.com/vercel.json`. Its environment:

| Variable | What |
| --- | --- |
| `AWS_BEARER_TOKEN_BEDROCK` | Bedrock API key for the assistant |
| `AWS_REGION` | Bedrock region (default `us-east-1`) |
| `DOCS_ASSISTANT_MODEL` | Bedrock model id (default `us.anthropic.claude-haiku-5-5`) |
| `DOCS_ASSISTANT_PER_MINUTE` | Questions a minute per address, per instance (default 10) |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | PostHog, as darkgrade.com sets them |

Add a Vercel Firewall rate limit on `/docs/api/assistant` too. A page shows in the sidebar only when `docs.json`'s
`navigation` lists it; add new pages there.

## The PTP reference

`slate/ptp-reference/` is generated from Slate's definitions (`packages/slate/src/ptp` and each
brand's `packages/slate/src/vendors/<brand>/{definitions,datasets}`) and committed. After changing a
definition, regenerate it and commit the result with the change:

```sh
bun install --frozen-lockfile --ignore-scripts   # once, from the repository root
cd apps/docs
bun run generate
```

It reads definitions written as object literals or through a file's own helpers
(`const response = (code, name, description) => ({ … })`). The generator writes pages but never deletes them: remove a page whose source is gone, and add a
new page to `docs.json`.

## The guides

`slate/getting_started/` is written by hand. Keep it consistent with Slate's code and its
`packages/slate/README.md` in the same change (see the repository's `AGENTS.md`). The TypeScript
examples in `quickstart.mdx`, `controls.mdx`, `camera-compatibility.mdx` and `ptp-ip.mdx` are
compiled against the packed package by `bun run --cwd packages/slate test:package`.
