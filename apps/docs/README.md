# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/darkgrade_combo_dark.svg"><img style="height:30px;" src="assets/darkgrade_combo_light.svg"></picture></a>

Darkgrade Docs

The Darkgrade documentation site ([darkgrade.com/docs](https://darkgrade.com/docs)), built with
[Mintlify](https://mintlify.com). `docs.json` holds the site's settings and navigation; the pages
are the `.mdx` files under `slate/` and `studio/`.

## How it is published

- Mintlify's GitHub app builds this folder. A push to `main` deploys the site; every pull request
  gets a preview, linked from Mintlify's comment on the pull request (it reads Ready once built).
  There is no deploy command to run.
- A page shows in the sidebar only when `docs.json`'s `navigation` lists it; add new pages there.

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
examples in `quickstart.mdx`, `controls.mdx`, `feature-compatibility.mdx` and `ptp-ip.mdx` are
compiled against the packed package by `bun run --cwd packages/slate test:package`.

To look at the site locally: `bun run dev` (regenerates the reference, then `mint dev`; needs the
Mintlify CLI, `npm i -g mint`).
