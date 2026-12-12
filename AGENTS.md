# AGENTS.md — PiStack Shopify Store Catalog & Pricing Intelligence Scraper

- Runtime: Node 22 (`PATH="/usr/local/bin:$PATH"`), TypeScript strict ESM.
- Pure HTTP JSON (`fetch`) only: ZERO browser, ZERO CAPTCHA bypass, ZERO paid APIs.
- Modular `src/`: `types.ts`, `http.ts`, `shopify.ts`, `normalize.ts`, `filters.ts`, `main.ts`.
- Verify defaults in `.actor/input_schema.json` against live `/products.json` endpoints in `npm run smoke` so "Try for free" always succeeds out of the box.
- Run `npm test`, `npm run build`, and `npm run smoke` cleanly before finishing.
