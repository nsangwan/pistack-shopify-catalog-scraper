import type { GetJson } from "./http.js";
import type { Collection, ShopifyProduct, StoreMetadata } from "./types.js";

function object(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

export async function getMetadata(get: GetJson, origin: URL, signal?: AbortSignal): Promise<StoreMetadata> {
    const response = await get(new URL("/meta.json", origin), signal);
    const data = object(response.data);
    if (!data) throw new Error("/meta.json did not return a metadata object");
    const shop = object(data.shop) ?? data;
    return {
        name: typeof shop.name === "string" ? shop.name : null,
        currency: typeof shop.currency === "string" && shop.currency.trim() ? shop.currency.trim().toUpperCase() : null,
        country: typeof shop.country === "string" ? shop.country : null,
        domain: typeof shop.domain === "string" ? shop.domain : null,
    };
}

export async function getCollections(get: GetJson, origin: URL, signal?: AbortSignal): Promise<Collection[]> {
    const { data } = await get(new URL("/collections.json?limit=250", origin), signal);
    const collections = object(data)?.collections;
    if (!Array.isArray(collections)) throw new Error("/collections.json did not return a collections array");
    return collections.flatMap((entry: unknown) => {
        const collection = object(entry);
        if (typeof collection?.handle !== "string" || typeof collection.title !== "string") return [];
        return [{
            handle: collection.handle,
            title: collection.title,
            productCount: typeof collection.products_count === "number" ? collection.products_count : null,
        }];
    });
}

export async function* getProductPages(
    get: GetJson,
    origin: URL,
    handle: string | undefined,
    signal?: AbortSignal,
): AsyncGenerator<ShopifyProduct[]> {
    const path = handle === undefined
        ? "/products.json"
        : `/collections/${encodeURIComponent(handle)}/products.json`;
    const url = new URL(path, origin);
    const seen = new Set<string>();
    url.searchParams.set("limit", "250");

    for (let page = 1; !signal?.aborted; page++) {
        url.searchParams.set("page", String(page));
        const { data } = await get(new URL(url), signal);
        const products = object(data)?.products;
        if (!Array.isArray(products)) throw new Error(`${path} did not return a Shopify products array`);
        if (products.length === 0) return;

        const unique: ShopifyProduct[] = [];
        for (const entry of products) {
            const product = object(entry);
            if (!product || (typeof product.id !== "number" && typeof product.id !== "string")
                || typeof product.handle !== "string" || typeof product.title !== "string") {
                throw new Error(`${path} returned an invalid Shopify product on page ${page}`);
            }
            const id = String(product.id);
            if (seen.has(id)) continue;
            seen.add(id);
            unique.push(product as unknown as ShopifyProduct);
        }
        // Some storefronts ignore the page parameter and replay their catalog.
        if (unique.length === 0) return;
        yield unique;
    }
}
