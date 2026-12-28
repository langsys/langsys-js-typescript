/**
 * The one-time import of an app's existing translations (MIG-9), for a browser app's
 * Node build step: `importLegacyTranslations()` here, and the `langsys-import` command
 * over it.
 *
 * Before an app on i18n keys deletes its other languages' files, the import registers
 * each key's phrase together with the same key's translation in every target locale, so
 * the work already done shows in the Translation Manager as human translations instead of
 * being machine-translated again. A key's phrase is the one `t()` registers for that key
 * in the legacy-key mode (MIG-3, MIG-4), and its translations are converted the same way.
 *
 * It needs a key that can write, so it runs in Node and never in a browser.
 */
import { DEFAULT_API_URL, LangsysAppAPI, type ApiCredentials } from './api.js';
import { normalizeTokenText, stripC0Controls } from './identity.js';
import { createLegacyKeys, type LegacyKeyFile, type LegacyKeys } from './legacy-keys.js';
import { canonicalizeLocale } from './locale.js';

export interface LegacyImportOptions {
    projectid: string;
    /** A key that can write: `write`, or `ip_write` from an address its allow-list holds. */
    key: string;
    /** The source-language files, as `init()` takes them in `legacyKeys`. Their keys are what is imported. */
    source: LegacyKeyFile[];
    /** Each target locale's files, holding translations of the same keys. */
    targets: Record<string, LegacyKeyFile[]>;
    /** The API's address. The production API by default. */
    apiUrl?: string;
}

/** Why a key's value in a target locale is not imported as its translation. */
export type LegacyImportSkipReason = 'missing' | 'empty' | 'not_converted';

export interface LegacyImportSkip {
    key: string;
    locale: string;
    reason: LegacyImportSkipReason;
}

/**
 * A key whose translation in a locale was set aside: the key registers as the same phrase, in the
 * same category, as an earlier key, which gives that phrase its translation there.
 */
export interface LegacyImportConflict {
    key: string;
    locale: string;
    translation: string;
    /** The earlier key, whose translation the phrase keeps. */
    keptKey: string;
    keptTranslation: string;
}

/** A translation the API left out because the organization's human-translated words were used up. */
export interface LegacyImportWordLimitSkip {
    key: string;
    locale: string;
}

/** A phrase as the import sends it, with each target locale's translation. */
export interface LegacyImportPhrase {
    key: string;
    phrase: string;
    /** The key's category (MIG-5), or null for none. */
    category: string | null;
    /** Locale to translation, in the canonical lowercase form. */
    translations: Record<string, string>;
}

/** A source value the conversion cannot express, registered as written, as `t()` registers it (MIG-4). */
export interface LegacyImportUnconverted {
    key: string;
    /** The source file that holds it. */
    file: string;
    /** What the conversion could not express. */
    issue: string;
}

export interface LegacyImportPlan {
    /** One per phrase: keys whose values convert to the same phrase in the same category are sent once. */
    phrases: LegacyImportPhrase[];
    /** A key's value in a target locale that is not a translation: missing, empty, or not converted. */
    skipped: LegacyImportSkip[];
    /** Source values registered as written because the conversion cannot express them, each with its file. */
    unconverted: LegacyImportUnconverted[];
    /** Translations set aside for an earlier key's, where keys share their phrase but not its translation. */
    conflicts: LegacyImportConflict[];
}

export interface LegacyImportResult {
    /** True once every batch was accepted. */
    success: boolean;
    /** Why nothing, or not everything, was sent. Null on success. */
    reason: 'not_write_enabled' | 'send_failed' | null;
    /** The API's errors for a refused batch. */
    errors: string[];
    /** Phrases and translations in the batches the API accepted. */
    phrases: number;
    translations: number;
    /** Translations the API stored as human translations. */
    humanTranslationsSaved: number;
    /** Translations past the organization's human-translation word limit, left for machine translation. */
    humanTranslationsSkipped: number;
    /** Each of those, by key and locale, as the API names them. Empty from an API that only counts them. */
    wordLimitSkipped: LegacyImportWordLimitSkip[];
    /** What was not a translation, by key and locale. Those locales are left for machine translation. */
    skipped: LegacyImportSkip[];
    /** Source values registered as written because the conversion cannot express them. */
    unconverted: LegacyImportUnconverted[];
    /** Translations set aside for an earlier key's, where keys share their phrase but not its translation. */
    conflicts: LegacyImportConflict[];
}

/** A configuration the import refuses before any phrase is sent. */
export class LegacyImportError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LegacyImportError';
    }
}

/**
 * What an import of these files sends, read with no key and no network: each key of the
 * source files as the phrase `t()` registers for it, with the same key's value in each
 * target locale converted the same way. A target value that is missing, empty or not
 * converted is not a translation; it is listed in `skipped` and the phrase registers
 * without it. A source value the conversion cannot express registers as written and is
 * listed in `unconverted`. Keys whose values convert to the same phrase in the same category
 * register it once, with the first key's translation in each locale; another key's different
 * translation there is listed in `conflicts`. A locale named in two spellings (`es_ES`, `es-es`) is one
 * locale, its files read in the order given. Throws `LegacyFormatError` for a file this
 * core does not read (MIG-7).
 */
export function planLegacyImport(source: LegacyKeyFile[], targets: Record<string, LegacyKeyFile[]>): LegacyImportPlan {
    const keys = createLegacyKeys(source);
    const byLocale = new Map<string, LegacyKeyFile[]>();
    for (const [locale, files] of Object.entries(targets)) {
        const canonical = canonicalLocale(locale);
        byLocale.set(canonical, [...(byLocale.get(canonical) ?? []), ...files]);
    }
    const readers: Array<[string, LegacyKeys]> = [...byLocale].map(([locale, files]) => [locale, createLegacyKeys(files)]);

    const phrases = new Map<string, LegacyImportPhrase>();
    const skipped: LegacyImportSkip[] = [];
    const unconverted: LegacyImportUnconverted[] = [];
    const conflicts: LegacyImportConflict[] = [];
    const keptKeys = new Map<string, string>();
    for (const key of keys.keys()) {
        const hit = keys.resolve(key);
        if (!hit) continue;
        // Registered as t() registers the key: its C0 controls dropped, nothing else. A value
        // that is blank once collapsed registers nothing.
        const phrase = stripC0Controls(hit.phrase);
        if (normalizeTokenText(phrase) === '') continue;
        if (!hit.recognised) unconverted.push({ key, file: hit.file, issue: hit.issue ?? 'not converted' });
        const category = hit.category || null;
        const id = JSON.stringify([category, phrase]);
        let entry = phrases.get(id);
        if (!entry) phrases.set(id, (entry = { key, phrase, category, translations: {} }));

        for (const [locale, reader] of readers) {
            const translated = reader.resolve(key);
            const reason: LegacyImportSkipReason | null = !translated
                ? 'missing'
                : normalizeTokenText(translated.phrase) === ''
                  ? 'empty'
                  : !translated.recognised
                    ? 'not_converted'
                    : null;
            if (reason) {
                skipped.push({ key, locale, reason });
                continue;
            }
            const translation = stripC0Controls(translated!.phrase);
            const kept = entry.translations[locale];
            if (kept === undefined) {
                entry.translations[locale] = translation;
                keptKeys.set(JSON.stringify([id, locale]), key);
            } else if (kept !== translation) {
                conflicts.push({ key, locale, translation, keptKey: keptKeys.get(JSON.stringify([id, locale]))!, keptTranslation: kept });
            }
        }
    }
    return { phrases: [...phrases.values()], skipped, unconverted, conflicts };
}

/**
 * Register every key of the source files as its phrase, with each target locale's
 * translation of the same key, through `POST /api/translatable-items` (MIG-9). The API
 * stores them as human translations, and past the organization's human-translation word
 * limit leaves the rest for machine translation; the result counts both.
 *
 * Refused by throwing `LegacyImportError`, with no phrase sent: a locale the project does
 * not target, its base locale included, which takes reading the project; source files
 * that hold no key; a key or project the API does not accept. A session that may not
 * write sends nothing but that read and answers
 * `reason: 'not_write_enabled'`. A refused batch stops the import and answers
 * `reason: 'send_failed'` with what the earlier batches stored; it never throws.
 */
export async function importLegacyTranslations(options: LegacyImportOptions): Promise<LegacyImportResult> {
    if ((typeof window !== 'undefined' && typeof document !== 'undefined') || typeof (globalThis as { importScripts?: unknown }).importScripts === 'function') {
        throw new LegacyImportError('importLegacyTranslations() runs in Node: it needs a key that can write, which never belongs in a browser or one of its workers.');
    }
    const { projectid, key } = options;
    if (!projectid || !key) throw new LegacyImportError('importLegacyTranslations() needs a project id and an API key.');

    const plan = planLegacyImport(options.source, options.targets);
    if (plan.phrases.length === 0) {
        throw new LegacyImportError(`Nothing to import: the source files (${options.source.map((f) => f.name).join(', ') || 'none'}) hold no keys.`);
    }

    LangsysAppAPI.setBaseUrl(options.apiUrl ?? DEFAULT_API_URL);
    const credentials: ApiCredentials = { projectid, key };
    const authorized = await LangsysAppAPI.get('authorize-project/[projectid]', {}, { credentials });
    if (!authorized.status) {
        throw new LegacyImportError(`The API did not accept this key for project ${projectid}: ${(authorized.errors ?? []).join('; ') || 'no reason given'}.`);
    }
    const project = (authorized.data ?? {}) as {
        base_locale?: string;
        target_locales?: string[];
        write_enabled?: boolean;
        langsys_settings?: { translatable_items?: { batch_limit?: number } };
    };

    const base = canonicalLocale(project.base_locale ?? '');
    const targeted = new Set((project.target_locales ?? []).map(canonicalLocale));
    for (const given of Object.keys(options.targets)) {
        const locale = canonicalLocale(given);
        if (locale === base) {
            throw new LegacyImportError(`${given} is the project's base locale: its files are the source, so it has no translations to import.`);
        }
        if (!targeted.has(locale)) {
            throw new LegacyImportError(`${given} is not a target locale of this project (${[...targeted].join(', ') || 'none'}), so its translations cannot be imported.`);
        }
    }

    const result: LegacyImportResult = {
        success: false,
        reason: null,
        errors: [],
        phrases: 0,
        translations: 0,
        humanTranslationsSaved: 0,
        humanTranslationsSkipped: 0,
        wordLimitSkipped: [],
        skipped: plan.skipped,
        unconverted: plan.unconverted,
        conflicts: plan.conflicts,
    };
    if (project.write_enabled !== true) {
        result.reason = 'not_write_enabled';
        return result;
    }

    // The API's cap on one request, honoured as init() honours it; anything but a positive whole number is not one.
    const reported = project.langsys_settings?.translatable_items?.batch_limit;
    const limit = typeof reported === 'number' && Number.isInteger(reported) && reported > 0 ? reported : 200;
    for (let start = 0; start < plan.phrases.length; start += limit) {
        const batch = plan.phrases.slice(start, start + limit);
        const items = batch.map(({ phrase, category, translations }) => ({
            type: 'phrase',
            phrase,
            category,
            ...(Object.keys(translations).length
                ? { translations: Object.entries(translations).map(([locale, translation]) => ({ locale, translation })) }
                : {}),
        }));
        let answer: Awaited<ReturnType<typeof LangsysAppAPI.createTranslatableItems>>;
        try {
            answer = await LangsysAppAPI.createTranslatableItems(items, { credentials });
        } catch (error) {
            answer = { status: false, errors: [error instanceof Error ? error.message : String(error)] };
        }
        if (!answer.status) {
            // The status line, then the API's own reason when its answer carries one.
            const refusal = (answer.data as { error?: { message?: unknown } } | undefined)?.error?.message;
            result.reason = 'send_failed';
            result.errors = [...(answer.errors ?? []).map(String), ...(typeof refusal === 'string' && refusal ? [refusal] : [])];
            return result;
        }
        const data = (answer.data ?? {}) as { human_translations_saved?: number; human_translations_skipped?: number; skipped_translations?: unknown };
        result.phrases += batch.length;
        result.translations += batch.reduce((sum, entry) => sum + Object.keys(entry.translations).length, 0);
        result.humanTranslationsSaved += Number(data.human_translations_saved ?? 0);
        result.humanTranslationsSkipped += Number(data.human_translations_skipped ?? 0);
        result.wordLimitSkipped.push(...wordLimitSkips(data.skipped_translations, batch));
    }
    result.success = true;
    return result;
}

/**
 * The API names each translation it left out by where it was sent (`translatable_items.3.translations.1`)
 * and its locale; the item's index is its place in this batch, so its key is the batch's.
 */
function wordLimitSkips(reported: unknown, batch: LegacyImportPhrase[]): LegacyImportWordLimitSkip[] {
    if (!Array.isArray(reported)) return [];
    return reported.flatMap((entry) => {
        const { field, locale } = (entry ?? {}) as { field?: unknown; locale?: unknown };
        const index = typeof field === 'string' ? field.match(/^[^.]+\.(\d+)\./)?.[1] : undefined;
        const phrase = index === undefined ? undefined : batch[Number(index)];
        return phrase && typeof locale === 'string' ? [{ key: phrase.key, locale }] : [];
    });
}

/** A locale as the API and the core compare it: WIRE-3's `_` read as `-`, then the canonical lowercase form. */
function canonicalLocale(locale: string): string {
    return canonicalizeLocale(locale.replace(/_/g, '-'));
}

export type { LegacyKeyFile } from './legacy-keys.js';
export { LegacyFormatError } from './legacy-keys.js';
