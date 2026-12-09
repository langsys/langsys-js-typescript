import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { iCategories } from '../src/types/translations.js';

/**
 * CACHE-3's parts the API cannot produce, proven at the transport seam and over a storage stand-in
 * (`contract-catalog-revalidation` grades the rule against the API itself).
 *
 * The API always answers a 304 with an ETag and both flag headers, and only with an ETag fetch can
 * send, so what the client does with a 304 missing either, or with an ETag it cannot send back,
 * is shown here with `fetch` stubbed. A full storage quota and a catalog replaced while its
 * revalidation is in flight are shown here too.
 */

const SCOPE = 'proj-a:es-es';
const CATALOG_KEY = `langsys:translations:${SCOPE}`;
const ETAG_KEY = `langsys:translations-etag:${SCOPE}`;

function catalog(text: string): iCategories {
    return {
        __uncategorized__: { __category__: '__uncategorized__', __symbol__: '__uncategorized__' },
        UI: { __category__: 'UI', __symbol__: 'UI', Hello: text },
    } as unknown as iCategories;
}

const record = (etag: string, over: Record<string, unknown> = {}) => JSON.stringify({ scope: SCOPE, etag, capabilities: 'icu', retired: null, ...over });

/** A localStorage stand-in whose contents each test controls; `refuse` names keys whose writes throw, as a full quota does. */
function installStorage(seed: Record<string, string> = {}, opts: { refuse?: (key: string, value: string) => boolean; noRemove?: boolean } = {}) {
    const data: Record<string, string> = { ...seed };
    const storage: Record<string, unknown> = {
        getItem: (k: string) => (k in data ? data[k]! : null),
        setItem: (k: string, v: string) => {
            if (opts.refuse?.(k, v)) throw new Error('QuotaExceededError');
            data[k] = v;
        },
    };
    if (!opts.noRemove) storage.removeItem = (k: string) => void delete data[k];
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {}, location: { href: 'https://site.local/p' }, localStorage: storage });
    vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
    return data;
}

/** A fresh module graph: a page load. */
async function freshLoad() {
    vi.resetModules();
    return {
        api: await import('../src/api.js'),
        stores: await import('../src/stores.js'),
        signal: await import('../src/signal.js'),
        translations: await import('../src/translations.js'),
    };
}

type Load = Awaited<ReturnType<typeof freshLoad>>;

function stubFetch(response: { status: number; headers?: Record<string, string>; body?: unknown }) {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        statusText: response.status === 304 ? 'Not Modified' : 'OK',
        url: 'http://test/api/translations',
        headers: new Headers(response.headers ?? {}),
        json: async () => {
            if (response.body === undefined) throw new SyntaxError('Unexpected end of JSON input');
            return response.body;
        },
    }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

function configure(load: Load) {
    load.api.LangsysAppAPI.setup({ projectid: 'proj-a', key: 'secret', sUserLocale: load.signal.createSignal('es-es'), baseLocale: 'en' });
    load.api.LangsysAppAPI.setBaseUrl('http://test/api');
}

const sentHeaders = (fetchMock: ReturnType<typeof stubFetch>) => (fetchMock.mock.calls[0]![1].headers ?? {}) as Record<string, string>;

beforeEach(() => {
    for (const m of ['log', 'warn', 'error', 'info', 'group', 'groupCollapsed', 'groupEnd'] as const) {
        vi.spyOn(console, m).mockImplementation(() => {});
    }
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
});

describe('CACHE-3 at the transport seam: what the catalog request sends', () => {
    it('sends the ETag held as If-None-Match, byte for byte, W/ prefix and quotes included', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        const fetchMock = stubFetch({ status: 304, headers: { ETag: 'W/"v1-abc"', 'X-Langsys-Write-Enabled': 'true' } });
        await load.api.LangsysAppAPI.getTranslations('es-es', { etag: 'W/"v1-abc"' });
        expect(sentHeaders(fetchMock)['If-None-Match']).toBe('W/"v1-abc"');
    });

    it('sends none without an ETag, and none for a value fetch could not send back', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        for (const etag of [undefined, '', '"a\nb"', '"a b"', `"${'x'.repeat(1023)}"`, '"ü"']) {
            const fetchMock = stubFetch({ status: 200, body: { status: true, data: {} } });
            await load.api.LangsysAppAPI.getTranslations('es-es', { etag });
            expect(sentHeaders(fetchMock), JSON.stringify(etag)).not.toHaveProperty('If-None-Match');
        }
    });

    it('asks for the catalog by project and locale alone, with nothing that defeats a cache: an answer, a 304 included, is never older than the last write', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        const fetchMock = stubFetch({ status: 200, body: { status: true, data: {} } });
        await load.api.LangsysAppAPI.getTranslations('es-es');
        const [url, init] = fetchMock.mock.calls[0]!;
        expect([...new URL(url).searchParams.entries()]).toEqual([
            ['project_id', 'proj-a'],
            ['locale', 'es-es'],
        ]);
        expect(Object.keys(sentHeaders(fetchMock)).map((name) => name.toLowerCase())).not.toContain('cache-control');
        expect(Object.keys(sentHeaders(fetchMock)).map((name) => name.toLowerCase())).not.toContain('pragma');
        expect(init.cache).toBeUndefined();
    });

    it('control: an ETag of 1024 visible ASCII characters is sent', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        const etag = `"${'x'.repeat(1022)}"`;
        const fetchMock = stubFetch({ status: 200, body: { status: true, data: {} } });
        await load.api.LangsysAppAPI.getTranslations('es-es', { etag });
        expect(sentHeaders(fetchMock)['If-None-Match']).toBe(etag);
    });
});

describe('CACHE-3 at the transport seam: how a 304 is read', () => {
    it('is read before the body and before the not-ok path: kept, with both flags from its headers', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        stubFetch({ status: 304, headers: { ETag: '"v1"', 'X-Langsys-Write-Enabled': 'false', 'X-Langsys-Discovery-Base-Locale-Only': 'true' } });
        const response = await load.api.LangsysAppAPI.getTranslations('es-es', { etag: '"v1"' });
        expect(response).toMatchObject({ status: true, notModified: true, etag: '"v1"', write_enabled: false, discovery_base_locale_only: true });
        expect(response.errors).toBeUndefined();
        expect(response.data).toBeUndefined();
    });

    it('a 304 without the write header is not write-enabled (GATE-8)', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        stubFetch({ status: 304, headers: { ETag: '"v1"' } });
        const response = await load.api.LangsysAppAPI.getTranslations('es-es', { etag: '"v1"' });
        expect(response.write_enabled).toBeUndefined();
        expect(load.translations.answeredWriteDecision(response)).toBe(false);
    });

    it('a 304 that carries another ETag names the catalog by it; one without an ETag keeps the one sent', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        stubFetch({ status: 304, headers: { ETag: '"v1"' } });
        expect((await load.api.LangsysAppAPI.getTranslations('es-es', { etag: 'W/"v1"' })).etag).toBe('"v1"');
        stubFetch({ status: 304 });
        expect((await load.api.LangsysAppAPI.getTranslations('es-es', { etag: 'W/"v1"' })).etag).toBe('W/"v1"');
    });

    it('a 304 to a request that named no catalog leaves nothing to keep, so it is a failure', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        stubFetch({ status: 304, headers: { ETag: '"v1"' } });
        const response = await load.api.LangsysAppAPI.getTranslations('es-es');
        expect(response.status).toBe(false);
        expect(response.errors?.[0]).toMatch(/304/);
        expect(response.notModified).toBeUndefined();
    });

    it('a full answer’s ETag is its header alone, kept only when it can be sent back', async () => {
        installStorage();
        const load = await freshLoad();
        configure(load);
        stubFetch({ status: 200, headers: { ETag: '"v2"' }, body: { status: true, etag: '"from-body"', notModified: true, data: {} } });
        const answered = await load.api.LangsysAppAPI.getTranslations('es-es');
        expect(answered.etag).toBe('"v2"');
        expect(answered.notModified).toBeUndefined();

        stubFetch({ status: 200, headers: { ETag: `"${'x'.repeat(1023)}"` }, body: { status: true, data: {} } });
        expect((await load.api.LangsysAppAPI.getTranslations('es-es')).etag).toBeUndefined();

        stubFetch({ status: 200, body: { status: true, etag: '"from-body"', data: {} } });
        expect((await load.api.LangsysAppAPI.getTranslations('es-es')).etag, 'with no header, a body member is not one').toBeUndefined();
    });
});

describe('CACHE-3 in the page cache: an ETag is held with the catalog it came with, and nothing else', () => {
    it('a fetched catalog’s ETag is saved beside it, and the next page load names it', async () => {
        const data = installStorage();
        let load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        expect(JSON.parse(data[ETAG_KEY]!)).toEqual({ scope: SCOPE, etag: '"v1"', capabilities: 'icu', retired: null });

        load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        expect(load.stores.sTranslations.get().UI?.Hello).toBe('Hola');
        expect(load.stores.heldCatalogEtag(SCOPE)).toBe('"v1"');
    });

    it('an answer without an ETag drops the one held, in memory and in storage', async () => {
        const data = installStorage();
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, undefined);
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
        expect(data[ETAG_KEY]).toBeUndefined();
    });

    it('a catalog that fails to save leaves no ETag behind, so the older copy stored is never named by it', async () => {
        let full = false;
        const data = installStorage({}, { refuse: (key) => full && key === CATALOG_KEY });
        let load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        expect(data[ETAG_KEY], 'control: saved beside its catalog').toBeDefined();

        full = true;
        load.stores.publishFetchedCatalog(catalog('Buenas'), SCOPE, '"v2"');
        expect(load.stores.heldCatalogEtag(SCOPE), 'the page still holds the new catalog whole').toBe('"v2"');
        expect(JSON.parse(data[CATALOG_KEY]!).UI.Hello, 'the older copy stays stored').toBe('Hola');
        expect(data[ETAG_KEY], 'with neither ETag beside it').toBeUndefined();

        load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
    });

    it('a storage that cannot remove clears the ETag with an empty record, which names nothing', async () => {
        const data = installStorage({}, { noRemove: true });
        let load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        load.stores.publishFetchedCatalog(catalog('Buenas'), SCOPE, undefined);
        expect(data[ETAG_KEY]).toBe('');

        load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        expect(load.stores.sTranslations.get().UI?.Hello).toBe('Buenas');
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
    });

    it('a seed, a snapshot or a binding’s own catalog drops the ETag: it is not the answer the ETag names', async () => {
        const data = installStorage();
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        load.stores.publishCatalog(catalog('Hola (seed)'), 'es-es');
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
        expect(data[ETAG_KEY]).toBeUndefined();

        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        load.stores.sTranslations.set(catalog('Hola (binding)'));
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
        expect(data[ETAG_KEY]).toBeUndefined();
    });

    it('a binding that sets the fetched catalog back has set it itself, so it is not named either', async () => {
        installStorage();
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        const fetched = catalog('Hola');
        load.stores.publishFetchedCatalog(fetched, SCOPE, '"v1"');
        load.stores.sTranslations.set(catalog('Hola (binding)'));
        load.stores.sTranslations.set(fetched);
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
    });

    it('the core’s own edit of the catalog keeps the ETag: the catalog held is still that answer', async () => {
        const data = installStorage();
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        load.stores.editCatalog((c) => ({ ...c, UI: { ...c.UI!, 'Just registered': null as unknown as string } }));
        expect(load.stores.heldCatalogEtag(SCOPE)).toBe('"v1"');
        expect(JSON.parse(data[CATALOG_KEY]!).UI).toHaveProperty('Just registered');
        expect(JSON.parse(data[ETAG_KEY]!).etag).toBe('"v1"');
    });

    it('a binding’s write undone by a claim for another locale gets back its ETag with its catalog', async () => {
        const data = installStorage();
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v1"');
        load.stores.sTranslations.set(catalog('Bonjour'));
        expect(data[ETAG_KEY], 'the plain write was saved as an edit of this scope, without the ETag').toBeUndefined();
        load.stores.currentlyLoadedLocale.set('fr-fr');
        expect(JSON.parse(data[CATALOG_KEY]!).UI.Hello).toBe('Hola');
        expect(JSON.parse(data[ETAG_KEY]!).etag).toBe('"v1"');
    });

    it('an ETag is never named for another scope, or under other request inputs', async () => {
        installStorage({
            [CATALOG_KEY]: JSON.stringify(catalog('Hola')),
            [ETAG_KEY]: record('"v1"', { capabilities: 'none' }),
            'langsys:translations:proj-a:fr-fr': JSON.stringify(catalog('Bonjour')),
            'langsys:translations-etag:proj-a:fr-fr': JSON.stringify({ scope: 'proj-a:fr-fr', etag: '"v1"', capabilities: 'icu', retired: true }),
        });
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        expect(load.stores.heldCatalogEtag(SCOPE), 'saved under other capabilities').toBeUndefined();
        load.stores.scopeCatalogCache('proj-a:fr-fr');
        expect(load.stores.heldCatalogEtag('proj-a:fr-fr'), 'saved with retired items').toBeUndefined();

        // A catalog published for es-es while the cache is scoped to fr-fr holds its ETag in
        // memory, for es-es alone.
        load.stores.publishFetchedCatalog(catalog('Hola'), SCOPE, '"v3"');
        expect(load.stores.heldCatalogEtag('proj-a:fr-fr')).toBeUndefined();
        expect(load.stores.heldCatalogEtag(SCOPE)).toBe('"v3"');
    });

    it('a stored ETag without its catalog is never named: the catalog is fetched in full', async () => {
        installStorage({ [ETAG_KEY]: record('"v1"') });
        const load = await freshLoad();
        load.stores.scopeCatalogCache(SCOPE);
        expect(load.stores.heldCatalogEtag(SCOPE)).toBeUndefined();
    });
});

describe('CACHE-3 in the page: a 304 keeps the catalog held', () => {
    async function page(seed: Record<string, string>) {
        installStorage(seed);
        const load = await freshLoad();
        const fetches = vi.spyOn(load.api.LangsysAppAPI, 'getTranslations');
        const tr = new load.translations.Translations({ projectid: 'proj-a', key: 'k', sUserLocale: load.signal.createSignal('es-es'), baseLocale: 'en' });
        return { load, fetches, tr };
    }

    it('keeps the same catalog, emits nothing, and counts as a fetch: the 60s cache-hit and ready() follow it', async () => {
        const { load, fetches, tr } = await page({ [CATALOG_KEY]: JSON.stringify(catalog('Hola')), [ETAG_KEY]: record('"v1"') });
        fetches.mockResolvedValue({ status: true, notModified: true, etag: '"v1"', write_enabled: true } as never);
        load.stores.scopeCatalogCache(SCOPE);
        const held = load.stores.sTranslations.get();
        const emitted: unknown[] = [];
        load.stores.sTranslations.subscribe((v) => emitted.push(v));

        expect(await tr.change('es-es')).toBe(true);
        expect(fetches.mock.calls[0]![1]).toMatchObject({ etag: '"v1"' });
        expect(load.stores.sTranslations.get()).toBe(held);
        expect(emitted).toEqual([held]);
        await tr.ready();
        expect(await tr.change('es-es'), 'inside the minute nothing is fetched').toBe(false);
        expect(fetches).toHaveBeenCalledTimes(1);
        tr.destroy();
    });

    it('a 304 for a catalog replaced while it was asked about fetches the catalog in full', async () => {
        const { load, fetches, tr } = await page({ [CATALOG_KEY]: JSON.stringify(catalog('Hola')), [ETAG_KEY]: record('"v1"') });
        fetches.mockImplementationOnce(async () => {
            // A seed lands while the revalidation is out: the catalog the ETag named is gone.
            load.stores.publishCatalog(catalog('Hola (seed)'), 'es-es');
            return { status: true, notModified: true, etag: '"v1"', write_enabled: true } as never;
        });
        fetches.mockResolvedValueOnce({ status: true, write_enabled: true, data: catalog('Hola (fresh)') } as never);

        expect(await tr.change('es-es')).toBe(true);
        expect(fetches).toHaveBeenCalledTimes(2);
        expect((fetches.mock.calls[1]![1] as { etag?: string }).etag, 'asked in full').toBeUndefined();
        expect(load.stores.sTranslations.get().UI?.Hello).toBe('Hola (fresh)');
        tr.destroy();
    });

    it('a 304 to a request that named no catalog is a failed fetch: there is nothing it could keep', async () => {
        const { load, fetches, tr } = await page({});
        fetches.mockResolvedValue({ status: true, notModified: true, etag: '"v1"', write_enabled: true } as never);
        await tr.change('es-es');
        expect(fetches, 'asked once, not again in full').toHaveBeenCalledTimes(1);
        expect(load.stores.catalogUnavailable.get()).toBe(true);
        expect(load.stores.heldCatalogEtag(SCOPE), 'nothing is named by its ETag').toBeUndefined();
        expect(await tr.change('es-es'), 'inside the failure window nothing is fetched').toBe(false);
        expect(fetches).toHaveBeenCalledTimes(1);
        tr.destroy();
    });

    it('after an outage a 304 publishes the catalog held again, as the same body would: consumers get a new t(), and what rendered during it renders again', async () => {
        const { load, fetches, tr } = await page({ [CATALOG_KEY]: JSON.stringify(catalog('Hola')), [ETAG_KEY]: record('"v1"') });
        load.stores.scopeCatalogCache(SCOPE);
        fetches.mockResolvedValueOnce({ status: false, errors: ['HTTP 500: Internal Server Error'] } as never);
        fetches.mockResolvedValueOnce({ status: true, notModified: true, etag: '"v1"', write_enabled: true } as never);
        await tr.change('es-es');
        expect(load.stores.catalogUnavailable.get(), 'the outage').toBe(true);
        const held = load.stores.sTranslations.get();
        const tBefore = tr.t;
        const emitted: unknown[] = [];
        load.stores.sTranslations.subscribe((v) => emitted.push(v));

        expect(await tr.change('es-es', true), 'the refresh answered 304').toBe(true);
        const after = load.stores.sTranslations.get();
        expect(load.stores.catalogUnavailable.get()).toBe(false);
        expect(emitted, 'published again').toHaveLength(2);
        expect(after).not.toBe(held);
        expect(after).toEqual(held);
        expect(tr.t, 'a new t() for consumers to render with').not.toBe(tBefore);
        expect(load.stores.heldCatalogEtag(SCOPE), 'still named by its ETag').toBe('"v1"');
        tr.destroy();
    });

    it('a 304 that names the catalog by another ETag saves that one beside it', async () => {
        const { load, fetches, tr } = await page({ [CATALOG_KEY]: JSON.stringify(catalog('Hola')), [ETAG_KEY]: record('W/"v1"') });
        fetches.mockResolvedValue({ status: true, notModified: true, etag: '"v1"', write_enabled: true } as never);
        await tr.change('es-es');
        expect(load.stores.heldCatalogEtag(SCOPE)).toBe('"v1"');
        expect(JSON.parse(window.localStorage.getItem(ETAG_KEY)!).etag).toBe('"v1"');
        tr.destroy();
    });
});

describe('CACHE-3 with CACHE-2 on a server, at the transport seam: what a scope past the minute names, keeps and decides', () => {
    const credentials = { projectid: 'proj-a', key: 'secret' };
    type Answer = { status: number; headers?: Record<string, string>; body?: unknown };
    const full = (text: string, etag?: string, write = true): Answer => ({
        status: 200,
        headers: { ...(etag ? { ETag: etag } : {}), 'X-Langsys-Write-Enabled': String(write) },
        body: { status: true, write_enabled: write, data: catalog(text) },
    });
    const notModified = (etag: string, write = true): Answer => ({ status: 304, headers: { ETag: etag, 'X-Langsys-Write-Enabled': String(write) } });
    const failed: Answer = { status: 500, body: { status: false, error: { message: 'Internal server error.' } } };
    const registered: Answer = { status: 200, body: { status: true } };

    /** A process: fresh modules, the server strategy, and `fetch` answering in turn; `at(ms)` sets the clock. */
    async function server(answers: Answer[]) {
        vi.resetModules();
        const api = await import('../src/api.js');
        const stores = await import('../src/stores.js');
        const scopes = await import('../src/request-scope.js');
        api.LangsysAppAPI.setBaseUrl('http://test/api');
        stores.config.ssrTokenStrategy = 'server';
        const queue = [...answers];
        const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => {
            const answer = queue.shift();
            if (!answer) throw new Error('no answer left for this request');
            return {
                ok: answer.status >= 200 && answer.status < 300,
                status: answer.status,
                statusText: answer.status === 304 ? 'Not Modified' : 'OK',
                url: 'http://test/api/translations',
                headers: new Headers(answer.headers ?? {}),
                json: async () => answer.body,
            };
        });
        vi.stubGlobal('fetch', fetchMock);
        const clock = vi.spyOn(Date, 'now');
        const at = (ms: number) => clock.mockReturnValue(1_000_000 + ms);
        at(0);
        const catalogRequests = () => fetchMock.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/translations'));
        const named = (i: number) => (catalogRequests()[i]![1].headers as Record<string, string>)['If-None-Match'];
        const open = () => scopes.createRequestScope({ locale: 'es-es', credentials });
        return { fetchMock, at, open, catalogRequests, named };
    }

    it.each([false, true])('a 304 decides a scope’s writing from its own header (write %s), never from the answer before it', async (write) => {
        const { fetchMock, at, open } = await server([full('Hola', '"v1"', !write), notModified('"v1"', write), registered]);
        await open();
        at(61_000);
        const second = await open();
        second.t('Only on the server', 'UI' as never);
        const result = await second.close();
        const posts = fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');
        if (write) {
            expect(result).toEqual({ status: true });
            expect(posts).toHaveLength(1);
        } else {
            expect(result).toMatchObject({ skipped: true, reason: 'not-write-enabled' });
            expect(posts).toHaveLength(0);
        }
    });

    it('an answer without an ETag drops the one held: the next scope past the minute names none', async () => {
        const { at, open, named } = await server([full('Hola', '"v1"'), full('Hola'), full('Hola')]);
        await open();
        at(61_000);
        await open();
        at(122_000);
        await open();
        expect([named(0), named(1), named(2)]).toEqual([undefined, '"v1"', undefined]);
    });

    it('a failed revalidation keeps the held catalog serving, recording nothing; inside the window no scope fetches, and after it the next names the held ETag', async () => {
        const { at, open, catalogRequests, named } = await server([full('Hola', '"v1"'), failed, notModified('"v1"')]);
        await open();
        at(61_000);
        const down = await open();
        expect(down.t('Hello', 'UI' as never), 'the held catalog serves').toBe('Hola');
        down.t('Missed while down', 'UI' as never);
        expect(down.misses(), 'recording nothing').toEqual([]);

        at(61_000 + 2_999);
        const inside = await open();
        expect(inside.t('Hello', 'UI' as never)).toBe('Hola');
        expect(catalogRequests(), 'inside the window nothing is fetched').toHaveLength(2);

        at(61_000 + 3_000);
        const back = await open();
        expect(named(2), 'after it, named by the ETag held').toBe('"v1"');
        expect(back.t('Hello', 'UI' as never)).toBe('Hola');
        back.t('Missed once back', 'UI' as never);
        expect(back.misses()).toEqual([{ category: 'UI', phrase: 'Missed once back' }]);
    });

    it('with nothing held a failure leaves scopes on source text for the window, which doubles on a failure in a row and starts again after a success', async () => {
        const { at, open, catalogRequests } = await server([failed, failed, full('Hola', '"v1"'), failed, full('Hola', '"v1"')]);
        expect((await open()).t('Hello', 'UI' as never)).toBe('Hello');
        at(2_999);
        await open();
        expect(catalogRequests(), 'inside the first window, 3s').toHaveLength(1);
        at(3_000);
        await open();
        at(3_000 + 5_999);
        await open();
        expect(catalogRequests(), 'the second failure in a row opens 6s').toHaveLength(2);
        at(9_000);
        expect((await open()).t('Hello', 'UI' as never)).toBe('Hola');
        at(9_000 + 61_000);
        await open();
        at(9_000 + 61_000 + 3_000);
        expect((await open()).t('Hello', 'UI' as never), 'after the success the window is 3s again').toBe('Hola');
        expect(catalogRequests()).toHaveLength(5);
    });
});
