import type { ChargeResult } from "apify";
import { createProductFilter } from "./filters.js";
import { errorMessage, normalizeOrigin, type GetJson } from "./http.js";
import { normalizeProduct } from "./normalize.js";
import { getCollections, getMetadata, getProductPages } from "./shopify.js";
import type { ActorInput, Collection, Product, StoreMetadata } from "./types.js";

export const START_EVENT = "actor-start";
export const PRODUCT_EVENT = "product-extracted";

interface RunServices {
    get: GetJson;
    isPayPerEvent: boolean;
    startCapacity: number;
    chargeStart: () => Promise<ChargeResult>;
    pushProducts: (batch: Product[]) => Promise<ChargeResult>;
    writeSummary: (summary: Summary) => Promise<void>;
}

interface StoreStats {
    storeUrl: string;
    storeDomain: string | null;
    metadata: StoreMetadata | null;
    collections: Collection[];
    status: "pending" | "running" | "completed" | "partial" | "error" | "stopped" | "skipped";
    pagesRead: number;
    productsScanned: number;
    productsMatched: number;
    productsExtracted: number;
    averagePrice: number | null;
    averageDiscountPercent: number | null;
    warnings: string[];
    errors: string[];
}

interface Summary {
    startedAt: string;
    finishedAt: string;
    stopReason: "completed" | "maxTotalProducts" | "eventChargeLimitReached" | "error";
    totalProducts: number;
    averageDiscountPercent: number | null;
    averagePriceByCurrency: Record<string, number>;
    stores: StoreStats[];
}

interface PriceTotals {
    count: number;
    sum: number;
}

function average(sum: number, count: number): number | null {
    return count ? Math.round(sum / count * 100) / 100 : null;
}

function validateInput(input: ActorInput) {
    if (!input || !Array.isArray(input.stores) || input.stores.length === 0) {
        throw new Error("Provide at least one storefront in stores");
    }
    for (const list of [input.stores, input.collectionHandles, input.vendors, input.tags]) {
        if (list !== undefined && (!Array.isArray(list) || list.some((entry) => typeof entry !== "string"))) {
            throw new Error("stores, collectionHandles, vendors, and tags must be arrays of strings");
        }
    }
    for (const [key, value] of Object.entries({
        includeDescription: input.includeDescription,
        includeVariants: input.includeVariants,
        inStockOnly: input.inStockOnly,
        onSaleOnly: input.onSaleOnly,
    })) {
        if (value !== undefined && typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
    }
    if (input.searchQuery !== undefined && typeof input.searchQuery !== "string") {
        throw new Error("searchQuery must be a string");
    }
    const { minPrice, maxPrice } = input;
    for (const bound of [minPrice, maxPrice]) {
        if (bound !== undefined && (!Number.isFinite(bound) || bound < 0)) {
            throw new Error("Price boundaries must be non-negative numbers");
        }
    }
    if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
        throw new Error("minPrice cannot exceed maxPrice");
    }

    const options = {
        maxProductsPerStore: input.maxProductsPerStore === undefined ? 1000 : input.maxProductsPerStore,
        maxTotalProducts: input.maxTotalProducts === undefined ? 5000 : input.maxTotalProducts,
        concurrency: input.concurrency === undefined ? 4 : input.concurrency,
    };
    for (const [key, value] of Object.entries(options)) {
        if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${key} must be a positive integer`);
    }
    const handles = [...new Set((input.collectionHandles ?? []).map((value) => value.trim()).filter(Boolean))];
    if (handles.some((handle) => handle === "." || handle === "..")) throw new Error("Invalid collection handle");
    return { ...options, handles };
}

export async function runActor(input: ActorInput, services: RunServices): Promise<Summary> {
    const { maxProductsPerStore, maxTotalProducts, concurrency, handles } = validateInput(input);
    const filter = createProductFilter(input);
    const includeDescription = input.includeDescription ?? true;
    const includeVariants = input.includeVariants ?? true;
    const controller = new AbortController();
    const { signal } = controller;
    const summary: Summary = {
        startedAt: new Date().toISOString(),
        finishedAt: "",
        stopReason: "completed",
        totalProducts: 0,
        averageDiscountPercent: null,
        averagePriceByCurrency: {},
        stores: input.stores.map((storeUrl) => ({
            storeUrl,
            storeDomain: null,
            metadata: null,
            collections: [],
            status: "pending",
            pagesRead: 0,
            productsScanned: 0,
            productsMatched: 0,
            productsExtracted: 0,
            averagePrice: null,
            averageDiscountPercent: null,
            warnings: [],
            errors: [],
        })),
    };
    const storeDomains = new Set<string>();
    const currencyTotals = new Map<string, PriceTotals>();
    let discountSum = 0;
    let remainingCharges = Infinity;
    let nextStore = 0;
    let writes = Promise.resolve();
    let failed = false;
    let failure: unknown;

    function stop(reason: Summary["stopReason"]) {
        summary.stopReason = reason;
        controller.abort();
    }

    function storeBatch(stats: StoreStats, products: Product[], prices: PriceTotals, discounts: PriceTotals) {
        // Serialize the budget check, write, and accounting across all store workers.
        const write = writes.then(async () => {
            if (signal.aborted || products.length === 0) return;
            const count = Math.min(maxTotalProducts - summary.totalProducts, remainingCharges);
            const batch = products.slice(0, count);
            try {
                const result = await services.pushProducts(batch);
                const written = services.isPayPerEvent ? Math.min(batch.length, result.chargedCount) : batch.length;
                for (const product of batch.slice(0, written)) {
                    discounts.sum += product.discountPercentMax;
                    discounts.count++;
                    discountSum += product.discountPercentMax;
                    if (product.priceMin === null) continue;
                    prices.sum += product.priceMin;
                    prices.count++;
                    if (product.currency) {
                        const totals = currencyTotals.get(product.currency) ?? { count: 0, sum: 0 };
                        totals.sum += product.priceMin;
                        totals.count++;
                        currencyTotals.set(product.currency, totals);
                    }
                }
                stats.productsExtracted += written;
                summary.totalProducts += written;
                remainingCharges = result.chargeableWithinLimit[PRODUCT_EVENT] ?? remainingCharges - written;
                if (result.eventChargeLimitReached || written < batch.length || remainingCharges === 0) {
                    stop("eventChargeLimitReached");
                } else if (summary.totalProducts >= maxTotalProducts) {
                    stop("maxTotalProducts");
                }
            } catch (error) {
                stats.errors.push(errorMessage(error));
                failed = true;
                failure = error;
                stop("error");
            }
        });
        writes = write;
        return write;
    }

    async function scrapeStore(stats: StoreStats) {
        let origin: URL;
        try {
            origin = normalizeOrigin(stats.storeUrl);
        } catch (error) {
            stats.status = "error";
            stats.errors.push(errorMessage(error));
            return;
        }
        stats.storeDomain = origin.host;
        if (storeDomains.has(origin.host)) {
            stats.status = "skipped";
            stats.warnings.push("Duplicate storefront");
            return;
        }
        storeDomains.add(origin.host);
        stats.status = "running";
        const [meta, collections] = await Promise.allSettled([
            getMetadata(services.get, origin, signal),
            getCollections(services.get, origin, signal),
        ]);
        if (meta.status === "fulfilled") stats.metadata = meta.value;
        else if (!signal.aborted) stats.warnings.push(errorMessage(meta.reason));
        if (collections.status === "fulfilled") stats.collections = collections.value;
        else if (!signal.aborted) stats.warnings.push(errorMessage(collections.reason));
        const metadata = stats.metadata ?? { name: null, currency: null, country: null, domain: null };

        const seen = new Set<string>();
        const prices = { count: 0, sum: 0 };
        const discounts = { count: 0, sum: 0 };
        let successfulEndpoints = 0;
        for (const handle of handles.length ? handles : [undefined]) {
            if (signal.aborted || stats.productsExtracted >= maxProductsPerStore) break;
            try {
                for await (const page of getProductPages(services.get, origin, handle, signal)) {
                    if (signal.aborted) break;
                    stats.pagesRead++;
                    const batch: Product[] = [];
                    const slots = maxProductsPerStore - stats.productsExtracted;
                    for (const raw of page) {
                        const id = String(raw.id);
                        if (seen.has(id)) continue;
                        seen.add(id);
                        stats.productsScanned++;
                        const product = normalizeProduct(raw, origin, metadata, {
                            includeDescription: includeDescription || Boolean(input.searchQuery?.trim()),
                            includeVariants,
                            scrapedAt: new Date().toISOString(),
                        });
                        if (!filter(product)) continue;
                        if (!includeDescription) delete product.descriptionText;
                        batch.push(product);
                        stats.productsMatched++;
                        if (batch.length === slots) break;
                    }
                    await storeBatch(stats, batch, prices, discounts);
                    if (signal.aborted || stats.productsExtracted >= maxProductsPerStore) break;
                }
                if (!signal.aborted) successfulEndpoints++;
            } catch (error) {
                if (!signal.aborted) stats.errors.push(errorMessage(error));
            }
        }
        stats.averagePrice = average(prices.sum, prices.count);
        stats.averageDiscountPercent = average(discounts.sum, discounts.count);
        if (stats.errors.length) {
            stats.status = successfulEndpoints || stats.productsExtracted ? "partial" : "error";
        } else {
            stats.status = signal.aborted && stats.productsExtracted < maxProductsPerStore ? "stopped" : "completed";
        }
    }

    try {
        if (services.isPayPerEvent && services.startCapacity < 1) {
            stop("eventChargeLimitReached");
        } else {
            const result = await services.chargeStart();
            remainingCharges = result.chargeableWithinLimit[PRODUCT_EVENT] ?? Infinity;
            if ((services.isPayPerEvent && result.chargedCount < 1) || remainingCharges === 0) {
                stop("eventChargeLimitReached");
            }
        }
        if (!signal.aborted) {
            const worker = async () => {
                while (!signal.aborted && nextStore < summary.stores.length) {
                    await scrapeStore(summary.stores[nextStore++]);
                }
            };
            await Promise.all(Array.from({ length: Math.min(concurrency, summary.stores.length) }, worker));
        }
    } catch (error) {
        failed = true;
        failure = error;
        stop("error");
    }

    for (const store of summary.stores) {
        if (store.status === "pending") store.status = "skipped";
    }
    summary.finishedAt = new Date().toISOString();
    summary.averageDiscountPercent = average(discountSum, summary.totalProducts);
    summary.averagePriceByCurrency = Object.fromEntries(
        [...currencyTotals].map(([currency, totals]) => [currency, average(totals.sum, totals.count)]),
    ) as Record<string, number>;
    await services.writeSummary(summary);
    if (failed) throw failure;
    return summary;
}
