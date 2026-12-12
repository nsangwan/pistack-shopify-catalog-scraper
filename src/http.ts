import { lookup } from "node:dns";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";

function isPublicAddress(address: string): boolean {
    return ipaddr.process(address).range() === "unicast";
}

// Check the addresses used by the connection itself, including after redirects.
export function createHttpClient() {
    const dispatcher = new Agent({
        connect: {
            lookup(hostname, options, callback) {
                lookup(hostname, { ...options, all: true }, (error, addresses) => {
                    if (error) return callback(error, "");
                    const allowed = addresses.filter(({ address }) => isPublicAddress(address));
                    if (allowed.length === 0) {
                        return callback(new Error("Storefront must resolve to a public address"), "");
                    }
                    if (options.all) return callback(null, allowed);
                    callback(null, allowed[0].address, allowed[0].family);
                });
            },
        },
    });

    return {
        async get(url: URL, signal?: AbortSignal): Promise<JsonResponse> {
            const timeout = AbortSignal.timeout(20_000);
            const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
            for (let redirects = 0; redirects <= 5; redirects++) {
                validateUrl(url);
                const options = {
                    dispatcher,
                    redirect: "manual" as const,
                    headers: { accept: "application/json" },
                    signal: requestSignal,
                };
                const response = await fetch(url, options);
                if ([301, 302, 303, 307, 308].includes(response.status)) {
                    const location = response.headers.get("location");
                    await response.body?.cancel();
                    if (!location) throw new Error(`${url.pathname} returned a redirect without a Location`);
                    url = new URL(location, url);
                    continue;
                }
                if (!response.ok) {
                    await response.body?.cancel();
                    throw new Error(`${url.pathname} returned HTTP ${response.status}`);
                }
                let data: unknown;
                try {
                    data = await response.json();
                } catch (error) {
                    if (error instanceof SyntaxError) throw new Error(`${url.pathname} did not return JSON`);
                    throw error;
                }
                return { status: response.status, data };
            }
            throw new Error("Too many storefront redirects");
        },
        close: () => dispatcher.close(),
    };
}

function validateUrl(url: URL): void {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("Use a public HTTP(S) storefront URL without credentials");
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (ipaddr.isValid(host) && !isPublicAddress(host)) {
        throw new Error("Storefront must use a public address");
    }
}

export function normalizeOrigin(input: string): URL {
    const value = input.trim();
    if (!value) throw new Error("Storefront URL is empty");
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    validateUrl(url);
    return new URL(url.origin);
}

export interface JsonResponse {
    status: number;
    data: unknown;
}

export type GetJson = (url: URL, signal?: AbortSignal) => Promise<JsonResponse>;

export function errorMessage(error: unknown): string {
    if (!(error instanceof Error)) return String(error);
    return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}
