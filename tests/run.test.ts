import type { ChargeResult } from "apify";
import { describe, expect, it, vi } from "vitest";
import { PRODUCT_EVENT, runActor } from "../src/run.js";
import type { GetJson } from "../src/http.js";
import type { Product, ShopifyProduct } from "../src/types.js";

const charge = (chargedCount = 1, eventChargeLimitReached = false, capacity?: number): ChargeResult => ({
    chargedCount,
    eventChargeLimitReached,
    chargeableWithinLimit: capacity === undefined ? {} : { [PRODUCT_EVENT]: capacity },
});

function raw(id: number, price = 20, sale = true): ShopifyProduct {
    return {
        id, title: `Item ${id}`, handle: `item-${id}`, body_html: "<p>Example <em>description</em></p>",
        variants: [{ id, price, compare_at_price: sale ? price * 2 : price, available: true }],
    };
}

function services(products: (url: URL) => ShopifyProduct[] = (url) => url.searchParams.get("page") === "1"
    ? [raw(1), raw(2, 30, false), raw(3, 90)]
    : []) {
    const get = vi.fn<GetJson>(async (url) => {
        if (url.pathname === "/meta.json") {
            return { status: 200, data: { name: url.hostname, currency: url.hostname.endsWith(".ca") ? "CAD" : "USD" } };
        }
        if (url.pathname === "/collections.json") {
            return { status: 200, data: { collections: [{ handle: "example", title: "Example", products_count: 3 }] } };
        }
        return { status: 200, data: { products: products(url) } };
    });
    return {
        get,
        chargeStart: vi.fn(async () => charge()),
        isPayPerEvent: true,
        startCapacity: Infinity,
        pushProducts: vi.fn(async (batch: Product[]) => charge(batch.length)),
        writeSummary: vi.fn(async (_summary: Awaited<ReturnType<typeof runActor>>) => undefined),
    };
}

const productRequests = (mock: ReturnType<typeof services>) => mock.get.mock.calls
    .map(([url]) => url).filter((url) => url.pathname.endsWith("/products.json"));

describe("catalog Actor", () => {
    it("writes filtered products and summarizes stored prices separately by currency", async () => {
        const mock = services();
        const summary = await runActor({
            stores: ["store.com", "https://store.ca/catalog", "https://store.com/products/example"],
            minPrice: 25, includeDescription: false, includeVariants: false, searchQuery: "description",
        }, mock);
        expect(mock.chargeStart).toHaveBeenCalledTimes(1);
        expect(mock.writeSummary).toHaveBeenCalledExactlyOnceWith(summary);
        const products = mock.pushProducts.mock.calls.flatMap(([batch]) => batch);
        expect(products.map(({ productId }) => productId).sort()).toEqual(["2", "2", "3", "3"]);
        for (const product of products) {
            expect(product).not.toHaveProperty("variants");
            expect(product).not.toHaveProperty("descriptionText");
        }
        expect(summary).toMatchObject({
            totalProducts: 4, stopReason: "completed", averagePriceByCurrency: { USD: 60, CAD: 60 },
            averageDiscountPercent: 25,
        });
        expect(summary.stores[0]).toMatchObject({
            status: "completed", productsScanned: 3, productsExtracted: 2, pagesRead: 1,
            averagePrice: 60, averageDiscountPercent: 25, collections: [{ productCount: 3 }],
        });
        expect(summary.stores[2]).toMatchObject({ status: "skipped", warnings: ["Duplicate storefront"] });
    });

    it("emits products once across overlapping collections and continues after a missing collection", async () => {
        const mock = services((url) => {
            if (url.pathname.includes("/missing/")) throw new Error("/collections/missing/products.json returned HTTP 404");
            if (url.searchParams.get("page") !== "1") return [];
            return url.pathname.includes("/a/") ? [raw(1), raw(2)] : [raw(2), raw(3)];
        });
        const result = await runActor({ stores: ["store.com"], collectionHandles: ["missing", "a", "a", "b"] }, mock);
        expect(mock.pushProducts.mock.calls.flatMap(([batch]) => batch.map(({ productId }) => productId)))
            .toEqual(["1", "2", "3"]);
        expect(productRequests(mock).map((url) => url.pathname)).not.toContain("/products.json");
        expect(result.stores[0]).toMatchObject({
            productsScanned: 3, productsExtracted: 3, pagesRead: 2, status: "partial",
            errors: ["/collections/missing/products.json returned HTTP 404"],
        });
    });

    it("continues after invalid storefronts and treats metadata endpoints as optional", async () => {
        const mock = services();
        const fixture = mock.get.getMockImplementation()!;
        mock.get.mockImplementation(async (url) => {
            if (url.pathname === "/meta.json" || url.pathname === "/collections.json") {
                throw new Error(`${url.pathname} returned HTTP 404`);
            }
            if (url.host === "invalid.example") return { status: 200, data: {} };
            if (url.host === "missing.example") throw new Error("/products.json returned HTTP 404");
            return fixture(url);
        });
        const result = await runActor({ stores: ["invalid.example", "missing.example", "ftp://bad.example", "valid.example"] }, mock);
        expect(result.stores.map(({ status }) => status)).toEqual(["error", "error", "error", "completed"]);
        expect(result.stores[1].errors).toEqual(["/products.json returned HTTP 404"]);
        expect(result.stores[3].warnings).toEqual(["/meta.json returned HTTP 404", "/collections.json returned HTTP 404"]);
        expect(result.totalProducts).toBe(3);
        expect(result.averagePriceByCurrency).toEqual({});
    });

    it("applies per-store limits to matching output and stops paginating when filled", async () => {
        const mock = services((url) => Number(url.searchParams.get("page")) === 1
            ? [raw(1, 40, false)] : [raw(2), raw(3)]);
        const summary = await runActor({ stores: ["store.com", "store.ca"], onSaleOnly: true, maxProductsPerStore: 1 }, mock);
        expect(summary.totalProducts).toBe(2);
        expect(summary.stores.every(({ productsScanned, productsExtracted }) => productsScanned === 2 && productsExtracted === 1))
            .toBe(true);
        expect(productRequests(mock)).toHaveLength(4);
    });

    it("does not exceed the total output cap when store pages become ready concurrently", async () => {
        const mock = services();
        const summary = await runActor({ stores: ["store.com", "store.ca", "next.com"], maxTotalProducts: 4, concurrency: 2 }, mock);
        expect(mock.pushProducts.mock.calls.map(([batch]) => batch.length)).toEqual([3, 1]);
        expect(summary).toMatchObject({ totalProducts: 4, stopReason: "maxTotalProducts" });
        expect(mock.get.mock.calls.some(([url]) => url.host === "next.com")).toBe(false);
    });

    it("counts successful non-PPE pushes even when the SDK charges zero events", async () => {
        const mock = services();
        mock.isPayPerEvent = false;
        mock.pushProducts.mockResolvedValue(charge(0));
        mock.chargeStart.mockResolvedValue(charge(0));
        const summary = await runActor({ stores: ["store.com"] }, mock);
        expect(summary.totalProducts).toBe(3);
    });

    it.each([{ maxTotalProducts: 0 }, { concurrency: 1.5 }, { minPrice: 50, maxPrice: 20 }])
        ("validates invalid run options before charging (%o)", async (options) => {
            const mock = services();
            await expect(runActor({ stores: ["store.com"], ...options }, mock)).rejects.toThrow();
            expect(mock.chargeStart).not.toHaveBeenCalled();
        });
});

describe("pay-per-event limits", () => {
    it("skips the start charge when it would exceed the budget", async () => {
        const mock = services();
        mock.startCapacity = 0;
        const summary = await runActor({ stores: ["store.com"] }, mock);
        expect(summary).toMatchObject({ totalProducts: 0, stopReason: "eventChargeLimitReached" });
        expect(mock.get).not.toHaveBeenCalled();
        expect(mock.chargeStart).not.toHaveBeenCalled();
        expect(mock.writeSummary).toHaveBeenCalledExactlyOnceWith(summary);
    });

    it("stops before fetching when only the start charge fits", async () => {
        const mock = services();
        mock.chargeStart.mockResolvedValue(charge(1, true, 0));
        const summary = await runActor({ stores: ["store.com"] }, mock);
        expect(summary.stopReason).toBe("eventChargeLimitReached");
        expect(mock.get).not.toHaveBeenCalled();
        expect(mock.pushProducts).not.toHaveBeenCalled();
    });

    it("caps batch length by the remaining product budget even if another start would not fit", async () => {
        const mock = services();
        mock.chargeStart.mockResolvedValue(charge(1, true, 2));
        mock.pushProducts.mockResolvedValue(charge(2, true, 0));
        const summary = await runActor({ stores: ["store.com"] }, mock);
        expect(mock.pushProducts.mock.calls[0][0]).toHaveLength(2);
        expect(summary).toMatchObject({ totalProducts: 2, averageDiscountPercent: 25, stopReason: "eventChargeLimitReached" });
    });

    it("counts the charged prefix of a trimmed batch and blocks other workers from writing", async () => {
        const mock = services();
        mock.pushProducts.mockResolvedValue(charge(1, true));
        const summary = await runActor({ stores: ["store.com", "store.ca", "unstarted.com"], concurrency: 2 }, mock);
        expect(mock.pushProducts).toHaveBeenCalledTimes(1);
        expect(productRequests(mock).every((url) => url.searchParams.get("page") === "1")).toBe(true);
        expect(mock.get.mock.calls.some(([url]) => url.host === "unstarted.com")).toBe(false);
        expect(summary).toMatchObject({
            totalProducts: 1, stopReason: "eventChargeLimitReached", averageDiscountPercent: 50,
        });
        expect(Object.values(summary.averagePriceByCurrency)).toEqual([20]);
        expect(mock.writeSummary).toHaveBeenCalledExactlyOnceWith(summary);
    });

    it("aborts in-flight storefront requests before writing the final summary", async () => {
        const mock = services();
        const fixture = mock.get.getMockImplementation()!;
        const aborted = vi.fn();
        mock.get.mockImplementation((url, signal) => {
            if (url.host !== "slow.com") return fixture(url);
            return new Promise((_, reject) => signal?.addEventListener("abort", () => {
                aborted();
                reject(signal.reason);
            }, { once: true }));
        });
        mock.pushProducts.mockResolvedValue(charge(1, true, 0));
        await runActor({ stores: ["store.com", "slow.com"], concurrency: 2 }, mock);
        expect(aborted).toHaveBeenCalledTimes(2);
        expect(mock.writeSummary).toHaveBeenCalledWith(expect.objectContaining({
            stores: [expect.objectContaining({ status: "stopped" }), expect.objectContaining({ status: "stopped" })],
        }));
    });

    it("fails and preserves a summary when a dataset write fails", async () => {
        const mock = services();
        mock.pushProducts.mockRejectedValue(new Error("dataset unavailable"));
        await expect(runActor({ stores: ["store.com", "store.ca"] }, mock)).rejects.toThrow("dataset unavailable");
        expect(mock.pushProducts).toHaveBeenCalledTimes(1);
        expect(mock.writeSummary).toHaveBeenCalledWith(expect.objectContaining({ stopReason: "error", totalProducts: 0 }));
    });
});
