import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LangsysAppAPI } from '../src/api.js';
import { importLegacyTranslations, LegacyImportError } from '../src/import.js';
import { runImportCli } from '../src/import-cli.js';
import type { LegacyKeyFile } from '../src/legacy-keys.js';
import seeds from './contract-seeds/contract-import.js';
import type { World } from './contract-seeds/worlds.js';
import { startContractFixture, type ContractFixture } from './helpers/contract-fixture.js';

/**
 * MIG-9 against the API (spec CONF-2): the one-time import registers each key's phrase with
 * its translations, and what the API stores is read back from the catalog it serves. A world
 * holds no phrase until its case imports, so every phrase a case finds is one it sent. What the
 * import refuses before sending is counted at `fetch` as well, beside the API's own refusal of
 * the same request.
 */

let fx: ContractFixture;

beforeAll(async () => {
    fx = await startContractFixture();
});
afterAll(async () => {
    await fx.stop();
});
beforeEach(() => {
    for (const m of ['log', 'info', 'warn', 'group', 'groupCollapsed', 'groupEnd', 'error'] as const) {
        vi.spyOn(console, m).mockImplementation(() => {});
    }
});
afterEach(() => {
    vi.restoreAllMocks();
});

async function take(name: 'import' | 'quota' | 'many', faults?: unknown[]): Promise<World> {
    const w = seeds.take(name);
    await fx.use(w, faults ? { faults } : undefined);
    return w;
}

const credentials = (w: World, role = 'k-write') => ({ projectid: w.project(), key: w.key(role) });

/** The catalog the API serves at a locale, as the core reads it (with ICU), without its bookkeeping. */
async function served(w: World, locale: string): Promise<Record<string, Record<string, string | null>>> {
    LangsysAppAPI.setBaseUrl(fx.baseUrl);
    const answer = await LangsysAppAPI.getTranslations(locale, { credentials: credentials(w) });
    expect(answer.status, `the catalog at ${locale} is served: ${JSON.stringify(answer.errors)}`).toBe(true);
    const out: Record<string, Record<string, string | null>> = {};
    for (const [category, entries] of Object.entries((answer.data ?? {}) as Record<string, Record<string, unknown>>)) {
        for (const [phrase, value] of Object.entries(entries ?? {})) {
            if (phrase.startsWith('__')) continue;
            (out[category] ??= {})[phrase] = value as string | null;
        }
    }
    return out;
}

/** The requests sent from here on, read at the transport seam and passed through. */
function recordRequests(): Array<{ method: string; route: string; body: any }> {
    const seen: Array<{ method: string; route: string; body: any }> = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const route = new URL(String(input)).pathname.replace(/^.*?\/api\//, '');
        seen.push({ method: init?.method ?? 'GET', route, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        return real(input, init);
    });
    return seen;
}

const SOURCE: LegacyKeyFile[] = [
    {
        name: 'locales/en.json',
        format: 'i18next',
        data: { checkout: { submit: 'Pay now', greet: 'Hello {{name}}' }, cart: { items_one: '{{count}} item', items_other: '{{count}} items' } },
    },
];
const ES: LegacyKeyFile[] = [
    {
        name: 'locales/es.json',
        format: 'i18next',
        data: { checkout: { submit: 'Pagar ahora', greet: 'Hola {{name}}' }, cart: { items_one: '{{count}} artículo', items_other: '{{count}} artículos' } },
    },
];
const FR: LegacyKeyFile[] = [{ name: 'locales/fr.json', format: 'i18next', data: { checkout: { submit: 'Payer' } } }];
const ITEMS = '{count, plural, one {# item} other {# items}}';

describe('MIG-9: the import stores what the files hold', () => {
    it('a key with a translation registers its phrase with it, stored as human and served by the next catalog read; a key with none registers alone', async () => {
        const w = await take('import');
        const result = await importLegacyTranslations({ ...credentials(w), source: SOURCE, targets: { 'es-es': ES, 'fr-fr': FR }, apiUrl: fx.baseUrl });

        expect(result).toMatchObject({ success: true, reason: null, phrases: 3, translations: 4, humanTranslationsSaved: 4, humanTranslationsSkipped: 0 });
        expect(result.skipped).toEqual([
            { key: 'checkout.greet', locale: 'fr-fr', reason: 'missing' },
            { key: 'cart.items', locale: 'fr-fr', reason: 'missing' },
        ]);
        expect(await served(w, 'es-es')).toEqual({
            checkout: { 'Pay now': 'Pagar ahora', 'Hello {name}': 'Hola {name}' },
            cart: { [ITEMS]: '{count, plural, one {# artículo} other {# artículos}}' },
        });
        expect(await served(w, 'fr-fr')).toEqual({ checkout: { 'Pay now': 'Payer', 'Hello {name}': null }, cart: { [ITEMS]: null } });
    });

    it('past the organization’s human-translation word limit the rest are counted as skipped, and only the saved ones are served as imported', async () => {
        // The seeded limit is 3 words, counted on the source phrase, each translation judged in
        // the order sent: the first 2-word phrase fits, and the next two do not.
        const w = await take('quota');
        const source: LegacyKeyFile[] = [{ name: 'en.json', data: { a: 'Good morning', b: 'Good night', c: 'Good luck' } }];
        const es: LegacyKeyFile[] = [{ name: 'es.json', data: { a: 'Buenos días importados', b: 'Buenas noches importadas', c: 'Buena suerte importada' } }];
        const result = await importLegacyTranslations({ ...credentials(w), source, targets: { 'es-es': es }, apiUrl: fx.baseUrl });

        expect(result).toMatchObject({ success: true, phrases: 3, translations: 3, humanTranslationsSaved: 1, humanTranslationsSkipped: 2 });
        const catalog = (await served(w, 'es-es')).__uncategorized__ ?? {};
        expect(Object.keys(catalog).sort(), 'every phrase registered').toEqual(['Good luck', 'Good morning', 'Good night']);
        const imported = new Set(Object.values(es[0]!.data as Record<string, string>));
        expect(catalog['Good morning']).toBe('Buenos días importados');
        expect(Object.values(catalog).filter((value) => value !== null && imported.has(value)), 'the skipped ones are not served as imported').toHaveLength(1);
    });

    it('more phrases than the API takes in one request go in batches of its limit, and every one is stored', async () => {
        const w = await take('many');
        // The limit is the API's to say: the clone sets a small one, so a few keys cross it.
        LangsysAppAPI.setBaseUrl(fx.baseUrl);
        const project = await LangsysAppAPI.get('authorize-project/[projectid]', {}, { credentials: credentials(w) });
        const limit = (project.data as { langsys_settings: { translatable_items: { batch_limit: number } } }).langsys_settings.translatable_items.batch_limit;
        const n = 2 * limit + 1;
        expect(n, 'few enough requests for the API’s throttle').toBeLessThanOrEqual(60);
        const keys = Array.from({ length: n }, (_, i) => `k${i}`);
        const source: LegacyKeyFile[] = [{ name: 'en.json', data: { bulk: Object.fromEntries(keys.map((k, i) => [k, `Item ${i}`])) } }];
        const es: LegacyKeyFile[] = [{ name: 'es.json', data: { bulk: Object.fromEntries(keys.map((k, i) => [k, `Artículo ${i}`])) } }];

        const requests = recordRequests();
        const result = await importLegacyTranslations({ ...credentials(w), source, targets: { 'es-es': es }, apiUrl: fx.baseUrl });

        const sizes = requests.filter((r) => r.method === 'POST').map((r) => r.body.translatable_items.length);
        expect(sizes).toEqual([limit, limit, 1]);
        expect(result).toMatchObject({ success: true, phrases: n, translations: n, humanTranslationsSaved: n, humanTranslationsSkipped: 0 });
        expect((await served(w, 'es-es')).bulk).toEqual(Object.fromEntries(keys.map((_, i) => [`Item ${i}`, `Artículo ${i}`])));
    });

    it('langsys-import runs the same import from files on disk', async () => {
        const w = await take('import');
        const files: Record<string, string> = {
            'en.json': JSON.stringify({ checkout: { submit: 'Pay now' } }),
            'es.json': JSON.stringify({ checkout: { submit: 'Pagar ahora' } }),
        };
        let out = '';
        const status = await runImportCli(['--source', 'en.json', '--target', 'es-es=es.json', '--api-url', fx.baseUrl], { LANGSYS_PROJECT_ID: w.project(), LANGSYS_API_KEY: w.key('k-write') }, {
            stdout: (text) => void (out += text),
            stderr: (text) => void (out += text),
            readFile: (path) => files[path]!,
        });

        expect(status, out).toBe(0);
        expect(out).toBe('Registered 1 phrase(s) with 1 translation(s): 1 stored as human translations, 0 past the human-translation word limit and left for machine translation.\n');
        expect(await served(w, 'es-es')).toEqual({ checkout: { 'Pay now': 'Pagar ahora' } });
    });
});

describe('MIG-9: what the import refuses', () => {
    it('a locale the project does not target, its base locale included, is refused before anything is sent, and the clone holds nothing', async () => {
        const w = await take('import');
        const requests = recordRequests();
        for (const locale of ['de-de', 'en', 'EN']) {
            await expect(importLegacyTranslations({ ...credentials(w), source: SOURCE, targets: { 'es-es': ES, [locale]: FR }, apiUrl: fx.baseUrl }), locale).rejects.toThrow(LegacyImportError);
        }
        expect(requests.map((r) => r.method)).toEqual(['GET', 'GET', 'GET']);
        expect(await served(w, 'es-es')).toEqual({});
    });

    it('control: the API refuses a non-target locale sent anyway, 422 naming its entry, and a map keyed by locale, the form the import never sends; it writes nothing', async () => {
        const w = await take('import');
        LangsysAppAPI.setBaseUrl(fx.baseUrl);
        const answer = await LangsysAppAPI.createTranslatableItems(
            [{ type: 'phrase', phrase: 'Pay now', category: 'checkout', translations: [{ locale: 'de-de', translation: 'Jetzt zahlen' }] }],
            { credentials: credentials(w) }
        );
        expect([answer.status, answer.http?.status]).toEqual([false, 422]);
        const refusal = JSON.stringify(answer.data);
        expect(refusal).toContain('"translatable_items.0.translations.0.locale"');
        expect(refusal).toContain('invalid_option');

        const map = await LangsysAppAPI.createTranslatableItems([{ type: 'phrase', phrase: 'Pay now', category: 'checkout', translations: { 'es-es': 'Pagar ahora' } }], {
            credentials: credentials(w),
        });
        expect([map.status, map.http?.status]).toEqual([false, 422]);
        const entries = (map.data as { error?: { errors?: Array<{ field?: string; code?: string }> } }).error?.errors ?? [];
        expect(entries.map((e) => [e.field?.startsWith('translatable_items.0.translations'), e.code])).toEqual([[true, 'invalid_type']]);
        expect(await served(w, 'es-es')).toEqual({});
    });

    it('a read key imports nothing and says why: only the project is read', async () => {
        const w = await take('import');
        const requests = recordRequests();
        const result = await importLegacyTranslations({ ...credentials(w, 'k-read'), source: SOURCE, targets: { 'es-es': ES }, apiUrl: fx.baseUrl });

        expect(result).toMatchObject({ success: false, reason: 'not_write_enabled', phrases: 0, translations: 0, humanTranslationsSaved: 0 });
        expect(requests.map((r) => `${r.method} ${r.route}`)).toEqual([`GET authorize-project/${w.project()}`]);
        expect(await served(w, 'es-es')).toEqual({});
    });

    it('a refused batch stops the import as a failure, with the API’s reason, and never throws', async () => {
        const w = await take('import', [{ method: 'POST', path: '/translatable-items', status: 500 }]);
        const result = await importLegacyTranslations({ ...credentials(w), source: SOURCE, targets: { 'es-es': ES }, apiUrl: fx.baseUrl });

        expect(result).toMatchObject({ success: false, reason: 'send_failed', phrases: 0, translations: 0 });
        expect(result.errors[0]).toMatch(/^HTTP 500/);
        expect(result.errors, 'the API’s own reason, from its answer').toContain('Internal server error.');
        expect(await served(w, 'es-es')).toEqual({});
    });
});
