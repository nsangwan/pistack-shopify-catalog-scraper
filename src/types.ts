export interface ActorInput {
    stores: string[];
    collectionHandles?: string[];
    searchQuery?: string;
    vendors?: string[];
    tags?: string[];
    inStockOnly?: boolean;
    onSaleOnly?: boolean;
    minPrice?: number;
    maxPrice?: number;
    includeDescription?: boolean;
    includeVariants?: boolean;
    maxProductsPerStore?: number;
    maxTotalProducts?: number;
    concurrency?: number;
}

export interface ShopifyVariant {
    id: number | string;
    title?: string;
    sku?: string | null;
    price?: string | number | null;
    compare_at_price?: string | number | null;
    available?: boolean;
    option1?: string | null;
    option2?: string | null;
    option3?: string | null;
    grams?: number;
    requires_shipping?: boolean;
}

export interface ShopifyProduct {
    id: number | string;
    handle: string;
    title: string;
    body_html?: string | null;
    vendor?: string | null;
    product_type?: string | null;
    tags?: string[] | string;
    variants?: ShopifyVariant[];
    images?: { src: string }[];
    created_at?: string | null;
    updated_at?: string | null;
    published_at?: string | null;
}

export interface StoreMetadata {
    name: string | null;
    currency: string | null;
    country: string | null;
    domain: string | null;
}

export interface Collection {
    handle: string;
    title: string;
    productCount: number | null;
}

export interface Variant {
    id: string;
    title: string;
    sku: string | null;
    price: number | null;
    compareAtPrice: number | null;
    available: boolean;
    option1: string | null;
    option2: string | null;
    option3: string | null;
    grams: number | null;
    requiresShipping: boolean | null;
}

export interface Product {
    id: string;
    storeDomain: string;
    storeName: string;
    currency: string | null;
    productId: string;
    handle: string;
    title: string;
    url: string;
    vendor: string | null;
    productType: string | null;
    tags: string[];
    priceMin: number | null;
    priceMax: number | null;
    compareAtPriceMax: number | null;
    discountPercentMax: number;
    onSale: boolean;
    available: boolean;
    variantCount: number;
    availableVariantCount: number;
    variants?: Variant[];
    primaryImageUrl: string | null;
    imageUrls: string[];
    descriptionText?: string;
    createdAt: string | null;
    updatedAt: string | null;
    publishedAt: string | null;
    scrapedAt: string;
}
