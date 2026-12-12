import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHttpClient, normalizeOrigin } from "../src/http.js";
import { normalizeProduct } from "../src/normalize.js";
import { getMetadata, getProductPages } from "../src/shopify.js";

const schema = JSON.parse(await readFile(new URL("../.actor/input_schema.json", import.meta.url), "utf8"));
const stores: string[] = schema.properties.stores.default;
assert.equal(stores.length, 2, "Smoke requires two schema defaults");
assert.equal(new Set(stores.map((store) => normalizeOrigin(store).host)).size, 2);
assert.deepEqual(schema.properties.stores.prefill, stores, "Console prefill must match verified defaults");

const http = createHttpClient();
try {
    const checks = await Promise.allSettled(stores.map(async (store) => {
        const origin = normalizeOrigin(store);
        const endpoint = new URL("/products.json", origin);
        const response = await http.get(endpoint);
        assert.equal(response.status, 200, `${endpoint} did not return HTTP 200`);
        const payload = response.data as { products?: unknown[] };
        assert.ok(Array.isArray(payload.products) && payload.products.length > 0, `${endpoint} is empty`);

        const metadata = await getMetadata(http.get, origin).catch(() => ({
            name: null, currency: null, country: null, domain: null,
        }));
        const pages = getProductPages(http.get, origin, undefined);
        const first = await pages.next();
        await pages.return(undefined);
        assert.ok(!first.done && first.value.length > 0, `${endpoint} returned no products on page 1`);
        const product = normalizeProduct(first.value[0], origin, metadata, {
            includeDescription: true,
            includeVariants: true,
            scrapedAt: new Date().toISOString(),
        });
        assert.ok(product.title && product.variants?.length && product.priceMin !== null);
        console.log(`${endpoint} HTTP 200 (${payload.products.length} products), paginated page 1 has ${first.value.length} products`);
    }));
    const failures = checks.filter((check): check is PromiseRejectedResult => check.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map((failure) => failure.reason), "Live smoke failed");
} finally {
    await http.close();
}
