/**
 * Catalog revalidation (CACHE-3): the request input a catalog's ETag is held under, and which
 * values can be kept and sent back. Imports nothing, so the HTTP client and the catalog cache
 * both read it without a cycle between them.
 */

/**
 * What every request sends as `X-Langsys-Capabilities`. It changes the catalog the API
 * answers, so it is one of the inputs a catalog's ETag is held under.
 */
export const CATALOG_CAPABILITIES = 'icu';

/**
 * Whether a value can be kept and sent back as an ETag: visible ASCII of at most 1024
 * characters, as langsys-php keeps. A control character would end the header line, and
 * `fetch` refuses such a header outright. Nothing else is read out of the value.
 */
export function isSendableEtag(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 1024 && /^[\x21-\x7e]+$/.test(value);
}
