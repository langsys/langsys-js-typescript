import { createSignal, type Signal } from './signal.js';
import { persistScoped } from './persist.js';
import { canonicalizeLocale } from './locale.js';
import type { iCategories } from './types/translations.js';
import type { iLangsysConfig } from './types/config.js';
import { CATALOG_CAPABILITIES, isSendableEtag } from './catalog-etag.js';

const initialTranslations: iCategories = {
    __uncategorized__: {
        __category__: '__uncategorized__',
        __symbol__: '__uncategorized__',
    },
};

/**
 * The translation catalog, cached in localStorage for a warm start.
 *
 * Keyed by PROJECT and LOCALE (CACHE-1), and hydrated only once `init()` knows
 * both. The key used to be a bare `translations` with neither, which meant a
 * page load restored whatever catalog was there and served it before anything
 * could check whose it was: a visitor who used the app in French saw French
 * until the English fetch landed, and two projects sharing an origin
 * overwrote and then served each other's content. Both failed silently.
 *
 * `persist` cannot express this because it reads its key at module load, and
 * neither project nor locale exists then — see `persistScoped`.
 *
 * The two superseded keys are removed when identity first arrives; they can
 * never be read again, and a stale catalog sitting in localStorage forever is
 * not something anyone goes looking for.
 */
const catalogCache = persistScoped<iCategories>(
    'langsys:translations',
    initialTranslations,
    ['translations', 'langsys:translations'],
    // A catalog is owned by its scope, `<projectid>:<locale>`, or by a bare locale:
    // a seed can arrive before init() names the project. A locale holds no colon.
    (owner, scope) => owner === scope || owner === scope.slice(scope.lastIndexOf(':') + 1),
    // A bare locale takes the project of the first scope it meets.
    (owner, scope) => (owner.includes(':') ? owner : `${scope.slice(0, scope.lastIndexOf(':'))}:${owner}`),
    // A fetched catalog's ETag, saved beside it under the same scope (CACHE-3).
    'langsys:translations-etag'
);

/**
 * What a fetched catalog's ETag is held with (CACHE-3): the scope it was fetched for and the
 * request inputs that change the answer. `retired` is one of those inputs, and this core never
 * sends it, so a record that names it was written for another request.
 */
interface CatalogEtagRecord {
    scope: string;
    etag: string;
    capabilities: string;
    retired: null;
}

/**
 * The ETag to send as `If-None-Match` for a project and locale's catalog: the one that came
 * with the catalog the page holds now, when that catalog is held whole as that scope's answer
 * under today's request inputs. A catalog seeded, loaded from a snapshot, reset, or set by a
 * binding has none, so it is fetched in full (CACHE-3).
 */
export function heldCatalogEtag(scope: string): string | undefined {
    const raw = catalogCache.record();
    if (raw === undefined) return undefined;
    try {
        const record = JSON.parse(raw) as Partial<CatalogEtagRecord>;
        if (record.scope !== scope || record.capabilities !== CATALOG_CAPABILITIES || record.retired !== null) return undefined;
        return isSendableEtag(record.etag) ? record.etag : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The request scope the current code renders in, as the two signals below need
 * it (SRV-7). Registered by `scope-context.ts`, so this module imports nothing
 * from the scope and has no cycle.
 */
let activeScopeView: () => { catalog: iCategories; locale: string } | undefined = () => undefined;

/** @internal Called once by `scope-context.ts`. */
export function _followRequestScope(resolver: () => { catalog: iCategories; locale: string } | undefined): void {
    activeScopeView = resolver;
}

/**
 * A page signal whose reads follow the active request scope. `get()`, and the
 * synchronous first emission of `subscribe(run)`, answer with the scope's value:
 * a Svelte `$store` read on a server IS a subscription, so the first emission is
 * the read. Later emissions, and `set` and `update`, are the page's.
 */
function followScope<T>(page: Signal<T>, pick: (scope: { catalog: iCategories; locale: string }) => T): Signal<T> {
    return {
        ...page,
        get: () => {
            const scope = activeScopeView();
            return scope ? pick(scope) : page.get();
        },
        subscribe: (run) => {
            const scope = activeScopeView();
            if (!scope) return page.subscribe(run);
            let first = true;
            return page.subscribe((value) => {
                if (first) {
                    first = false;
                    run(pick(scope));
                    return;
                }
                run(value);
            });
        },
    };
}

/**
 * The catalog. Inside a request scope `get()` answers with the scope's catalog,
 * as `t()` does, so a binding that reads the catalog through this signal on a
 * server renders the visitor's, never another request's. `set`, `update` and
 * `subscribe` are the page's.
 */
export const sTranslations: Signal<iCategories> = followScope(catalogCache.signal, (scope) => scope.catalog);

/**
 * Publish a catalog and name whose it is: a `catalogScopeOf` scope, or a bare
 * canonical locale when the project is not known yet (a seed before `init()`).
 * The cache saves it only under a key that owner owns: a seed or fetch landing
 * while the cache is scoped to another locale renders without being saved as
 * that locale's catalog.
 */
export const publishCatalog = (catalog: iCategories, owner: string): void => catalogCache.setOwned(catalog, owner);

/**
 * Publish a catalog the API answered for a scope, with the ETag it came with, if any. The
 * ETag is held with this catalog alone, and saved beside it wherever it is saved: any other
 * write of the catalog drops it, except the core's own edits (CACHE-3). Publishing the
 * catalog already held, after a `304`, keeps it and records the ETag it now goes by.
 */
export const publishFetchedCatalog = (catalog: iCategories, scope: string, etag: string | undefined): void => {
    const record: CatalogEtagRecord | undefined = etag === undefined ? undefined : { scope, etag, capabilities: CATALOG_CAPABILITIES, retired: null };
    catalogCache.setOwned(catalog, scope, record && JSON.stringify(record));
};

/**
 * Change the page's catalog in place, keeping whose it is: the core's own
 * write-backs (keys marked known, a block recorded). A plain `sTranslations.set`
 * is a binding's, which the next `currentlyLoadedLocale.set` may say is another
 * locale's; an edit never is.
 */
export const editCatalog = (change: (catalog: iCategories) => iCategories): void => catalogCache.edit(change);

/** The page's own catalog, whatever scope is current: for the page's flush and write-back. */
export const pageCatalog = (): iCategories => catalogCache.signal.get();

/**
 * Point the catalog cache at a `<projectid>:<locale>` scope. Called by `init()`
 * as soon as it holds both, and by `Translations.change()` before a fetch, so a
 * hit warms and a miss simply misses — never serves another scope's catalog.
 */
export const scopeCatalogCache = catalogCache.scope;

/**
 * Whether the client has credentials (WIRE-4): `undefined` until `init()` runs, `false` when
 * `init()` was refused for a missing project id, API key or locale store, `true` once it
 * accepted them. `LangsysApp.isConfigured()` reports it.
 */
export const configured = createSignal<boolean | undefined>(undefined);

/** The scope a project and locale's catalog is cached, fetched and failure-tracked under (CACHE-1). */
export const catalogScopeOf = (projectid: string, locale: string): string => `${projectid}:${locale}`;

const pageLocaleSignal = createSignal<string>('');

const pageLocaleView = followScope(pageLocaleSignal, (scope) => scope.locale);

/**
 * Set the page's loaded locale from inside the core: a publish whose catalog is
 * labelled already, or a fetch's locale landing 100 ms after its catalog, even
 * after a switch. Never a claim on the catalog in memory, which by then may be
 * another locale's.
 */
export const setLoadedLocale = (locale: string): void => pageLocaleSignal.set(locale);

/**
 * The locale the catalog is for. Inside a request scope `get()` answers with the
 * scope's locale (SRV-7), for the same reason as `sTranslations`.
 *
 * Setting it from outside the core says whose a binding's catalog is. One that
 * seeds with `sTranslations.set(catalog)` then `currentlyLoadedLocale.set(locale)`
 * (langsys-js-svelte's SSR guide does) labels it here, so it is never cached as
 * the user store's other locale. The claim is made in `set` itself, so a locale
 * equal to the one already loaded still claims, and applies only after such a
 * plain set (see `persistScoped`). The core sets it through `setLoadedLocale`.
 */
export const currentlyLoadedLocale: Signal<string> = {
    ...pageLocaleView,
    set: (locale) => {
        if (locale) catalogCache.claim(canonicalizeLocale(locale));
        pageLocaleSignal.set(locale);
    },
    update: (change) => currentlyLoadedLocale.set(change(pageLocaleSignal.get())),
};

/** The page's own loaded locale, whatever scope is current. */
export const pageLocale = (): string => pageLocaleSignal.get();

export const config: iLangsysConfig = {
    projectid: '',
    key: '',
    sUserLocale: createSignal<string>(''),
    baseLocale: 'en',
    debug: false,
    key_type: 'read',
};

/**
 * Server-computed write capability for THIS session. The single source of
 * truth for every write decision — never infer it from `key_type`, which
 * cannot express `ip_write` (read-only everywhere except from allow-listed
 * IPs).
 *
 * Tri-state, and the three states are genuinely distinct:
 *   - `undefined` — not yet authorized. HOLD: neither register nor hint.
 *     Collapsing this to `false` would drop every miss that lands before
 *     `validate()` resolves and fire a spurious discovery hint for it.
 *   - `true`  — register missing tokens (never hint).
 *   - `false` — never attempt a write (no 403 churn); hint instead.
 *
 * Refreshed from `authorize-project` at init and from every catalog fetch.
 *
 * BROWSER-AUTHORITATIVE: only ever written when `window` exists. Write
 * capability is per-session (it varies by requester IP and by write grant),
 * while this module is a process-wide singleton — in a long-lived SSR server
 * shared across every request and every user, caching one request's answer
 * here would apply it to every later visitor. Under SSR it stays `undefined`,
 * which is the honest answer rather than a leaked one.
 */
export const writeEnabled = createSignal<boolean | undefined>(undefined);

/**
 * Whether the most recent catalog fetch FAILED (WIRE-4). While true, the catalog
 * cannot tell a miss from a hit, so nothing may be recorded against it: no
 * registration queued or sent, no content block registered, no discovery miss.
 * Cleared by the next catalog that actually arrives, fetched or seeded.
 *
 * Internal, and deliberately not exported from the package: it describes the state
 * of `sTranslations`, which is equally module-global, and a binding has no decision
 * to make with it.
 */
export const catalogUnavailable = createSignal<boolean>(false);

/**
 * Whether this API key is permitted to report page URLs for content discovery.
 *
 * A POLICY, not a capability — deliberately independent of `writeEnabled`, and
 * the two must not be collapsed. `writeEnabled` answers "can this session write
 * from here"; this answers "may this key report at all". The canonical public
 * website is `writeEnabled: false` **and** `autoDiscovery: true` — read-only,
 * and permitted to report — which is exactly the case a single merged flag
 * would break.
 *
 * It exists because the SDK cannot tell whether it is running on a public
 * website. A mobile app holding a read key would otherwise report "page URLs"
 * that are not pages, and no heuristic settles it — our own URL heuristic is
 * already defeated by a routerless SPA. Beyond that, a customer may simply not
 * want visitors' page paths leaving the browser, whatever the SDK infers.
 *
 * Plain boolean rather than the tri-state `writeEnabled` uses, and false until
 * known. That is only safe because it is evaluated where the report is SENT
 * rather than where the miss is recorded: by then authorization has long since
 * resolved, and if it somehow hasn't, not reporting is the correct conservative
 * default. Checked at collection time instead, false-until-known would silently
 * drop early misses for keys that do permit reporting.
 */
export const autoDiscovery = createSignal<boolean | undefined>(undefined);

/**
 * Project setting: while true, a miss is recorded only when the loaded locale IS the
 * base locale. It gates BOTH lanes — the registration queue and the discovery hint.
 *
 * The catalog is keyed by source text, and a server SDK renders a page in the visitor's
 * language, so every string in that page is a translation. Without this, a write-enabled
 * session browsing in Spanish files Spanish sentences as new SOURCE phrases, and a
 * read-only one hints a localized URL, which sends the renderer to the same translated
 * text. Legacy servers already send translated text and cannot be made to stop.
 *
 * Delivered in the handshake — `authorize-project` beside `key_type`, and the catalog
 * envelope beside `words` — and honoured with no local override, so there is one source
 * of truth. Absent or non-boolean means off, which is also the state until a backend
 * ships the field. A PROJECT setting rather than a key-derived one like `autoDiscovery`,
 * so it is the same answer for every key on the project.
 *
 * Off by default because it has a real cost: with it on, an English fallback appearing on
 * a localized page is no longer discovered from that page.
 */
export const discoveryBaseLocaleOnly = createSignal<boolean>(false);

/**
 * Server-authoritative cap on items per `/translatable-items` request, from
 * `langsys_settings.translatable_items.batch_limit` on the authorization
 * response. Never hardcode it: if the server lowers its limit, an SDK sending
 * its own idea of a batch has every oversized request rejected, and those
 * phrases are never registered — silently, for every writing session.
 *
 * The default matches the server's own default so behaviour is unchanged
 * against a backend that doesn't send it.
 */
export const batchLimit = createSignal<number>(200);

/**
 * Advanced by `notifyNavigation()` (HINT-13). The core's own DOM classes subscribe to it and
 * re-enter their lookup, as a re-render would, while their host is attached to the document.
 * Bindings need nothing from it: the same call publishes a fresh `t` through `tSignal`.
 */
export const navigationEpoch = createSignal<number>(0);

/**
 * Record the server's write decision. No-ops during SSR — see the
 * browser-authoritative note on `writeEnabled`.
 */
export function setWriteEnabled(value: boolean | undefined): void {
    if (typeof window === 'undefined') return;
    if (typeof value !== 'boolean') return;
    if (writeEnabled.get() !== value) writeEnabled.set(value);
}
