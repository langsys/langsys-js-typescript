import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importLegacyTranslations, LegacyImportError, planLegacyImport } from '../src/import.js';
import { IMPORT_USAGE, runImportCli } from '../src/import-cli.js';
import { createLegacyKeys, LegacyFormatError, type LegacyKeyFile } from '../src/legacy-keys.js';
import { createSignal } from '../src/signal.js';
import { currentlyLoadedLocale, sTranslations, writeEnabled } from '../src/stores.js';
import { Translations } from '../src/translations.js';

/**
 * MIG-9's import, the part that needs no API: what it sends for a set of files, and what it
 * refuses before any request. What the API stores is graded on the SDK test clone
 * (`contract-import`).
 */

const SOURCE: LegacyKeyFile[] = [
    {
        name: 'locales/en.json',
        format: 'i18next',
        data: {
            checkout: { submit: 'Pay\u0007 now', greet: 'Hello {{name}}', total: 'Total: {{amount}}' },
            cart: { items_one: '{{count}} item', items_other: '{{count}} items' },
            Welcome: 'Welcome',
        },
    },
];

describe('MIG-9: what an import sends', () => {
    let tr: Translations;
    const queued = () => (tr as unknown as { missingTokens: Array<{ token: string; category: string }> }).missingTokens;

    beforeEach(() => {
        // In Node, t() queues a miss on the server write lane; its flush is stubbed to a request
        // that never answers, so nothing leaves the process.
        vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
        tr = new Translations({ projectid: 'p', key: 'k', sUserLocale: createSignal('en'), baseLocale: 'en', ssrTokenStrategy: 'server' });
        sTranslations.set({ __uncategorized__: { __category__: '__uncategorized__', __symbol__: '__uncategorized__' } } as never);
        currentlyLoadedLocale.set('en');
        writeEnabled.set(true);
        tr.settle();
        queued().length = 0;
    });
    afterEach(() => {
        tr.destroy();
        writeEnabled.set(undefined);
        vi.unstubAllGlobals();
    });

    it('every key of the source files registers as the phrase t() registers for it, in the same category', () => {
        const plan = planLegacyImport(SOURCE, {});
        tr.setLegacyKeys(SOURCE);
        const t = tr.t as unknown as (key: string) => string;
        for (const key of createLegacyKeys(SOURCE).keys()) t(key);
        expect(plan.phrases.map((p) => [p.category ?? '', p.phrase])).toEqual(queued().map((q) => [q.category, q.token]));
        expect(plan.phrases.map((p) => p.phrase)).toEqual(['Pay now', 'Hello {name}', 'Total: {amount}', '{count, plural, one {# item} other {# items}}', 'Welcome']);
    });

    it('each target locale’s value is converted by its own file’s format, under the canonical locale', () => {
        const plan = planLegacyImport(SOURCE, {
            es_ES: [{ name: 'locales/es.json', format: 'i18next', data: { checkout: { greet: 'Hola {{name}}' }, cart: { items_one: '{{count}} artículo', items_other: '{{count}} artículos' } } }],
            'fr-FR': [{ name: 'locales/fr.json', format: 'vue-i18n', data: { cart: { items: 'article | articles' } } }],
        });
        const by = (phrase: string) => plan.phrases.find((p) => p.phrase === phrase)!.translations;
        expect(by('Hello {name}')).toEqual({ 'es-es': 'Hola {name}' });
        // A key with plural forms in one file and a pipe string in another: each file's own format reads it.
        expect(by('{count, plural, one {# item} other {# items}}')).toEqual({
            'es-es': '{count, plural, one {# artículo} other {# artículos}}',
            'fr-fr': '{count, plural, =1 {article} other {articles}}',
        });
    });

    it('a missing, empty or unconverted value is not a translation: it is listed, and the phrase registers without it', () => {
        const plan = planLegacyImport(SOURCE, {
            'es-es': [{ name: 'es.json', format: 'i18next', data: { checkout: { submit: 'Pagar\u0007 ahora', greet: '  ', total: 'Total: %(amount).2f' } } }],
        });
        const submit = plan.phrases.find((p) => p.phrase === 'Pay now')!;
        expect(submit.translations, 'its C0 controls dropped, as the phrase’s are').toEqual({ 'es-es': 'Pagar ahora' });
        expect(plan.phrases.find((p) => p.phrase === 'Hello {name}')!.translations).toEqual({});
        expect(plan.skipped).toEqual([
            { key: 'checkout.greet', locale: 'es-es', reason: 'empty' },
            { key: 'checkout.total', locale: 'es-es', reason: 'not_converted' },
            { key: 'cart.items', locale: 'es-es', reason: 'missing' },
            { key: 'Welcome', locale: 'es-es', reason: 'missing' },
        ]);
    });

    it('keys whose values are one phrase in one category send it once, with the first key’s translation in each locale', () => {
        const plan = planLegacyImport([{ name: 'en.json', data: { ui: { ok: 'OK', confirm: 'OK' }, dialog: { ok: 'OK' } } }], {
            'es-es': [{ name: 'es.json', data: { ui: { ok: 'Vale', confirm: 'Aceptar' }, dialog: { ok: 'De acuerdo' } } }],
        });
        expect(plan.phrases).toEqual([
            { key: 'ui.ok', phrase: 'OK', category: 'ui', translations: { 'es-es': 'Vale' } },
            { key: 'dialog.ok', phrase: 'OK', category: 'dialog', translations: { 'es-es': 'De acuerdo' } },
        ]);
        expect(plan.conflicts).toEqual([{ key: 'ui.confirm', locale: 'es-es', translation: 'Aceptar', keptKey: 'ui.ok', keptTranslation: 'Vale' }]);
    });

    it('a key sharing a phrase is no conflict where its translation is the same, or where the first key has none there', () => {
        const plan = planLegacyImport([{ name: 'en.json', data: { evening: 'Good evening, {{name}}.', night: 'Good evening, {{name}}.', late: 'Good evening, {{name}}.' } }], {
            'es-es': [{ name: 'es.json', data: { evening: 'Buenas tardes, {{name}}.', night: 'Buenas noches, {{name}}.', late: 'Buenas tardes, {{name}}.' } }],
            'fr-fr': [{ name: 'fr.json', data: { night: 'Bonsoir, {{name}}.', late: 'Bonne nuit, {{name}}.' } }],
        });
        expect(plan.phrases).toEqual([
            { key: 'evening', phrase: 'Good evening, {name}.', category: null, translations: { 'es-es': 'Buenas tardes, {name}.', 'fr-fr': 'Bonsoir, {name}.' } },
        ]);
        expect(plan.conflicts).toEqual([
            { key: 'night', locale: 'es-es', translation: 'Buenas noches, {name}.', keptKey: 'evening', keptTranslation: 'Buenas tardes, {name}.' },
            { key: 'late', locale: 'fr-fr', translation: 'Bonne nuit, {name}.', keptKey: 'night', keptTranslation: 'Bonsoir, {name}.' },
        ]);
    });

    it('every source file’s keys are imported, each key once, as the first file holding it answers it', () => {
        const plan = planLegacyImport(
            [
                { name: 'a.json', data: { ui: { ok: 'OK', cancel: 'Cancel' } } },
                { name: 'b.json', data: { ui: { ok: 'Okay', save: 'Save' } } },
            ],
            {}
        );
        expect(plan.phrases.map((p) => [p.key, p.phrase])).toEqual([
            ['ui.ok', 'OK'],
            ['ui.cancel', 'Cancel'],
            ['ui.save', 'Save'],
        ]);
    });

    it('a namespaced file’s keys are under its namespace, which is their category; a blank value registers nothing', () => {
        const plan = planLegacyImport([{ name: 'common.json', namespace: 'common', data: { save: 'Save', blank: ' \u0007 ' } }], {});
        expect(plan.phrases).toEqual([{ key: 'common.save', phrase: 'Save', category: 'common', translations: {} }]);
    });

    it('a source value the conversion cannot express registers as written, as t() registers it, and is listed with its file (MIG-4)', () => {
        const plan = planLegacyImport([{ name: 'locales/en.json', data: { total: 'Total: %(amount).2f', ok: 'OK' } }], {});
        expect(plan.phrases.map((p) => p.phrase)).toEqual(['Total: %(amount).2f', 'OK']);
        expect(plan.unconverted).toEqual([{ key: 'total', file: 'locales/en.json', issue: expect.stringContaining('%(amount).2f') }]);
    });

    it('a locale named two ways is one locale: its files are read in the order given, and a key either holds is a translation', () => {
        const plan = planLegacyImport([{ name: 'en.json', data: { ok: 'OK', cancel: 'Cancel' } }], {
            es_ES: [{ name: 'a.json', data: { ok: 'Vale' } }],
            'es-es': [{ name: 'b.json', data: { ok: 'De acuerdo', cancel: 'Cancelar' } }],
        });
        expect(plan.phrases.map((p) => p.translations)).toEqual([{ 'es-es': 'Vale' }, { 'es-es': 'Cancelar' }]);
        expect(plan.skipped).toEqual([]);
    });

    it('a file in a format this core does not read is refused, source or target', () => {
        expect(() => planLegacyImport([{ name: 'lang/en/messages.php', data: {} }], {})).toThrow(LegacyFormatError);
        expect(() => planLegacyImport(SOURCE, { 'es-es': [{ name: 'es.po', data: {} }] })).toThrow(LegacyFormatError);
    });
});

describe('MIG-9: what an import refuses before any request', () => {
    let fetches: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        fetches = vi.fn(async () => {
            throw new Error('no request is expected');
        });
        vi.stubGlobal('fetch', fetches);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('without a project or a key', async () => {
        await expect(importLegacyTranslations({ projectid: '', key: 'k', source: SOURCE, targets: {} })).rejects.toThrow(LegacyImportError);
        await expect(importLegacyTranslations({ projectid: 'p', key: '', source: SOURCE, targets: {} })).rejects.toThrow(LegacyImportError);
        expect(fetches).not.toHaveBeenCalled();
    });

    it('source files that hold no key', async () => {
        await expect(importLegacyTranslations({ projectid: 'p', key: 'k', source: [{ name: 'en.json', data: {} }], targets: {} })).rejects.toThrow(/Nothing to import: the source files \(en\.json\) hold no keys/);
        expect(fetches).not.toHaveBeenCalled();
    });

    it('in a browser, where a key that can write never belongs', async () => {
        vi.stubGlobal('window', {});
        vi.stubGlobal('document', {});
        await expect(importLegacyTranslations({ projectid: 'p', key: 'k', source: SOURCE, targets: {} })).rejects.toThrow(/runs in Node/);
        expect(fetches).not.toHaveBeenCalled();
    });
});

describe('MIG-9: in a browser’s worker the import refuses, as in its page', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('a worker has no window or document, and still refuses before any request', async () => {
        const fetches = vi.fn();
        vi.stubGlobal('fetch', fetches);
        vi.stubGlobal('importScripts', () => {});
        await expect(importLegacyTranslations({ projectid: 'p', key: 'k', source: SOURCE, targets: {} })).rejects.toThrow(/runs in Node/);
        expect(fetches).not.toHaveBeenCalled();
    });
});

describe('MIG-9: the batch limit is the API’s to say, read as init() reads it', () => {
    const phrases = 3;
    async function batchesFor(batchLimit: unknown): Promise<number[]> {
        const sizes: number[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init: RequestInit) => {
                const body = (data: unknown) => ({ ok: true, status: 200, statusText: 'OK', url, headers: new Headers(), json: async () => ({ status: true, data }) });
                if (init.method === 'POST') {
                    const items = (JSON.parse(String(init.body)) as { translatable_items: unknown[] }).translatable_items;
                    sizes.push(items.length);
                    return body({ human_translations_saved: 0, human_translations_skipped: 0 });
                }
                return body({ base_locale: 'en', target_locales: ['es-es'], write_enabled: true, langsys_settings: { translatable_items: { batch_limit: batchLimit } } });
            })
        );
        const source: LegacyKeyFile[] = [{ name: 'en.json', data: Object.fromEntries(Array.from({ length: phrases }, (_, i) => [`k${i}`, `Item ${i}`])) }];
        const result = await importLegacyTranslations({ projectid: 'p', key: 'k', source, targets: { 'es-es': [] }, apiUrl: 'http://test/api' });
        expect(result).toMatchObject({ success: true, phrases });
        return sizes;
    }
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('a translation left past the word limit is named by its key, in whichever batch it was sent', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init: RequestInit) => {
                const body = (data: unknown) => ({ ok: true, status: 200, statusText: 'OK', url, headers: new Headers(), json: async () => ({ status: true, data }) });
                if (init.method !== 'POST') return body({ base_locale: 'en', target_locales: ['es-es'], write_enabled: true, langsys_settings: { translatable_items: { batch_limit: 2 } } });
                const items = (JSON.parse(String(init.body)) as { translatable_items: Array<{ phrase: string }> }).translatable_items;
                const last = items.length - 1;
                return body({
                    human_translations_saved: last,
                    human_translations_skipped: 1,
                    skipped_translations: [{ field: `translatable_items.${last}.translations.0`, phrase: items[last]!.phrase, category: null, locale: 'es-es' }],
                });
            })
        );
        const source: LegacyKeyFile[] = [{ name: 'en.json', data: { a: 'One', b: 'Two', c: 'Three' } }];
        const targets = { 'es-es': [{ name: 'es.json', data: { a: 'Uno', b: 'Dos', c: 'Tres' } }] };
        const result = await importLegacyTranslations({ projectid: 'p', key: 'k', source, targets, apiUrl: 'http://test/api' });
        expect(result.humanTranslationsSkipped).toBe(2);
        expect(result.wordLimitSkipped).toEqual([
            { key: 'b', locale: 'es-es' },
            { key: 'c', locale: 'es-es' },
        ]);
    });

    it('control: a limit the API gives splits the batches', async () => {
        expect(await batchesFor(2)).toEqual([2, 1]);
    });

    it.each([['a string', '2'], ['zero', 0], ['a fraction', 1.5], ['a negative', -2], ['none', undefined]])('%s is no limit: the default of 200 holds', async (_, limit) => {
        expect(await batchesFor(limit)).toEqual([phrases]);
    });
});

describe('MIG-9: the langsys-import command', () => {
    const FILES: Record<string, string> = {
        'locales/en/common.json': JSON.stringify({ save: 'Save', greet: 'Hello {{name}}' }),
        'locales/es/common.json': JSON.stringify({ save: 'Guardar' }),
        'broken.json': '{ not json',
    };
    let out: string;
    let err: string;
    const io = {
        stdout: (text: string) => void (out += text),
        stderr: (text: string) => void (err += text),
        readFile: (path: string) => {
            if (!(path in FILES)) throw new Error('ENOENT: no such file');
            return FILES[path]!;
        },
    };
    const run = (argv: string[], env: Record<string, string> = {}) => runImportCli(argv, env, io);
    let fetches: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        out = '';
        err = '';
        fetches = vi.fn(async () => {
            throw new Error('no request is expected');
        });
        vi.stubGlobal('fetch', fetches);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('a sent import exits by what Langsys stored', () => {
        const apiAnswering = (skippedForTheLimit: number) =>
            vi.fn(async (url: string, init: RequestInit) => {
                const body = (data: unknown) => ({ ok: true, status: 200, statusText: 'OK', url, headers: new Headers(), json: async () => ({ status: true, data }) });
                if (init.method === 'POST')
                    return body({
                        human_translations_saved: 1 - skippedForTheLimit,
                        human_translations_skipped: skippedForTheLimit,
                        skipped_translations: skippedForTheLimit ? [{ field: 'translatable_items.0.translations.0', phrase: 'Save', category: null, locale: 'es-es' }] : [],
                    });
                return body({ base_locale: 'en', target_locales: ['es-es'], write_enabled: true });
            });
        const argv = ['--source', 'locales/en/common.json', '--target', 'es-es=locales/es/common.json', '--project', 'p', '--key', 'k', '--api-url', 'http://test/api'];

        it('every translation stored: 0, whatever keys a target file lacks', async () => {
            vi.stubGlobal('fetch', apiAnswering(0));
            expect(await run(argv)).toBe(0);
        });

        it('a translation left past the word limit is not imported: 1, so a script keeps the files', async () => {
            vi.stubGlobal('fetch', apiAnswering(1));
            expect(await run(argv)).toBe(1);
            expect(out).toContain('1 past the human-translation word limit');
            expect(out).toContain('Past the human-translation word limit, not stored (keep these in your files):\n  es-es  save\n');
        });
    });

    it('--help prints the usage and exits 0', async () => {
        expect(await run(['--help'])).toBe(0);
        expect(out).toBe(IMPORT_USAGE);
    });

    it('a dry run plans from the files with no key and no request; --namespaces names each file’s namespace after it', async () => {
        const argv = ['--source', 'locales/en/common.json', '--target=es-es=locales/es/common.json', '--namespaces', '--dry-run'];
        expect(await run(argv)).toBe(0);
        expect(out).toBe('Would register 2 phrase(s) with 1 translation(s).\nNot translations, left for machine translation:\n  es-es  common.greet: missing\n');
        out = '';
        expect(await run([...argv, '--json'])).toBe(0);
        expect(JSON.parse(out)).toEqual({
            phrases: [
                { key: 'common.save', phrase: 'Save', category: 'common', translations: { 'es-es': 'Guardar' } },
                { key: 'common.greet', phrase: 'Hello {name}', category: 'common', translations: {} },
            ],
            skipped: [{ key: 'common.greet', locale: 'es-es', reason: 'missing' }],
            unconverted: [],
            conflicts: [],
        });
        expect(fetches).not.toHaveBeenCalled();
    });

    it('a dry run lists a translation set aside for another key’s', async () => {
        FILES['same/en.json'] = JSON.stringify({ ok: 'OK', confirm: 'OK' });
        FILES['same/es.json'] = JSON.stringify({ ok: 'Vale', confirm: 'Aceptar' });
        expect(await run(['--source', 'same/en.json', '--target', 'es-es=same/es.json', '--dry-run'])).toBe(0);
        expect(out).toBe(
            'Would register 1 phrase(s) with 1 translation(s).\n' +
                "Same text as another key, with a different translation; the other key's is kept (word one differently, or put it in a content block, to keep both):\n" +
                '  es-es  confirm: "Aceptar", set aside for ok: "Vale"\n'
        );
    });

    it.each(['--namespaces=false', '--dry-run=false', '--json=1', '--help=yes'])('a switch given a value, %s, is a usage error', async (flag) => {
        expect(await run(['--source', 'locales/en/common.json', '--target', 'es-es=locales/es/common.json', flag])).toBe(2);
        expect(err).toMatch(/takes no value/);
        expect(fetches).not.toHaveBeenCalled();
    });

    it('a dry run lists the source values registered as written, with their files', async () => {
        FILES['locales/en/total.json'] = JSON.stringify({ total: 'Total: %(amount).2f' });
        expect(await run(['--source', 'locales/en/total.json', '--target', 'es-es=locales/es/common.json', '--dry-run'])).toBe(0);
        expect(out).toMatch(/^Would register 1 phrase\(s\) with 0 translation\(s\)\.\nRegistered as written, not converted \(rewrite these as Langsys source text\):\n {2}locales\/en\/total\.json {2}total: /);
    });

    it('--format applies to every file', async () => {
        expect(await run(['--source', 'locales/en/common.json', '--target', 'es-es=locales/es/common.json', '--format', 'gettext', '--dry-run'])).toBe(2);
        expect(err).toMatch(/gettext/);
    });

    it.each([
        [['--source', 'locales/en/common.json'], /at least one target locale/],
        [['--target', 'es-es=locales/es/common.json'], /at least one source-language file/],
        [['--source', 'locales/en/common.json', '--target', 'locales/es/common.json'], /--target takes <locale>=<file>/],
        [['--source'], /--source needs a value/],
        [['--sauce', 'x'], /Unknown argument: --sauce/],
    ])('a usage error exits 2 with the usage: %j', async (argv, message) => {
        expect(await run(argv)).toBe(2);
        expect(err).toMatch(message);
        expect(err).toContain(IMPORT_USAGE);
    });

    it('a file it cannot read, or one that is not JSON, exits 2 naming it', async () => {
        expect(await run(['--source', 'missing.json', '--target', 'es-es=locales/es/common.json', '--dry-run'])).toBe(2);
        expect(err).toMatch(/Cannot read missing\.json/);
        err = '';
        expect(await run(['--source', 'broken.json', '--target', 'es-es=locales/es/common.json', '--dry-run'])).toBe(2);
        expect(err).toMatch(/broken\.json is not JSON/);
    });

    it('without a project or a key it exits 2 and sends nothing; the key is read from LANGSYS_API_KEY', async () => {
        const argv = ['--source', 'locales/en/common.json', '--target', 'es-es=locales/es/common.json'];
        expect(await run(argv, { LANGSYS_API_KEY: 'k' })).toBe(2);
        expect(err).toMatch(/--project or LANGSYS_PROJECT_ID/);
        err = '';
        expect(await run(argv, { LANGSYS_PROJECT_ID: 'p' })).toBe(2);
        expect(err).toMatch(/LANGSYS_API_KEY/);
        expect(fetches).not.toHaveBeenCalled();
    });
});
