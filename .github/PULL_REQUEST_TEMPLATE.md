## What this changes

<!-- What and why. Link the issue it fixes, if any (Fixes #123). -->

## Checklist

- [ ] Tests added or updated for the new behaviour or the fix
- [ ] `npm test`, `npm run check` and `npm run typecheck` pass
- [ ] Tools or prompts changed: `npm run docs` run, and `test/agent.test.mjs` (tool list budget) still passes
- [ ] Rendering changed on purpose: examples rebuilt with `npm run example:<name>` and the new images committed
- [ ] Sprite format: files from older Pixgen versions still load, and new fields don't break older readers (see CONTRIBUTING rule 1)
- [ ] User-visible change: an entry under `## [Unreleased]` in `CHANGELOG.md`, and the README or `docs/` updated
