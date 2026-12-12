# PiStack Shopify Store Catalog & Pricing Intelligence Scraper — Specification

## 1. Product Goal & Wedge
A fast, pure-HTTP JSON Apify Pay-Per-Event (PPE) Actor that extracts complete product catalogs, variants, pricing, discount percentages, stock status, collections, and store metadata from any Shopify storefront via Shopify's public storefront JSON endpoints (`/products.json`, `/collections.json`, `/meta.json`) — ZERO browser, ZERO CAPTCHA, ZERO proxy burn.

**Pricing:** `$0.80 / 1,000 products` (`$0.0008` per `product-extracted` PPE event, `$0.001` `actor-start`) — 6× cheaper than `apify/e-commerce-scraping-tool` (`$6/1k`, 689 u30) and `pnda/shopify-woocommerce-stores` (`$5/1k`, 247 u30).

## 2. Data Extraction Flow (Pure Public Storefront JSON)
For each input store URL/domain:
1. Normalize origin (`https://store.example.com`).
2. Fetch `/meta.json` (store name, currency, country, domain) and `/collections.json?limit=250` (collection handles, titles, product counts) — gracefully tolerating 404/disabled endpoints.
3. Paginate `/products.json?limit=250&page=1..N` (or `/collections/{handle}/products.json?limit=250&page=1..N` when `collectionHandles` is specified) until empty page or `maxProductsPerStore` reached.
4. For every product, emit a clean, flat, analysis-ready normalized record:
   - `id` (`<domain>:<productId>`), `storeDomain`, `storeName`, `currency`
   - `productId`, `handle`, `title`, `url`, `vendor`, `productType`, `tags[]`
   - `priceMin`, `priceMax`, `compareAtPriceMax`, `discountPercentMax` (computed deterministically!), `onSale` (boolean)
   - `available` (boolean — true if any variant available), `variantCount`, `availableVariantCount`
   - `variants[]` (`id`, `title`, `sku`, `price`, `compareAtPrice`, `available`, `option1/2/3`, `grams`, `requiresShipping`)
   - `primaryImageUrl`, `imageUrls[]`
   - `descriptionText` (clean HTML-stripped text, optional via `includeDescription`)
   - `createdAt`, `updatedAt`, `publishedAt`, `scrapedAt`
5. Support client filters: `searchQuery`, `vendors[]`, `tags[]`, `inStockOnly`, `onSaleOnly`, `minPrice`, `maxPrice`, `maxProductsPerStore`, `maxTotalProducts`.
6. Charge `actor-start` (1) and `product-extracted` per pushed item via `Actor.pushData(batch, 'product-extracted')`, stopping immediately on `eventChargeLimitReached`, and write a `SUMMARY` KV record with store stats & average price/discount metrics.

## 3. Input Schema (`.actor/input_schema.json`)
- `stores` (`string[]`, required, default `["https://allbirds.com", "https://gymshark.com"]` — verify live public `/products.json` stores in smoke test and pick 2 rock-solid default stores that always return 200!).
- `collectionHandles` (`string[]`, optional)
- `searchQuery`, `vendors`, `tags`, `inStockOnly`, `onSaleOnly`, `minPrice`, `maxPrice`
- `includeDescription` (`boolean`, default `true`), `includeVariants` (`boolean`, default `true`)
- `maxProductsPerStore` (`integer`, default `1000`), `maxTotalProducts` (`integer`, default `5000`), `concurrency` (`integer`, default `4`).

## 4. Verification & Deliverables
- TypeScript strict ESM, Node 22, `Dockerfile` (`FROM apify/actor-node:22`).
- `.actor/{actor.json,input_schema.json,output_schema.json,dataset_schema.json,pay_per_event.json}`
- Vitest unit tests covering pagination, variant/price/discount calculations, HTML stripping, all filters, non-Shopify/404 graceful errors, and PPE charge-limit stop.
- `npm run smoke` verified against 2 real public Shopify stores whose `/products.json` returns HTTP 200.
- Conversion-focused `README.md` with pricing table, output JSON, and MCP usage snippet.
