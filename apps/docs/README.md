# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/darkgrade_combo_dark.svg"><img style="height:30px;" src="assets/darkgrade_combo_light.svg"></picture></a>

Darkgrade Docs

The Darkgrade documentation site ([darkgrade.com/docs](https://darkgrade.com/docs)): a Next.js app that reads MDX
pages and one settings file. `docs.json` holds the site's settings and navigation (Mintlify's schema: products,
groups, redirects, navbar, contextual menu). The pages are the `.mdx` files in the folders below, written with
Mintlify's components. `style.css` is loaded after the theme. Typography is `@kevinschaich/components`' typeset;
colours and faces are darkgrade.com's.

## How the docs are organised

Five products in the navigation, four of them written for one kind of reader:

| Product | For | Folder | Address |
| --- | --- | --- | --- |
| Docs | Everyone: what Darkgrade is, the quickstarts, what a camera can do | `overview/`, `functionality/` | `/docs/overview`, `/docs/functionality/…` |
| Studio | Creatives: the Mac desktop app | `studio/` | `/docs/studio` |
| MCP | AI directors: Claude and other AI apps running the camera | `ai/` | `/docs/ai` |
| CLI | Hackers: the `darkgrade` command | `cli/` | `/docs/cli` |
| Slate | Developers: `@darkgrade/slate`, its API reference and the PTP reference | `slate/` | `/docs/slate/…` |

The MCP product lives in `ai/` because `/docs/mcp` is the docs' own MCP server. A Studio page never gives a
terminal command, an environment variable or a config file. Anything specific to one kind of reader belongs in
that product's folder; `overview/` and `functionality/` are for all four.

## Run it

```sh
bun install                 # once, from the repository root
cd apps/docs
bun run dev                 # http://localhost:3333/docs
bun run typecheck           # tsc --noEmit
bun run test                # the seam tests in tests/
bun run build               # what Vercel runs
bun run start               # serve the build on port 3333
```

`dev` and `build` first write `.dates.json` (when each page last changed, from git) for the sitemap.

The assistant needs `AWS_BEARER_TOKEN_BEDROCK` (a Bedrock API key) in `.env.local`; without it the panel says it
could not answer. Every other part of the site works without it.

## Add or change a page

1. Create `<folder>/<name>.mdx`. It is served at `/docs/<folder>/<name>` (`studio/index.mdx` at `/docs/studio`).
2. Give it frontmatter:

    ```mdx
    ---
    title: "Connect a camera"
    description: "One specific sentence. It is the page's search result, its llms.txt line and its meta description."
    sidebarTitle: "Connect"        # optional, when the title is too long for the sidebar
    eyebrow: "For creatives"       # optional: For creatives / For AI directors / For hackers / For developers
    ---
    ```

3. List it in `docs.json` under its product and group. A page that is not listed is still served, searched and
   in the sitemap, but it is missing from the sidebar, `llms.txt` and `llms-full.txt`.
4. Link to other pages root-relative and without `/docs`: `/functionality/exposure#iso`, `/cli/commands`.
5. Never rename or delete a page that has shipped. Move it by adding a redirect to `docs.json`'s `redirects`.

A new top-level folder also has to be added to `outputFileTracingIncludes` in `next.config.ts`, or the deployed
MCP server, assistant and `.md` pages cannot read its files.

The components a page can use (`components/mdx/index.tsx`): `Note`, `Info`, `Tip`, `Warning`, `Check`, `Danger`,
`Card`, `CardGroup`, `Columns`, `Steps`, `Step`, `Tabs`, `Tab`, `CodeGroup`, `Accordion`, `AccordionGroup`,
`Expandable`, `ParamField`, `ResponseField`, `Frame`, `Badge`, `Tooltip`, `Update`, `Icon`, `Mermaid`, `Button`,
and the overview's own `Hero`, `Personas`, `Persona`, `Products`, `Product`, `Spec`, `SpecItem`, `Section`,
`Feature`, `Flow`, `FlowStep`. `lower()` in `lib/content.ts` turns each component into plain markdown for the `.md`
pages, `llms-full.txt` and search. It keeps a component's children and drops its attributes, so a new component
that carries text in an attribute (a title, a label) needs a case there.

Check a page after editing: open it, open it with `.md` on the end, and search for it with ⌘K. The dev server
lists the page files once, when it starts: restart it after adding a file, or the new page answers 404. Edits to
an existing page show at once.

## Generated pages

Three sets of pages are written from Slate's source and committed. Do not edit them by hand: change the source or
the generator, run it, and commit the result with the change.

| Pages | Written from | Command (in `apps/docs`) |
| --- | --- | --- |
| `slate/ptp-reference/**` | Slate's PTP definitions: `packages/slate/src/ptp` and each brand's `packages/slate/src/vendors/<brand>/{definitions,datasets}` | `bun run generate` |
| `functionality/*.mdx` | `Camera`'s operations and settings, with the same call in Studio, MCP, the CLI and Slate | `bun run generate:functionality` |
| `slate/getting_started/camera.mdx`, `slate/reference/*.mdx` | The `Camera` class, settings, types, errors and entry points, read with the TypeScript compiler | `bun scripts/generate-slate-reference.ts` |

`generate:functionality` and `generate-slate-reference.ts` take `--check`, which fails when a page is out of date
instead of writing it. The tests run the Functionality check.

```sh
bun install --frozen-lockfile --ignore-scripts   # once, from the repository root
cd apps/docs
bun run generate                 # the PTP reference
bun run generate:functionality   # the Functionality pages
```

The PTP generator reads definitions written as object literals or through a file's own helpers
(`const response = (code, name, description) => ({ … })`). The generators write pages but never delete them:
remove a page whose source is gone, and add a new page to `docs.json`.

## Hand-written pages

Everything else is written by hand. Keep it consistent with the code in the same change (see the repository's
`AGENTS.md`): `studio/` with `apps/studio/src`, `ai/` with `packages/slate/src/runtime/mcp.ts` and Studio's
tools, `cli/` with `packages/slate/src/cli` and `packages/cli/README.md`, `slate/` with `packages/slate/src` and
`packages/slate/README.md`. The TypeScript examples in `slate/getting_started/quickstart.mdx`, `controls.mdx`,
`camera-compatibility.mdx` and `ptp-ip.mdx` are compiled against the packed package by
`bun run --cwd packages/slate test:package`.

## What it serves for agents

Beside every page at its file's path under `/docs`:

| Address | What |
| --- | --- |
| `/docs/<page>.md` | The page as markdown, components lowered to plain markdown, links absolute |
| `/docs/llms.txt` | Every page in the navigation, in order, with its description |
| `/docs/llms-full.txt` | The same pages' markdown in one file |
| `/docs/search.json` | The browser's search index: one entry per page lead and per h2/h3 section |
| `/docs/sitemap.xml`, `/docs/robots.txt` | Every page on disk, with the date it last changed |
| `/docs/skill.md`, `/docs/.well-known/agent-skills/` | `skill.md`: what Darkgrade is and how to use each product, for AI agents |
| `/docs/mcp`, `/docs/.well-known/mcp` | The docs' MCP server: `search_darkgrade`, `query_docs_filesystem_darkgrade`, `submit_feedback`, and `skill.md` as a resource |

Images and files beside the pages are served from where they are (`/docs/assets/…`).

`skill.md` is written by hand. Keep its frontmatter (`name`, a double-quoted `description`, `metadata.version`):
the MCP server reads the description from it. Update it when a product gains or loses an operation, tool,
command or page.

The assistant (⌘I, the bar under each page, Ask AI on a code block, Ask Assistant in ⌘K) is Claude Haiku on Amazon
Bedrock through the AI SDK's Bedrock Anthropic provider, answering only from the pages it searches and reads with
the MCP server's two read tools. Its instructions are `SYSTEM` in `app/api/assistant/route.ts`: the four products,
how to tell which reader it is talking to, and the navigation's page list. It is not trained on the docs: it reads
them as they are at each deploy. Each question costs money, so the tests never call the model.

## How it is published

A Vercel project with root directory `apps/docs` (framework Next.js) builds it; darkgrade.com reaches it through
the `/docs` rewrites in `apps/darkgrade.com/vercel.json`. Its environment:

| Variable | What |
| --- | --- |
| `AWS_BEARER_TOKEN_BEDROCK` | Bedrock API key for the assistant |
| `AWS_REGION` | Bedrock region (default `us-east-1`) |
| `DOCS_ASSISTANT_MODEL` | Bedrock model id (default `us.anthropic.claude-haiku-5-5`) |
| `DOCS_ASSISTANT_PER_MINUTE` | Questions a minute per address, per instance (default 10) |
| `NEXT_PUBLIC_DOCS_SITE_URL` | The site's origin in absolute links (default `https://darkgrade.com`) |
| `DOCS_DIST` | Next's output folder (default `.next`), so a dev server can run beside a build |

PostHog's key and host are in `docs.json` (`integrations.posthog`). Add a Vercel Firewall rate limit on
`/docs/api/assistant` too.
