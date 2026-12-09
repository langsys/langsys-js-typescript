import { canonicalizeLocale } from './locale.js';
import { createSignal } from './signal.js';
import type { HttpResponse, ResponseObject } from './types/api.js';
import type { iLangsysConfig, WriteGrant } from './types/config.js';
import { logger } from './logger.js';
import { activeScope } from './scope-context.js';
import { CATALOG_CAPABILITIES, isSendableEtag } from './catalog-etag.js';

type Method = 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT';

/**
 * The client has no credentials (WIRE-4): `init()` was refused for a missing project id,
 * API key or locale store, or was never called. An explicit write throws this rather than
 * sending, and so does `t()` under `requireCredentials`. A read renders source text instead,
 * and a call whose result reports a skipped write resolves skipped with reason
 * `not-configured`, since a component reaches it and a component path never throws.
 */
export class LangsysConfigurationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LangsysConfigurationError';
    }
}

/** The production API, which the client calls unless pointed elsewhere (`apiUrl` in `init()`). */
export const DEFAULT_API_URL = 'https://api.langsys.dev/api';

/**
 * What a request sends under (SRV-2): a project id and API key, with the write grant that
 * goes with them. The module-wide ones are what `init()` set; a request scope may carry
 * its own.
 */
export interface ApiCredentials {
    readonly projectid: string;
    readonly key: string;
    readonly writeGrant?: WriteGrant;
}

export interface SendOptions {
    /**
     * Let the request outlive the page that started it (`fetch` keepalive).
     * Used for the teardown flush, where the document is being torn down and a
     * normal request would be cancelled with it.
     *
     * NOT `navigator.sendBeacon`, which is the usual answer to this problem but
     * cannot carry custom headers — our authorization is `x-Authorization`, so
     * a beacon would be rejected. `keepalive` supports headers and survives
     * teardown; the trade is a ~64KB body cap across in-flight keepalive
     * requests, which is why the teardown path chunks conservatively.
     */
    keepalive?: boolean;
    /**
     * Send under these credentials. Without them a request sends under those of the
     * request scope the calling code runs in, and outside every scope under the
     * module-wide ones (SRV-2). The page's own lanes pass the module-wide ones, so a page
     * request that starts inside a scope's async context still goes out under the page's key.
     */
    credentials?: ApiCredentials;
}

export interface CatalogFetchOptions extends SendOptions {
    /**
     * The ETag that came with the catalog the caller holds whole, for this project, locale and
     * request inputs (CACHE-3). It is sent as `If-None-Match`, byte for byte, and while it still
     * names the current catalog the API answers `304 Not Modified`: the answer then carries
     * `notModified: true` and no `data`. A value that is not visible ASCII of at most 1024
     * characters is not sent.
     */
    etag?: string;
}

/** A catalog answer: the envelope, with what its headers say about revalidation (CACHE-3). */
export interface CatalogResponse extends ResponseObject {
    /**
     * The ETag the catalog held now goes by: the answer's own, or on a `304` without one, the
     * one sent. Absent when a full answer carried none, or one that cannot be sent back.
     */
    etag?: string;
    /** The API answered `304 Not Modified`: the catalog named by the ETag sent is current. */
    notModified?: boolean;
}

/** A flag sent as a header, `true` or `false`; anything else is no answer. */
function headerFlag(value: string | null): boolean | undefined {
    const flag = value?.trim().toLowerCase();
    return flag === 'true' ? true : flag === 'false' ? false : undefined;
}

class LangsysAppAPIClass {
    private apiurl = DEFAULT_API_URL;
    public config: iLangsysConfig;

    constructor() {
        this.config = {
            projectid: '',
            key: '',
            sUserLocale: createSignal(''),
            baseLocale: 'en',
        };
    }

    public setup(config: iLangsysConfig) {
        if (config?.key && config?.projectid) {
            this.config = config;
        }
    }

    /** Forget the credentials: `init()` was refused for missing ones, so nothing may send under old ones. */
    public clearCredentials(): void {
        this.config = { ...this.config, projectid: '', key: '', writeGrant: undefined };
    }

    /** True when the module-wide credentials carry a write grant (in either form). */
    public hasWriteGrant(): boolean {
        return !!this.config.writeGrant;
    }

    /** The module-wide credentials `init()` set: the page's, and a scope's that was given none. */
    public moduleCredentials(): ApiCredentials {
        return this.config;
    }

    /** What a request made now sends under, unless it names its own (SRV-2): the active scope's, else the module-wide ones. */
    public currentCredentials(): ApiCredentials {
        return activeScope()?.credentials ?? this.config;
    }

    /**
     * Resolve the write grant a request sends with, calling the consumer's provider
     * if that is the configured form.
     *
     * The result is deliberately NOT cached — not here, not on the config
     * singleton. Grants are ~5 minute JWTs and per-user, while this client is
     * a process-wide singleton; in a long-lived SSR server one cached token
     * would be attached to every later user's requests. Resolving per request
     * is also what lets the host app refresh by simply returning a new token.
     */
    private async resolveWriteGrant(credentials: ApiCredentials): Promise<string | null> {
        const grant = credentials.writeGrant;
        if (!grant) return null;
        try {
            const token = typeof grant === 'function' ? await grant() : grant;
            return typeof token === 'string' && token.length > 0 ? token : null;
        } catch (err) {
            // A throwing provider must not take the request down with it —
            // the session simply proceeds without a grant (read-only).
            logger.warn('LangsysAppAPI: writeGrant provider threw; sending request without a grant', err);
            return null;
        }
    }

    /** Build request headers fresh per call. Never memoized — see `resolveWriteGrant`. */
    private async buildHeaders(credentials: ApiCredentials): Promise<Record<string, string>> {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json; charset=utf-8',
            'x-Authorization': credentials.key,
            // Declare ICU MessageFormat rendering so the server sends raw ICU
            // (plural/select) instead of flat-template downgrades. Pre-ICU
            // builds omit this header and keep receiving flat strings.
            'X-Langsys-Capabilities': CATALOG_CAPABILITIES,
        };

        // Sent on every request, not just writes: the grant is what the server
        // uses to compute `write_enabled`, which comes back on
        // `authorize-project` and on every catalog fetch.
        const grant = await this.resolveWriteGrant(credentials);
        if (grant) headers['X-Write-Grant'] = grant;

        return headers;
    }

    /** Optional hook to point the client at a different API host. */
    public setBaseUrl(url: string) {
        this.apiurl = url.replace(/\/$/, '');
    }

    public async validate(config: iLangsysConfig) {
        this.setup(config);
        return await this.get('authorize-project/[projectid]', {}, { credentials: this.config });
    }

    /**
     * The flat catalog for a locale. Given the ETag of the catalog held (`etag`), it asks
     * whether that catalog is still current, and a `304` answers `notModified: true` with the
     * write decision and discovery policy read from the answer's headers, since a 304 has no
     * envelope (CACHE-3).
     */
    public async getTranslations(locale: string, opts: CatalogFetchOptions = {}): Promise<CatalogResponse> {
        const { etag, ...sendOptions } = opts;
        const credentials = sendOptions.credentials ?? this.currentCredentials();
        // The CLDR-compliant backend keys catalogs by canonical BCP 47 tags.
        return await this.send(
            'GET',
            'translations',
            { project_id: credentials.projectid, locale: canonicalizeLocale(locale) },
            { ...sendOptions, credentials },
            { ifNoneMatch: isSendableEtag(etag) ? etag : undefined }
        );
    }

    /**
     * Register phrases and/or content blocks via the current unified endpoint.
     * Each item carries `type: 'phrase' | 'content_block'`. Replaces the
     * deprecated `projects/{id}/tokens` and `projects/{id}/content-blocks` routes.
     */
    public async createTranslatableItems(items: Array<Record<string, unknown>>, opts: SendOptions = {}) {
        const credentials = opts.credentials ?? this.currentCredentials();
        return await this.post(
            'translatable-items',
            {
                project_id: credentials.projectid,
                translatable_items: items,
            },
            { ...opts, credentials },
        );
    }

    /**
     * Report that a page appears to contain unregistered content: its URL,
     * which Langsys records. On an `ip_write` key Langsys may then render the
     * page itself, from addresses the key trusts, and that render's SDK
     * registers what it shows; the report itself carries no content.
     *
     * URL only — never a phrase payload. This is the read-only lane: anonymous
     * callers can say "look here", never "store this". Answers 204 whether or
     * not the hint is acted on, deliberately so it can't be used as an oracle
     * for key validity or registration state. No `project_id`: the key already
     * resolves to exactly one project server-side.
     */
    public async postDiscoveryHint(pageUrl: string, opts: SendOptions = {}) {
        return await this.post('discovery/hint', { page_url: pageUrl }, opts);
    }

    public async post(path: string, data: Record<string, unknown> = {}, opts: SendOptions = {}): Promise<ResponseObject> {
        return await this.send('POST', path, data, opts);
    }
    public async get(path: string, data: Record<string, unknown> = {}, opts: SendOptions = {}): Promise<ResponseObject> {
        return await this.send('GET', path, data, opts);
    }
    public async delete(path: string, data: Record<string, unknown> = {}, opts: SendOptions = {}): Promise<ResponseObject> {
        return await this.send('DELETE', path, data, opts);
    }
    public async patch(path: string, data: Record<string, unknown> = {}, opts: SendOptions = {}): Promise<ResponseObject> {
        return await this.send('PATCH', path, data, opts);
    }
    public async put(path: string, data: Record<string, unknown> = {}, opts: SendOptions = {}): Promise<ResponseObject> {
        return await this.send('PUT', path, data, opts);
    }

    /**
     * `catalog` marks the flat catalog read: its answer's ETag is read, and with `ifNoneMatch`
     * it is a conditional read, whose `304` is a success (CACHE-3).
     */
    private async send(
        method: Method,
        path: string,
        data: Record<string, unknown> = {},
        opts: SendOptions = {},
        catalog?: { ifNoneMatch?: string },
    ): Promise<CatalogResponse> {
        // Resolved before anything is awaited, so the request goes out under the scope that
        // made it however the renders around it interleave (SRV-2).
        const credentials = opts.credentials ?? this.currentCredentials();
        if (!credentials.projectid || !credentials.key) {
            // WIRE-4: an explicit write without credentials is a programming error and says
            // so. A read answers with the error envelope below and never throws.
            if (method !== 'GET') {
                throw new LangsysConfigurationError(
                    `Langsys is not configured: cannot ${method} ${path} without a project id and an API key. Call LangsysApp.init() with both first.`
                );
            }
            return {
                status: false,
                errors: ['Missing projectid or API key in configuration'],
                http: {
                    status: 0,
                    statusText: 'Configuration Error',
                    url: `${this.apiurl}/${path}`,
                    data: JSON.stringify(data),
                },
            };
        }

        // API calls should not include a leading slash.
        if (path.startsWith('/')) path = path.substring(1);

        // Replace [projectid] token with the project id the request sends under.
        if (path.includes('/[projectid]')) {
            path = path.replaceAll('/[projectid]', `/${credentials.projectid}`);
        }

        try {
            const querystring =
                method === 'GET'
                    ? '?' + new URLSearchParams(data as Record<string, string>).toString()
                    : '';

            const headers = await this.buildHeaders(credentials);
            // Set by the core itself, so a browser's HTTP cache steps aside for this request
            // and hands the 304 through rather than answering it from its own copy.
            if (catalog?.ifNoneMatch !== undefined) headers['If-None-Match'] = catalog.ifNoneMatch;

            const query = await fetch(`${this.apiurl}/${path}${querystring === '?' ? '' : querystring}`, {
                headers,
                method,
                body: method === 'GET' ? undefined : JSON.stringify(data),
                keepalive: opts.keepalive || undefined,
            });

            // A 304 has no body and is not `ok`, so it is read before both. It keeps a catalog
            // only when one was named; answering an unconditional read, it leaves nothing.
            if (query.status === 304) {
                const http: HttpResponse = { status: 304, statusText: query.statusText, url: query.url, data: JSON.stringify(data) };
                if (catalog?.ifNoneMatch === undefined) {
                    logger.warn('LangsysAppAPI: answered 304 Not Modified to a request that named no catalog', http);
                    return { status: false, errors: ['HTTP 304: Not Modified, but no catalog was named'], http };
                }
                const answered = query.headers.get('ETag');
                const notModified: CatalogResponse = {
                    status: true,
                    notModified: true,
                    etag: isSendableEtag(answered) ? answered : catalog.ifNoneMatch,
                    http,
                };
                // A 304 has no envelope: its flags are its headers. A missing write header is
                // left absent, which the write decision reads as not write-enabled (GATE-8).
                const write = headerFlag(query.headers.get('X-Langsys-Write-Enabled'));
                if (write !== undefined) notModified.write_enabled = write;
                const baseOnly = headerFlag(query.headers.get('X-Langsys-Discovery-Base-Locale-Only'));
                if (baseOnly !== undefined) notModified.discovery_base_locale_only = baseOnly;
                return notModified;
            }

            // 204 is a real success shape here — `discovery/hint` always answers
            // 204 with a genuinely empty body and no content-type header at all,
            // so parse on status rather than sniffing for JSON. An unconditional
            // .json() would throw on it.
            const responseData: CatalogResponse =
                query.status === 204 || query.headers.get('content-length') === '0'
                    ? { status: query.ok }
                    : ((await query.json()) as CatalogResponse);
            const http: HttpResponse = {
                status: query.status,
                statusText: query.statusText,
                url: query.url,
                data: JSON.stringify(data),
            };
            responseData.http = http;

            if (!query.ok) {
                logger.warn('LangsysAppAPI failed to query', responseData);
                return {
                    status: false,
                    errors: [`HTTP ${query.status}: ${query.statusText}`],
                    data: responseData,
                    http,
                };
            }

            // The catalog's ETag, kept only when it can be sent back. A body member of that
            // name is never one: the ETag is the header alone.
            if (catalog) {
                delete responseData.etag;
                delete responseData.notModified;
                const etag = query.headers.get('ETag');
                if (isSendableEtag(etag)) responseData.etag = etag;
            }

            return responseData;
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : 'Unknown error occurred';
            logger.error('LangsysAppAPI Error:', errorMessage);
            logger.error('Request details:', {
                method,
                url: `${this.apiurl}/${path}`,
                data,
            });
            return {
                status: false,
                errors: ['Error communicating with API Server', errorMessage],
                http: {
                    status: 0,
                    statusText: 'Network Error',
                    url: `${this.apiurl}/${path}`,
                    data: JSON.stringify(data),
                },
            };
        }
    }
}

export const LangsysAppAPI = new LangsysAppAPIClass();
export default LangsysAppAPI;
