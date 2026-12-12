import type { ActorInput, Product } from "./types.js";

const fold = (value: string) => value.trim().toLowerCase();

export function createProductFilter(input: ActorInput): (product: Product) => boolean {
    const query = fold(input.searchQuery ?? "");
    const vendors = new Set((input.vendors ?? []).map(fold).filter(Boolean));
    const tags = new Set((input.tags ?? []).map(fold).filter(Boolean));
    return (product) => {
        if (input.inStockOnly && !product.available) return false;
        if (input.onSaleOnly && !product.onSale) return false;
        if (input.minPrice !== undefined && (product.priceMin === null || product.priceMin < input.minPrice)) return false;
        if (input.maxPrice !== undefined && (product.priceMin === null || product.priceMin > input.maxPrice)) return false;
        if (vendors.size && !vendors.has(fold(product.vendor ?? ""))) return false;
        if (tags.size && !product.tags.some((tag) => tags.has(fold(tag)))) return false;
        return !query || [product.title, product.handle, product.vendor, product.productType, ...product.tags, product.descriptionText]
            .some((value) => value?.toLowerCase().includes(query));
    };
}
