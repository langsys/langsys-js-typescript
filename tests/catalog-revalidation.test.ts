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

    it('asks for the catalog by project and locale alone, with nothing that defeats a cache (WIRE-5): an answer is never older than the last write', async () => {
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

    it('a 304 that names the catalog by another ETag saves that one beside it', async () => {
        const { load, fetches, tr } = await page({ [CATALOG_KEY]: JSON.stringify(catalog('Hola')), [ETAG_KEY]: record('W/"v1"') });
        fetches.mockResolvedValue({ status: true, notModified: true, etag: '"v1"', write_enabled: true } as never);
        await tr.change('es-es');
        expect(load.stores.heldCatalogEtag(SCOPE)).toBe('"v1"');
        expect(JSON.parse(window.localStorage.getItem(ETAG_KEY)!).etag).toBe('"v1"');
        tr.destroy();
    });
});
