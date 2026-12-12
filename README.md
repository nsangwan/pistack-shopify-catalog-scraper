# PiStack Shopify Store Catalog & Pricing Intelligence Scraper

Export Shopify catalogs with variant prices, compare-at prices, maximum discounts, and stock status. Use the dataset to benchmark competitors, track promotions, or monitor assortment changes across stores. Each product occupies one row, with its variants nested for JSON consumers.

## Try it

Open the Actor in Apify Console and choose **Try for free**. Run the prefilled Allbirds and Gymshark storefronts, or replace them with your own list. For a sample, set **Maximum products per store** to 10. Open **Output** to preview results or export to JSON or CSV.

```json
{
  "stores": ["https://allbirds.com", "https://gymshark.com"],
  "maxProductsPerStore": 10,
  "maxTotalProducts": 20
}
```

## Pricing

| Event | Price | When it applies |
| --- | ---: | --- |
| Actor start | $0.001 per run | Once at startup when the run budget covers it |
| Product extracted | $0.0008 per product | Each unique matching product written to the dataset, including its variants |

**1,000 products cost $0.80 in product charges, or $0.801 including one run start.** Filtered-out products and duplicate entries across collections carry no product charge. Set a maximum run charge in Apify to cap spend.

## Choose what to collect

| Input | Behavior |
| --- | --- |
| `stores` | Public Shopify storefront domains or URLs. Required. |
| `collectionHandles` | Shopify collection handles to read on each store. Leave empty to read the full catalog. |
| `searchQuery` | Case-insensitive substring search across title, handle, vendor, product type, tags, and description. |
| `vendors`, `tags` | Case-insensitive exact matches. Any value within a list can match. When both lists are set, both must match. |
| `inStockOnly`, `onSaleOnly` | Keep products with an available variant or a variant priced below its compare-at price, respectively. |
| `minPrice`, `maxPrice` | Inclusive bounds on the lowest variant price in the storefront currency. |
| `includeDescription`, `includeVariants` | Include these fields by default. Turn either off to reduce output size. |
| `maxProductsPerStore`, `maxTotalProducts` | Cap matching output at 1,000 per store and 5,000 per run by default. |
| `concurrency` | Number of storefronts processed at once. Defaults to 4. |

The Actor reads public Shopify JSON endpoints. If a storefront blocks catalog access, the run records the error and continues with the other stores. Metadata and collection listings are optional, and currency is `null` when the store does not report it.

## Example product

```json
{
  "id": "store.example.com:123456",
  "storeDomain": "store.example.com",
  "storeName": "Example Outfitters",
  "currency": "USD",
  "productId": "123456",
  "handle": "trail-runner",
  "title": "Trail Runner",
  "url": "https://store.example.com/products/trail-runner",
  "vendor": "Example Outfitters",
  "productType": "Footwear",
  "tags": ["running", "trail"],
  "priceMin": 75,
  "priceMax": 75,
  "compareAtPriceMax": 100,
  "discountPercentMax": 25,
  "onSale": true,
  "available": true,
  "variantCount": 1,
  "availableVariantCount": 1,
  "variants": [
    {
      "id": "234567",
      "title": "Slate / 42",
      "sku": "TR-SLATE-42",
      "price": 75,
      "compareAtPrice": 100,
      "available": true,
      "option1": "Slate",
      "option2": "42",
      "option3": null,
      "grams": 310,
      "requiresShipping": true
    }
  ],
  "primaryImageUrl": "https://cdn.example.com/trail-runner.jpg",
  "imageUrls": ["https://cdn.example.com/trail-runner.jpg"],
  "descriptionText": "Lightweight trail shoe with a grippy sole.",
  "createdAt": "2026-10-01T12:00:00Z",
  "updatedAt": "2026-12-01T12:00:00Z",
  "publishedAt": "2026-10-03T12:00:00Z",
  "scrapedAt": "2026-12-12T10:00:00Z"
}
```

`discountPercentMax` is the largest percentage off the compare-at price of the same variant, rounded to two decimals. `SUMMARY` in the default key-value store includes the stop reason, store metadata and collections, product counts, endpoint errors, and averages for emitted products. The price averages use each product’s lowest variant price. Run-wide price averages are grouped by known currency, and the discount average includes products without a discount as zero.

## Run from Apify MCP

Connect your client to the [Apify MCP server](https://docs.apify.com/mcp). After the Actor is deployed, replace `YOUR_APIFY_USERNAME` with its owner and pass this request to the MCP client.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "call-actor",
    "arguments": {
      "actor": "YOUR_APIFY_USERNAME/pistack-shopify-catalog-scraper",
      "input": {
        "stores": ["https://allbirds.com", "https://gymshark.com"],
        "maxProductsPerStore": 10
      },
      "callOptions": { "maxTotalChargeUsd": 0.02 },
      "waitSecs": 30
    }
  }
}
```

Read product rows with `get-dataset-items` using the returned dataset ID. Use `get-key-value-store-record` with the returned key-value store ID and the key `SUMMARY` to read run metrics.

## Local development and Apify pricing setup

Use Node.js 22.

```bash
npm ci
npm test
npm run build
npm run smoke
```

The smoke command verifies that both prefilled defaults return HTTP 200 and non-empty product lists. To run the built Actor locally, save the example input to `storage/key_value_stores/default/INPUT.json` and run `npm start`.

For deployment, select **Pay per event** in Apify Console and register the two custom events from [pay_per_event.json](.actor/pay_per_event.json). Configure `actor-start` as a one-time event and `product-extracted` as the primary event. Disable the synthetic `apify-actor-start` and `apify-default-dataset-item` events so each run and product are charged once. [Apify pay-per-event configuration](https://docs.apify.com/actors/monetize/pay-per-event)
