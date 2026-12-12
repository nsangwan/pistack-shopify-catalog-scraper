import { describe, expect, it, vi } from "vitest";
import { createProductFilter } from "../src/filters.js";
import { createHttpClient, normalizeOrigin } from "../src/http.js";
import { normalizeProduct, stripHtml } from "../src/normalize.js";
import { getCollections, getMetadata, getProductPages } from "../src/shopify.js";
import type { ActorInput, ShopifyProduct } from "../src/types.js";

const origin = new URL("https://shop.example");
const metadata = { name: "Example", currency: "USD", country: "US", domain: "www.shop.example" };
const options = { includeVariants: true, includeDescription: true, scrapedAt: "2026-12-12T00:00:00Z" };
const raw: ShopifyProduct = {
    id: 42, handle: "trail-shoe", title: "Trail Shoe", vendor: "Demo Vendor", product_type: "Footwear",
    body_html: "<p>Breathable mesh</p><script>hidden()</script>",
    tags: " Running, trail, Running ",
    variants: [
        { id: 11, title: "Red", sku: "RED-42", price: "20.00", compare_at_price: "30.00", available: true,
            option1: "Red", option2: "42", option3: null, grams: 300, requires_shipping: true },
        { id: 12, price: "45.00", compare_at_price: "50.00", available: false },
        { id: 13, price: "20oops", compare_at_price: "0.00", available: true },
    ],
    images: [{ src: "//cdn.example/a.webp" }, { src: "/b.webp" }, { src: "//cdn.example/a.webp" }],
    created_at: "2025-03-04T00:00:00Z",
};

describe("storefront HTTP", () => {
    it("normalizes a domain or a product URL to its origin", () => {
        expect(normalizeOrigin(" Shop.Example/products/thing?q=1#x ").href).toBe("https://shop.example/");
        expect(normalizeOrigin("http://shop.example:8080/path").href).toBe("http://shop.example:8080/");
    });

    it.each([" ", "ftp://shop.example", "https://user:pass@shop.example", "http://127.0.0.1", "http://[::1]"])
        ("rejects unusable or private origins (%s)", (input) => {
            expect(() => normalizeOrigin(input)).toThrow();
        });

    it("rejects a hostname that resolves to a non-public address", async () => {
        const http = createHttpClient();
        try {
            await expect(http.get(new URL("http://localhost/products.json")))
                .rejects.toMatchObject({ cause: { message: "Storefront must resolve to a public address" } });
        } finally {
            await http.close();
        }
    });
});

describe("Shopify endpoints", () => {
    it("reads metadata and collection handles, preserving unknown product counts", async () => {
        const get = vi.fn(async (url: URL) => ({
            status: 200,
            data: url.pathname === "/meta.json" ? { shop: { ...metadata, currency: "usd" } } : {
                collections: [
                    { handle: "trail", title: "Trail", products_count: 0 },
                    { handle: "road", title: "Road" }, null,
                ],
            },
        }));
        await expect(getMetadata(get, origin)).resolves.toEqual(metadata);
        await expect(getCollections(get, origin)).resolves.toEqual([
            { handle: "trail", title: "Trail", productCount: 0 },
            { handle: "road", title: "Road", productCount: null },
        ]);
        expect(get.mock.calls.map(([url]) => url.pathname + url.search))
            .toEqual(["/meta.json", "/collections.json?limit=250"]);
    });

    it.each([undefined, "shoes & socks"])("paginates until an empty page (handle %s)", async (handle) => {
        const get = vi.fn(async (url: URL) => {
            const page = Number(url.searchParams.get("page"));
            return { status: 200, data: { products: page <= 2 ? [{ ...raw, id: page }] : [] } };
        });
        const ids: (string | number)[] = [];
        for await (const page of getProductPages(get, origin, handle)) ids.push(...page.map(({ id }) => id));
        expect(ids).toEqual([1, 2]);
        const path = handle ? "/collections/shoes%20%26%20socks/products.json" : "/products.json";
        expect(get.mock.calls.map(([url]) => url.pathname + url.search)).toEqual([
            `${path}?limit=250&page=1`, `${path}?limit=250&page=2`, `${path}?limit=250&page=3`,
        ]);
    });

    it("deduplicates overlapping pages and stops when a storefront replays its catalog", async () => {
        const get = vi.fn(async (url: URL) => ({
            status: 200, data: { products: url.searchParams.get("page") === "1" ? [raw] : [raw, { ...raw, id: 43 }] },
        }));
        const pages = [];
        for await (const page of getProductPages(get, origin, undefined)) pages.push(page.map(({ id }) => id));
        expect(pages).toEqual([[42], [43]]);
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("detects JSON from a non-Shopify endpoint", async () => {
        const pages = getProductPages(async () => ({ status: 200, data: { content: [] } }), origin, undefined);
        await expect(pages.next()).rejects.toThrow("did not return a Shopify products array");
    });
});

describe("product normalization", () => {
    it("decodes entities, separates block content and drops hidden HTML", () => {
        expect(stripHtml("<h1>R&amp;D</h1><p>Us<strong>able</strong>&nbsp;gear<br>Now</p><!--x--><style>hide</style><script>bad</script><template>hidden</template><noscript>also hidden</noscript><div>&#128077; &lt;3</div>"))
            .toBe("R&D Usable gear Now 👍 <3");
        expect(stripHtml("<p> unclosed  markup")).toBe("unclosed markup");
    });

    it("uses same-variant prices for discounts and keeps inventory and shipping details", () => {
        const product = normalizeProduct(raw, origin, metadata, options);
        expect(product).toMatchObject({
            id: "shop.example:42", productId: "42", storeDomain: "shop.example", storeName: "Example",
            currency: "USD", url: "https://shop.example/products/trail-shoe",
            priceMin: 20, priceMax: 45, compareAtPriceMax: 50, discountPercentMax: 33.33,
            onSale: true, available: true, variantCount: 3, availableVariantCount: 2,
            tags: ["Running", "trail"], primaryImageUrl: "https://cdn.example/a.webp",
            imageUrls: ["https://cdn.example/a.webp", "https://shop.example/b.webp"],
            descriptionText: "Breathable mesh", createdAt: raw.created_at, updatedAt: null,
            publishedAt: null, scrapedAt: options.scrapedAt,
        });
        expect(product.variants?.[0]).toEqual({
            id: "11", title: "Red", sku: "RED-42", price: 20, compareAtPrice: 30, available: true,
            option1: "Red", option2: "42", option3: null, grams: 300, requiresShipping: true,
        });
        expect(product.variants?.[2].price).toBeNull();
    });

    it("handles free variants, tiny discounts and missing data", () => {
        const base = { id: 7, title: "Item", handle: "item" };
        const missing = normalizeProduct(base, origin, { name: null, currency: null, country: null, domain: null }, options);
        expect(missing).toMatchObject({
            storeName: "shop.example", currency: null, priceMin: null, priceMax: null, compareAtPriceMax: null,
            discountPercentMax: 0, available: false, onSale: false, variants: [], tags: [], imageUrls: [],
        });
        const tiny = normalizeProduct({ ...base, variants: [{ id: 1, price: "99.999", compare_at_price: "100.00" }] },
            origin, metadata, options);
        expect(tiny).toMatchObject({ onSale: true, discountPercentMax: 0 });
        const free = normalizeProduct({ ...base, variants: [{ id: 1, price: 0, compare_at_price: 10 }] },
            origin, metadata, options);
        expect(free).toMatchObject({ priceMin: 0, discountPercentMax: 100, onSale: true });
    });

    it("omits requested fields while still computing their aggregates", () => {
        const product = normalizeProduct(raw, origin, metadata, { ...options, includeVariants: false, includeDescription: false });
        expect(product).not.toHaveProperty("variants");
        expect(product).not.toHaveProperty("descriptionText");
        expect(product).toMatchObject({ priceMin: 20, discountPercentMax: 33.33, variantCount: 3, availableVariantCount: 2 });
    });
});

describe("product filters", () => {
    const product = normalizeProduct(raw, origin, metadata, options);
    const input = { stores: ["shop.example"] };
    const filter = (options: Partial<ActorInput>) => createProductFilter({ ...input, ...options });

    it("combines filters and supports inclusive bounds and case-insensitive matches", () => {
        expect(filter({
            inStockOnly: true, onSaleOnly: true, minPrice: 20, maxPrice: 20,
            vendors: ["other", " demo VENDOR "], tags: ["TRAIL", "other"], searchQuery: " MESH ",
        })(product)).toBe(true);
    });

    it.each([
        { minPrice: 21 }, { maxPrice: 19 }, { vendors: ["Demo"] }, { tags: ["run"] }, { searchQuery: "road" },
    ])("rejects a product when a filter fails (%o)", (options) => {
        expect(filter(options)(product)).toBe(false);
    });

    it("filters stock, discounts and missing prices independently", () => {
        expect(filter({ inStockOnly: true })({ ...product, available: false })).toBe(false);
        expect(filter({ onSaleOnly: true })({ ...product, onSale: false })).toBe(false);
        expect(filter({ maxPrice: 100 })({ ...product, priceMin: null })).toBe(false);
        expect(filter({ minPrice: 0 })({ ...product, priceMin: null })).toBe(false);
        expect(filter({ maxPrice: 0 })({ ...product, priceMin: 0 })).toBe(true);
    });
});
