import { parseDocument } from "htmlparser2";
import type { Product, ShopifyProduct, ShopifyVariant, StoreMetadata, Variant } from "./types.js";

type HtmlNode = ReturnType<typeof parseDocument>["children"][number];

const blockTags = new Set([
    "address", "article", "aside", "blockquote", "br", "caption", "dd", "div", "dl", "dt",
    "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header",
    "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody", "td", "th", "tr", "ul",
]);

export function stripHtml(html: string): string {
    const stack: (HtmlNode | " ")[] = [...parseDocument(html).children].reverse();
    const text: string[] = [];
    while (stack.length) {
        const node = stack.pop()!;
        if (node === " ") text.push(node);
        else if (node.type === "text") text.push(node.data);
        else if (node.type === "tag" && !["template", "noscript"].includes(node.name)) {
            if (blockTags.has(node.name)) {
                text.push(" ");
                stack.push(" ");
            }
            for (let index = node.children.length - 1; index >= 0; index--) stack.push(node.children[index]);
        }
    }
    return text.join("").replace(/\s+/gu, " ").trim();
}

function price(value: ShopifyVariant["price"]): number | null {
    if (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
    if (typeof value !== "string" && typeof value !== "number") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
}

export function normalizeProduct(
    source: ShopifyProduct,
    origin: URL,
    metadata: StoreMetadata,
    options: { includeDescription: boolean; includeVariants: boolean; scrapedAt: string },
): Product {
    const variants: Variant[] = (Array.isArray(source.variants) ? source.variants : []).filter(Boolean).map((variant) => ({
        id: String(variant.id),
        title: variant.title ?? "",
        sku: variant.sku ?? null,
        price: price(variant.price),
        compareAtPrice: price(variant.compare_at_price),
        available: variant.available === true,
        option1: variant.option1 ?? null,
        option2: variant.option2 ?? null,
        option3: variant.option3 ?? null,
        grams: variant.grams ?? null,
        requiresShipping: variant.requires_shipping ?? null,
    }));

    let priceMin: number | null = null;
    let priceMax: number | null = null;
    let compareAtPriceMax: number | null = null;
    let discount = 0;
    let availableVariantCount = 0;
    for (const variant of variants) {
        const { price: current, compareAtPrice: compare } = variant;
        if (variant.available) availableVariantCount++;
        if (current !== null) {
            priceMin = Math.min(priceMin ?? current, current);
            priceMax = Math.max(priceMax ?? current, current);
        }
        if (compare !== null) compareAtPriceMax = Math.max(compareAtPriceMax ?? compare, compare);
        if (current !== null && compare !== null && compare > current) {
            discount = Math.max(discount, ((compare - current) / compare) * 100);
        }
    }

    const tags = Array.isArray(source.tags) ? source.tags
        : typeof source.tags === "string" ? source.tags.split(",") : [];
    const images = Array.isArray(source.images) ? source.images : [];
    const imageUrls = [...new Set(images.flatMap((image) => {
        if (typeof image?.src !== "string" || !image.src.trim()) return [];
        const url = URL.canParse(image.src, origin) ? new URL(image.src, origin) : undefined;
        return url && ["http:", "https:"].includes(url.protocol) ? [url.href] : [];
    }))];
    const productId = String(source.id);

    return {
        id: `${origin.host}:${productId}`,
        storeDomain: origin.host,
        storeName: metadata.name ?? origin.host,
        currency: metadata.currency,
        productId,
        handle: source.handle,
        title: source.title,
        url: new URL(`/products/${encodeURIComponent(source.handle)}`, origin).href,
        vendor: source.vendor ?? null,
        productType: source.product_type ?? null,
        tags: [...new Set(tags.filter((tag) => typeof tag === "string").map((tag) => tag.trim()).filter(Boolean))],
        priceMin,
        priceMax,
        compareAtPriceMax,
        discountPercentMax: Math.round(discount * 100) / 100,
        onSale: discount > 0,
        available: availableVariantCount > 0,
        variantCount: variants.length,
        availableVariantCount,
        ...(options.includeVariants ? { variants } : {}),
        primaryImageUrl: imageUrls[0] ?? null,
        imageUrls,
        ...(options.includeDescription ? { descriptionText: stripHtml(source.body_html ?? "") } : {}),
        createdAt: source.created_at ?? null,
        updatedAt: source.updated_at ?? null,
        publishedAt: source.published_at ?? null,
        scrapedAt: options.scrapedAt,
    };
}
