import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_FLUSH_DEBOUNCE_MS, RETRY_BACKOFF_BASE_MS } from '../src/translations.js';
import type { iCategories } from '../src/types/translations.js';
import seeds from './contract-seeds/contract-catalog-revalidation.js';
import type { World } from './contract-seeds/worlds.js';
import { anyPhrase, startContractFixture, type ContractFixture } from './helpers/contract-fixture.js';
import { sleep, until } from './helpers/sdk-session.js';

/**
 * CACHE-3 against the API (spec CONF-2): a catalog the core holds whole is named by its ETag
 * when it is fetched again, a `304 Not Modified` keeps it, and a catalog changed in the API is
 * downloaded.
 *
 * A 304 and a download both render the translation, so the copy a page saved is marked before
 * the next page load: what `t()` renders then shows which of the two the API answered. Each page
 * load is a fresh module graph over one `localStorage`, as a returning visitor's browser is. A
 * server's request scopes hold their catalog in memory and cannot be marked, so there the
 * catalog's identity shows it: a download builds a new frozen catalog, and a 304 keeps the one
 * held.
 */

let fx: ContractFixture;
let w: World;

// The clone's answer to a registration, and its catalog serving it, measured well inside this.
const ROUND_TRIP_MS = 800;
// An absence is read once the page's flush would have sent and the clone answered.
const SETTLE_MS = CLIENT_FLUSH_DEBOUNCE_MS + ROUND_TRIP_MS;
if (SETTLE_MS >= RETRY_BACKOFF_BASE_MS) throw new Error('the settle window reaches the retry backoff');

type Sdk = {
    LangsysApp: typeof import('../src/langsys-app.js').LangsysApp;
    LangsysAppAPI: typeof import('../src/api.js').LangsysAppAPI;
    createSignal: typeof import('../src/signal.js').createSignal;
    stores: typeof import('../src/stores.js');
    scopes: typeof import('../src/request-scope.js');
};

/** The core as a page or a process loads it: a fresh module graph. */
async function freshSdk(): Promise<Sdk> {
    vi.resetModules();
    return {
        LangsysApp: (await import('../src/langsys-app.js')).LangsysApp,
        LangsysAppAPI: (await import('../src/api.js')).LangsysAppAPI,
        createSignal: (await import('../src/signal.js')).createSignal,
        stores: await import('../src/stores.js'),
        scopes: await import('../src/request-scope.js'),
    };
}

/** The browser's `localStorage`, kept across the page loads of one case. */
let storage: Map<string, string>;
let page: Sdk | null = null;

const CATALOG_KEY = () => `langsys:translations:${w.project()}:es-es`;
const ETAG_KEY = () => `langsys:translations-etag:${w.project()}:es-es`;

/**
 * Load a page with the write key in es-es, over the case's `localStorage`, and wait for its
 * catalog to settle: loaded, or failed when `failing`.
 */
async function loadPage(opts: { failing?: boolean } = {}): Promise<Sdk> {
    page?.LangsysApp.Translations.destroy();
    const localStorage = {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, v),
        removeItem: (k: string) => void storage.delete(k),
    };
    const session = new Map<string, string>();
    const sessionStorage = {
        getItem: (k: string) => session.get(k) ?? null,
        setItem: (k: string, v: string) => void session.set(k, v),
        removeItem: (k: string) => void session.delete(k),
    };
    vi.stubGlobal('sessionStorage', sessionStorage);
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {}, location: { href: 'https://site.local/page' }, localStorage, sessionStorage });
    vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
    const sdk = await freshSdk();
    page = sdk;
    await sdk.LangsysApp.init({ projectid: w.project(), key: w.key('k-write'), UserLocaleStore: sdk.createSignal('es-es'), baseLocale: 'en', apiUrl: fx.baseUrl });
    if (opts.failing) await sdk.LangsysApp.Translations.ready();
    else await until(() => sdk.stores.currentlyLoadedLocale.get() === 'es-es');
    return sdk;
}

const t = (sdk: Sdk, phrase: string) => (sdk.LangsysApp.Translations.tSignal.get() as unknown as (p: string, c: string) => string)(phrase, 'UI');

/** Replace the translation of "Hello" in the catalog the page saved, keeping everything beside it. */
function markSaved(text: string): void {
    const saved = JSON.parse(storage.get(CATALOG_KEY()) ?? 'null') as iCategories | null;
    expect(saved?.UI?.Hello, 'the page saved its catalog').toBeTypeOf('string');
    saved!.UI!.Hello = text;
    storage.set(CATALOG_KEY(), JSON.stringify(saved));
}

/** Save a translation of a phrase as the project's owner does. */
async function translateAsOwner(phrase: string, translation: string): Promise<void> {
    const rows = await fx.asUser(w, `/translations/data?project_id=${w.project()}&locale=es-es`);
    const id = Object.values((rows.body?.data ?? {}) as Record<string, Array<{ id: string; phrase: string }>>)
        .flat()
        .find((row) => row.phrase === phrase)?.id;
    expect(id, `the owner's rows hold "${phrase}"`).toBeDefined();
    const saved = await fx.asUser(w, `/translations/${encodeURIComponent(id!)}`, { method: 'PATCH', body: { locale: 'es-es', translation } });
    expect(saved.status, `the owner saves a translation: ${JSON.stringify(saved.body)}`).toBe(200);
}

const registered = async () => anyPhrase(await fx.held(w.key('k-write'), w.project(), 'es-es'));

/** The catalog requests sent from here on, as the API answered them: read at the transport seam, passed through. */
function recordCatalogRequests(): Array<{ ifNoneMatch: string | null; status: number; etag: string | null }> {
    const seen: Array<{ ifNoneMatch: string | null; status: number; etag: string | null }> = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const response = await real(input, init);
        if (new URL(String(input)).pathname.endsWith('/translations')) {
            const headers = new Headers(init?.headers);
            seen.push({ ifNoneMatch: headers.get('If-None-Match'), status: response.status, etag: response.headers.get('ETag') });
        }
        return response;
    });
    return seen;
}

beforeAll(async () => {
    fx = await startContractFixture();
});
afterAll(async () => {
    await fx.stop();
});
beforeEach(async () => {
    storage = new Map();
    for (const m of ['log', 'info', 'warn', 'group', 'groupCollapsed', 'groupEnd', 'error'] as const) {
        vi.spyOn(console, m).mockImplementation(() => {});
    }
    w = seeds.take('hello');
    await fx.use(w);
});
afterEach(() => {
    page?.LangsysApp.Translations.destroy();
    page = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('CACHE-3: a page names the catalog it saved by its ETag, and a 304 keeps it', () => {
    it('the next page load is answered 304 and renders the catalog it holds', async () => {
        expect(t(await loadPage(), 'Hello')).toBe('Hola');
        markSaved('Hola (held)');

        expect(t(await loadPage(), 'Hello'), 'a download would have rendered Hola: the API answered 304 and the catalog held was kept').toBe('Hola (held)');
    });

    it('control: the same catalog saved without its ETag is downloaded, so the text held showed a 304', async () => {
        await loadPage();
        markSaved('Hola (held)');
        storage.delete(ETAG_KEY());

        expect(t(await loadPage(), 'Hello')).toBe('Hola');
    });

    it('a translation changed in the API is downloaded, and that catalog is then named by its own ETag', async () => {
        await loadPage();
        markSaved('Hola (held)');
        await translateAsOwner('Hello', 'Buenas');

        expect(t(await loadPage(), 'Hello'), 'the ETag held no longer names the catalog, so the API answers the new one').toBe('Buenas');
        markSaved('Buenas (held)');
        expect(t(await loadPage(), 'Hello')).toBe('Buenas (held)');
    });

    it('control: a page holding no catalog names none, and one holding a catalog names it by the ETag its answer carried, byte for byte', async () => {
        const requests = recordCatalogRequests();
        await loadPage();
        await loadPage();

        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ ifNoneMatch: null, status: 200 });
        expect(requests[0]!.etag, 'the clone answers a catalog with an ETag').toBeTruthy();
        expect(requests[1]).toMatchObject({ ifNoneMatch: requests[0]!.etag, status: 304 });
    });
});

describe('CACHE-3: the flags of a 304 are its headers', () => {
    it('after a 304 a write key still registers a miss, which it does only when write_enabled is read from the header', async () => {
        await loadPage();
        markSaved('Hola (held)');

        const sdk = await loadPage();
        expect(t(sdk, 'Hello'), 'control: the catalog was revalidated with a 304').toBe('Hola (held)');
        expect(sdk.stores.writeEnabled.get()).toBe(true);
        t(sdk, 'Not in the catalog yet');
        await until(async () => (await registered()).includes('Not in the catalog yet'));
    });
});

describe('CACHE-3 with CACHE-2: a 304 is a success', () => {
    it('a refused refresh keeps the catalog held serving, and the refresh answered 304 lifts the hold on misses', async () => {
        await loadPage();
        markSaved('Hola (held)');
        await fx.update(w, { faults: [{ method: 'GET', path: '/translations', status: 500, times: 1 }] });

        const sdk = await loadPage({ failing: true });
        expect(t(sdk, 'Hello'), 'the catalog held keeps serving through a refused fetch').toBe('Hola (held)');
        t(sdk, 'Missed while the fetch was refused');
        await sleep(SETTLE_MS);
        expect(await registered(), 'a catalog that could not be fetched decides no miss').not.toContain('Missed while the fetch was refused');

        await sdk.LangsysApp.refresh();
        expect(t(sdk, 'Hello'), 'the fault is spent: a download would have rendered Hola').toBe('Hola (held)');
        t(sdk, 'Missed after the 304');
        await until(async () => (await registered()).includes('Missed after the 304'));
    });
});

describe('CACHE-3 on a server: a scope past the shared minute names the catalog held by its ETag', () => {
    const catalogOf = (scope: object) => (scope as { catalog: iCategories }).catalog;

    it('a 304 keeps the same catalog for the next minute, and a translation changed in the API is downloaded', async () => {
        const sdk = await freshSdk();
        sdk.LangsysAppAPI.setBaseUrl(fx.baseUrl);
        const credentials = { projectid: w.project(), key: w.key('k-write') };
        const requests = recordCatalogRequests();
        const now = vi.spyOn(Date, 'now');
        const start = Date.now();
        now.mockReturnValue(start);

        const first = await sdk.scopes.createRequestScope({ locale: 'es-es', credentials });
        expect(first.t('Hello', 'UI')).toBe('Hola');

        now.mockReturnValue(start + 61_000);
        const second = await sdk.scopes.createRequestScope({ locale: 'es-es', credentials });
        expect(second.t('Hello', 'UI')).toBe('Hola');
        expect(catalogOf(second), 'a download builds a new catalog: the 304 kept the one held').toBe(catalogOf(first));

        now.mockReturnValue(start + 61_000 + 59_000);
        await sdk.scopes.createRequestScope({ locale: 'es-es', credentials });
        expect(requests.map((r) => r.status), 'the 304 started a new minute of sharing').toEqual([200, 304]);
        expect(requests[1]!.ifNoneMatch, 'named by the ETag the first answer carried').toBe(requests[0]!.etag);

        await translateAsOwner('Hello', 'Buenas');
        now.mockReturnValue(start + 2 * 61_000);
        const third = await sdk.scopes.createRequestScope({ locale: 'es-es', credentials });
        expect(third.t('Hello', 'UI')).toBe('Buenas');
        expect(requests.map((r) => r.status)).toEqual([200, 304, 200]);
    });

    it('control: a scope past the minute that holds no catalog with an ETag names none', async () => {
        const sdk = await freshSdk();
        sdk.LangsysAppAPI.setBaseUrl(fx.baseUrl);
        const credentials = { projectid: w.project(), key: w.key('k-write') };
        const requests = recordCatalogRequests();

        await sdk.scopes.createRequestScope({ locale: 'es-es', credentials });
        sdk.scopes.clearSharedCatalogs();
        await sdk.scopes.createRequestScope({ locale: 'es-es', credentials });

        expect(requests.map((r) => [r.ifNoneMatch, r.status])).toEqual([
            [null, 200],
            [null, 200],
        ]);
    });
});
