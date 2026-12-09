import { IntlMessageFormat } from 'intl-messageformat';
import { normalizeMarkupPlaceholders } from './identity.js';
import { logger } from './logger.js';

/**
 * Re-exported, not defined here: the CAPTURE-time rewrite is an identity rule
 * and lives in `identity.ts` with the other one. Kept on this module's surface
 * because eight call sites and both entry points import it from here.
 */
export { normalizeMarkupPlaceholders };

/**
 * Detects ICU MessageFormat syntax in a translation string.
 *
 *   - Matches a translation's `{var, plural, …}`, `{var, select, …}`, `{var, selectordinal, …}`,
 *     `{var, number, …}`, `{var, date, …}`, `{var, time, …}`.
 *   - Also matches the style-less forms `{var, number}`, `{var, date}`,
 *     `{var, time}` — valid ICU with the locale-default style.
 *   - Doesn't match plain interpolation slots like `{name}` or `{count}`.
 *
 * Exported because the Translation Manager UI needs the same detection logic
 * to decide whether to render a plural-slot editor vs. a single text field.
 */
export function isICU(template: string): boolean {
    return ICU_PATTERN.test(template);
}

// `[,}]` after the keyword: a style argument may follow (`{n, number, ::…}`)
// or the argument may close immediately (`{n, number}` — locale-default style).
const ICU_PATTERN = /\{[^{}]+,\s*(plural|select|selectordinal|number|date|time)\s*[,}]/;

/**
 * Accept `%name%` at RENDER time, not only at capture time.
 *
 * `normalizeMarkupPlaceholders` has always converted `%name%` to `{name}` where
 * content is captured, because Svelte and JSX consume a bare `{name}` in markup
 * and `%name%` is what an author can actually type there. But nothing applied it
 * on the way out, so a translation stored with `%name%` rendered the percent
 * signs to the reader verbatim: `interpolate('Hi %name%', { name: 'Ada' })`
 * returned `'Hi %name%'`.
 *
 * Conversion is CONDITIONAL on the key being supplied, which matters: a blanket
 * rewrite would treat any `%word%` as a placeholder, so `'Save 20% %off%'` or
 * prose containing `%s` patterns could be mangled into a `{…}` that then renders
 * as a literal brace expression. Requiring a matching param means a string is
 * only reinterpreted when the caller demonstrably meant it as a placeholder.
 */
function adoptPercentPlaceholders(template: string, params: Record<string, unknown>): string {
    if (!template.includes('%') || !params) return template;
    return template.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (whole, name: string) =>
        Object.prototype.hasOwnProperty.call(params, name) ? `{${name}}` : whole
    );
}


/** Keys `%name%` can carry — the same shape `adoptPercentPlaceholders` matches. */
const IDENTIFIER_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `name_gender` → `name`: the gender companion of a placeholder (see `findUnusedParamKeys`). */
const GENDER_COMPANION = /^(.+)_gender$/;

/** Escape a params key for literal use inside a RegExp. */
function escapeForRegExp(key: string): string {
    return key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Params keys that have NO matching placeholder in `texts`.
 *
 * A key counts as used when it appears as `{key}`, as the name of an ICU
 * argument with a format (a plural, a select, a number), or as `%key%`.
 * Surrounding whitespace is tolerated in the brace forms.
 *
 * BOTH SPELLINGS, because `interpolate` resolves both. It used to accept the
 * brace forms only, on the stated assumption that texts arrive canonical
 * (post-`normalizeMarkupPlaceholders`). That held for the two internal callers
 * and still does — `<Translate>` normalizes its tokens at capture and
 * `<Phrase>`'s string comes out of `encodeRichText` already rewritten — but it
 * stopped being true of the function itself once `interpolate` began adopting
 * `%name%` at render time. A caller passing a raw stored translation then got
 * `name` reported unused for a param that renders perfectly, and
 * `warnUnmatchedParams` told them to "write %name% instead" — which is what they
 * had written. This predicate and `adoptPercentPlaceholders` have to agree about
 * what a placeholder is; they are two halves of one rule.
 *
 * The percent spelling is accepted only for keys that are IDENTIFIERS, matching
 * `adoptPercentPlaceholders` exactly. A key like `a.b` never resolves from
 * `%a.b%` — accepting it here would suppress a warning that is correct.
 *
 * A `<name>_gender` key counts as used wherever `name` is a placeholder. Langsys
 * promotes a plain `{name}` to `{name_gender, select, …}` in gendered target
 * locales, so an app passes the gender beside the value (`GenderParamsFor` types
 * it), and the source text a caller checks never names it. Only a placeholder's
 * companion: `team_gender` with no `{team}` in the text is still reported.
 */
export function findUnusedParamKeys(texts: string[], params: Record<string, unknown> | undefined): string[] {
    if (!params) return [];
    const keys = Object.keys(params);
    if (!keys.length || !texts.length) return keys;

    // The separator is a literal NUL, written as an ESCAPE and never as the byte
    // itself. A raw 0x00 in a source file makes git classify it as binary: no
    // diff, no blame, no 3-way merge, and every change to this file becomes
    // invisible to review while still shipping. It hid here once already.
    const haystack = texts.join('\0');
    const isPlaceholder = (key: string): boolean => {
        const escaped = escapeForRegExp(key);
        const percent = IDENTIFIER_KEY.test(key) ? `|%${escaped}%` : '';
        return new RegExp(`\\{\\s*${escaped}\\s*[,}]${percent}`).test(haystack);
    };
    return keys.filter((key) => {
        if (isPlaceholder(key)) return false;
        const genderOf = GENDER_COMPANION.exec(key)?.[1];
        return !(genderOf && isPlaceholder(genderOf));
    });
}

/**
 * Debug-time warning for the single most common markup-interpolation mistake:
 * writing `{name}` instead of `%name%` inside `<Translate>`/`<Phrase>` content.
 *
 * We can't see the mistake directly — Svelte and JSX substitute `{name}` at
 * compile time, so the SDK only ever receives the already-substituted text.
 * But the fingerprint is unmistakable: params were supplied and NONE of their
 * keys survive as placeholders in the captured content. Left undetected this
 * fails silently (the base locale still looks right), so it's worth naming
 * explicitly.
 *
 * Only emits when debug logging is on — silent in production.
 */
export function warnUnmatchedParams(
    source: string,
    texts: string[],
    params: Record<string, unknown> | undefined,
    context?: string,
): void {
    if (!logger.debugEnabled) return;

    const unused = findUnusedParamKeys(texts, params);
    if (!unused.length) return;

    const keyList = unused.map((key) => `%${key}%`).join(', ');
    // Framework-neutral wording: the brace spelling that gets eaten differs by
    // framework (Svelte/JSX consume `{key}`, Vue consumes `{{ key }}`), and the
    // SDK has no idea which one it's running under.
    logger.warn(
        `${source} received params with no matching placeholder in its content: ${keyList}.` +
            ` If you wrote {${unused[0]}} or {{ ${unused[0]} }} in markup, your framework's template` +
            ` compiler substituted it before Langsys saw the text — write %${unused[0]}% instead.` +
            (context ? ` [${context}]` : ''),
    );
}

/**
 * Substitute placeholders in a translated string with values from `params`.
 *
 * Two paths:
 *   - ICU MessageFormat (target string contains `{var, plural|select|…, …}`):
 *     parsed and formatted via `intl-messageformat`, which knows every
 *     target locale's plural rules (Arabic's 6 categories, Russian's 4,
 *     etc.) and gender-select branches.
 *   - Simple `{name}` interpolation: cheap regex replacement. Unknown
 *     placeholders are left untouched so missing data is visible to the
 *     developer rather than silently rendering empty strings. Number and
 *     Date values are formatted per the target locale's CLDR rules
 *     (`Intl.NumberFormat` / `Intl.DateTimeFormat`) — pass numbers as
 *     strings to opt out (e.g. IDs and codes that must not get grouping
 *     separators).
 *
 * Malformed ICU falls through to simple interpolation rather than throwing,
 * so the developer sees a broken-but-visible string instead of a runtime crash.
 * Backend-side validation in langsys-ai is supposed to prevent this — the
 * fall-through is defense in depth.
 *
 * `locale` is required for ICU formatting (drives plural-rule selection).
 * Falls back to `'en'` if absent — simple-interpolation path ignores it.
 *
 * `params` may be omitted, and behaves as an empty map: a select or plural renders
 * its `other` branch (ICU-1). Omitting it used to throw a TypeError inside recovery.
 *
 * `options` routes the two notices to the caller instead of this module's logger,
 * for a host with a logger of its own — a server with a per-instance debug
 * setting, where this module's process-wide logger is the wrong switch. Its
 * `plainNumbers` prints numbers as a legacy key's source framework prints them
 * (MIG-4). See `InterpolateOptions`.
 */
export function interpolate(
    template: string,
    params: Record<string, unknown> = {},
    locale?: string,
    options: InterpolateOptions = {},
): string {
    template = adoptPercentPlaceholders(template, params);
    const plain = options.plainNumbers === true;

    if (isICU(template)) {
        const resolved = locale || 'en';
        const message = (source: string | IcuNode[]) => new IntlMessageFormat(source as never, resolved, undefined, plain ? { formatters: PLAIN_FORMATTERS } : undefined);
        // A null value does NOT throw — `intl-messageformat` coerces it (null
        // becomes 0, so `{count, plural…}` renders "0 items"). That would make a
        // bug indistinguishable from valid data: a real empty cart and a failure
        // to pass the count would render identically. So null is routed straight
        // to recovery, where it is treated as missing — matching langsys-php,
        // which tests this explicitly. A genuine 0 is untouched and still
        // renders "0 items".
        const hasNullParam = !!params && Object.values(params).some((value) => value === null);
        let formatterError: unknown;
        if (!hasNullParam) {
            try {
                const parsed = message(template);
                return formatIcu(plain ? parsed : numbersFormatted(parsed, params, resolved), params, resolved);
            } catch (error) {
                formatterError = error;
            }
        }
        // `.ast` is typed private but is the parsed message the library formats
        // from, and `IntlMessageFormat` accepts an AST in place of a string.
        // Reaching for it avoids taking a second runtime dependency on the
        // parser just to re-parse what's already parsed. A phrase that does not
        // parse has no branches to select, so it takes the simple path.
        let ast: unknown;
        try {
            ast = (new IntlMessageFormat(template, resolved) as unknown as { ast?: unknown }).ast;
        } catch {
            return simpleInterpolate(template, params, locale, plain);
        }
        if (!Array.isArray(ast)) return simpleInterpolate(template, params, locale, plain);

        // A missing argument throws. Recover the sentence rather than dumping
        // ICU source to the page — see `_recoverMissingArgs`.
        const defaulted: string[] = [];
        const recovered = _recoverMissingArgs(JSON.parse(JSON.stringify(ast)) as IcuNode[], params, defaulted);
        if (defaulted.length) {
            if (options.onDefaulted) options.onDefaulted([...new Set(defaulted)], template, resolved);
            else noteDefaultedArgs(template, resolved, defaulted);
        }
        if (defaulted.length || formatterError === undefined) {
            try {
                return formatIcu(message(withNumberArgs(recovered, params)), params, resolved);
            } catch (error) {
                formatterError = error;
            }
        }

        // Nothing was missing, or the recovered message still would not format:
        // the formatter itself failed on this phrase (ICU-6). Render it without
        // the formatter, and say so at every log level.
        if (options.onFormatterFailure) options.onFormatterFailure(formatterError, template, resolved);
        else noteFormatterFailure(template, resolved, formatterError);
        return renderWithoutFormatter(ast as IcuNode[], params, resolved, undefined, undefined, plain);
    }
    return simpleInterpolate(template, params, locale, plain);
}

/**
 * The argument names `interpolate` would default for these params (ICU-4): each
 * `select`, `plural` or plain argument the template uses and `params` does not
 * supply (`null` counts as not supplied), once each, in the order the recovery
 * meets them. Empty for a plain template or one that does not parse.
 *
 * The same walk `interpolate` recovers with, so a host that emits the notice
 * through its own logger names exactly the arguments the render defaulted.
 */
export function defaultedArguments(template: string, params: Record<string, unknown> = {}, locale = 'en'): string[] {
    template = adoptPercentPlaceholders(template, params);
    if (!isICU(template)) return [];
    let ast: unknown;
    try {
        ast = (new IntlMessageFormat(template, locale) as unknown as { ast?: unknown }).ast;
    } catch {
        return [];
    }
    if (!Array.isArray(ast)) return [];
    const defaulted: string[] = [];
    _recoverMissingArgs(JSON.parse(JSON.stringify(ast)) as IcuNode[], params, defaulted);
    return [...new Set(defaulted)];
}

/**
 * Where `interpolate` reports what it recovered from. Each handler, when given,
 * replaces this module's logger for that notice and is called on EVERY
 * occurrence: gating and deduplication are then the caller's, so a host applies
 * its own debug switch and its own `(template, locale)` dedupe. What the core
 * logger does, and what a handler should reproduce:
 *
 * - `onDefaulted` (ICU-4): a missing argument was recovered with its neutral
 *   branch. Debug level only; names every defaulted argument, once each, and the
 *   locale.
 * - `onFormatterFailure` (ICU-6): the formatter failed and the SDK's own branch
 *   selection rendered the phrase. At every log level, naming the phrase, the
 *   locale and the error.
 */
export interface InterpolateOptions {
    onDefaulted?: (names: string[], template: string, locale: string) => void;
    onFormatterFailure?: (error: unknown, template: string, locale: string) => void;
    /**
     * Print number params as plain digits, as a legacy key's source framework prints
     * them (MIG-4): `String(n)`, with no grouping and no locale decimal sign, so
     * `© {year}` with 2026 is `© 2026` in every locale. It holds for a plain `{n}`, an
     * unstyled `{n, number}` and a plural's `#`, which still selects its branch by the
     * number. A styled number argument (`{n, number, percent}`, a skeleton) and a date
     * format as they do without it. `t()` sets it for a legacy key hit.
     */
    plainNumbers?: boolean;
}

/**
 * The formatters intl-messageformat takes for `plainNumbers`: a number with no style,
 * which is what `#` and an unstyled `{n, number}` ask for, is written as `String(n)`;
 * a styled one, a date and the plural rules are the platform's, as by default.
 */
const plainFormatterCache = new Map<string, unknown>();
function cachedFormatter<T>(kind: string, args: unknown[], make: () => T): T {
    const key = JSON.stringify([kind, args]);
    let held = plainFormatterCache.get(key) as T | undefined;
    if (held === undefined) {
        held = make();
        plainFormatterCache.set(key, held);
    }
    return held;
}
const PLAIN_NUMBER = { format: (value: number | bigint) => String(value) } as unknown as Intl.NumberFormat;
const PLAIN_FORMATTERS = {
    getNumberFormat: (locales?: string | string[], options?: Intl.NumberFormatOptions) =>
        options === undefined ? PLAIN_NUMBER : cachedFormatter('number', [locales, options], () => new Intl.NumberFormat(locales, options)),
    getDateTimeFormat: (locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
        cachedFormatter('date', [locales, options], () => new Intl.DateTimeFormat(locales, options)),
    getPluralRules: (locales?: string | string[], options?: Intl.PluralRulesOptions) =>
        cachedFormatter('plural', [locales, options], () => new Intl.PluralRules(locales, options)),
};

/** ICU AST node types we care about (from `@formatjs/icu-messageformat-parser`). */
const ICU_LITERAL = 0;
const ICU_ARGUMENT = 1;
const ICU_NUMBER = 2;
const ICU_DATE = 3;
const ICU_TIME = 4;
const ICU_SELECT = 5;
const ICU_PLURAL = 6;
const ICU_POUND = 7;
const ICU_TAG = 8;

interface IcuNode {
    type: number;
    style?: null;
    value?: string;
    options?: Record<string, { value: IcuNode[] }>;
    children?: IcuNode[];
    offset?: number;
    pluralType?: 'cardinal' | 'ordinal';
}

/**
 * Rewrite an ICU AST so a MISSING argument degrades gracefully instead of
 * taking the whole message down.
 *
 * Why this is reachable without any caller mistake: langsys-ai's ICU promoter
 * can *introduce* a select argument the source phrase never had — a plain
 * `{name}` becomes `{name_gender, select, …}` in gendered target locales. An
 * application may pass `name_gender` beside `name`, and most never do: the
 * argument appears nowhere in the phrase the developer wrote, and few apps know
 * the user's gender. Every app translating into a gendered locale hits this.
 *
 * The recovery, agreed with `langsys-php` so a shared catalog can't render two
 * different sentences for the same input:
 *
 *  - **`select`** → take the `other` branch. Recoverable: `other` is exactly
 *    what an unknown gender should render, so the sentence comes out correct.
 *  - **`plural`** → take the `other` branch, rendering `#` as `{argName}`.
 *    Nothing can be inferred for a count, so this is only made less bad: the
 *    sentence survives with a visible gap.
 *  - **plain arguments** (`{name}`, `{n, number}`, dates) → render as
 *    `{argName}`, matching the simple path's rule that unknown keys stay
 *    visible rather than blanking.
 *
 * Elements whose argument IS supplied are left untouched and recursed into, so
 * a missing argument nested inside a satisfied branch is still recovered.
 * `plural`/`select` without an `other` branch is malformed ICU — left alone, so
 * it falls through to the simple path as before.
 */
/**
 * Templates already reported on, keyed by template+locale.
 *
 * Recovery is silent by design in production — that is the whole point — but
 * silence is also what makes the argument undiscoverable: it does not appear in
 * the source phrase, so a developer has no way to learn that `{name}` became
 * `{name_gender, select, …}` in Spanish and that their app could be supplying
 * it. Debug mode is the one place they can be told. Deduped because this runs
 * on every render of every string.
 */
const notifiedDefaults = new Set<string>();

function noteDefaultedArgs(template: string, locale: string, names: string[]): void {
    if (!logger.debugEnabled) return;

    const key = `${locale}\0${template}`;
    if (notifiedDefaults.has(key)) return;
    notifiedDefaults.add(key);

    const unique = [...new Set(names)];
    logger.warn(
        `Interpolation defaulted ${unique.length === 1 ? 'argument' : 'arguments'} ${unique
            .map((n) => `"${n}"`)
            .join(', ')} while rendering a '${locale}' string. The translated phrase asks for ` +
            `${unique.length === 1 ? 'it' : 'them'} but the source phrase does not, which is normal — a gendered ` +
            `target locale can introduce an argument the source never had. The neutral branch was used. Pass ` +
            `${unique.length === 1 ? 'the value' : 'the values'} in \`params\` if your app knows ${unique.length === 1 ? 'it' : 'them'}.`
    );
}

function _recoverMissingArgs(
    nodes: IcuNode[],
    params: Record<string, unknown>,
    defaulted: string[]
): IcuNode[] {
    const out: IcuNode[] = [];

    for (const node of nodes) {
        const name = node.value;
        // `null` counts as missing, matching the simple path where a present-
        // but-null value is left visible rather than rendered as 0 or "null".
        const value = name !== undefined && name in params ? params[name] : undefined;
        const supplied = value !== undefined && value !== null;

        if (node.type === ICU_TAG) {
            out.push({ ...node, children: _recoverMissingArgs(node.children ?? [], params, defaulted) });
            continue;
        }

        if (node.type === ICU_SELECT || node.type === ICU_PLURAL) {
            if (supplied) {
                const options: Record<string, { value: IcuNode[] }> = {};
                for (const [key, branch] of Object.entries(node.options ?? {})) {
                    options[key] = { value: _recoverMissingArgs(branch.value, params, defaulted) };
                }
                out.push({ ...node, options });
                continue;
            }
            const other = node.options?.other;
            if (!other) {
                out.push(node); // malformed — let the simple path handle it
                continue;
            }
            if (name) defaulted.push(name);
            const branch = _recoverMissingArgs(other.value, params, defaulted);
            // `#` has no count to render, so show the argument name instead.
            out.push(
                ...branch.map((child) =>
                    child.type === ICU_POUND ? { type: ICU_LITERAL, value: `{${name}}` } : child,
                ),
            );
            continue;
        }

        if (
            !supplied &&
            (node.type === ICU_ARGUMENT ||
                node.type === ICU_NUMBER ||
                node.type === ICU_DATE ||
                node.type === ICU_TIME)
        ) {
            if (name) defaulted.push(name);
            out.push({ type: ICU_LITERAL, value: `{${name}}` });
            continue;
        }

        out.push(node);
    }

    return out;
}

/** Templates whose formatter failure has been reported, keyed by template+locale. */
const notifiedFailures = new Set<string>();

/**
 * A formatter failure warns whether or not debug logging is on, unlike the
 * defaulted-argument notice above: a missing argument is normal, while a phrase
 * the formatter cannot render is a defect somebody has to fix. Deduped per
 * (template, locale) because this runs on every render.
 */
function noteFormatterFailure(template: string, locale: string, error: unknown): void {
    const key = `${locale}\0${template}`;
    if (notifiedFailures.has(key)) return;
    notifiedFailures.add(key);

    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
        `The message formatter failed on a '${locale}' phrase, so it was rendered by the SDK's own branch ` +
            `selection. Fix the phrase: ${JSON.stringify(template)}. Formatter error: ${reason}`
    );
}

/**
 * Render a parsed ICU message without the formatter (ICU-6), the way
 * `_recoverMissingArgs` treats a missing argument: each `select` or `plural`
 * takes the branch for its supplied value and the construct itself is dropped,
 * supplied values are filled in, and an unsupplied one stays visible as
 * `{argName}`. Never returns the raw construct.
 *
 * Plural branch order is ICU's: an exact `=N` on the value first, then the
 * value's CLDR category in the render locale (after the offset), then `other`.
 * Numbers format as the formatter path formats them (`numbersFormatted`), a name the
 * message selects on included: it stays as written. With `plain`, every number is
 * written as `String(n)`, as `plainNumbers` writes it.
 */
function renderWithoutFormatter(
    nodes: IcuNode[],
    params: Record<string, unknown>,
    locale: string,
    pound?: number | string,
    selected: Set<string> = selectNames(nodes),
    plain = false
): string {
    let out = '';
    for (const node of nodes) {
        const name = node.value;
        const value = name !== undefined && params && name in params ? params[name] : undefined;
        const supplied = value !== undefined && value !== null;

        switch (node.type) {
            case ICU_LITERAL:
                out += node.value ?? '';
                break;
            case ICU_POUND:
                out += pound === undefined ? '#' : typeof pound === 'string' ? pound : formatScalar(pound, locale, plain);
                break;
            case ICU_TAG:
                out += `<${name}>${renderWithoutFormatter(node.children ?? [], params, locale, pound, selected, plain)}</${name}>`;
                break;
            case ICU_SELECT: {
                const options = node.options ?? {};
                const branch = (supplied ? options[String(value)] : undefined) ?? options.other;
                out += branch ? renderWithoutFormatter(branch.value, params, locale, pound, selected, plain) : `{${name}}`;
                break;
            }
            case ICU_PLURAL: {
                const options = node.options ?? {};
                const count = supplied ? Number(value) : NaN;
                if (Number.isNaN(count)) {
                    const other = options.other;
                    // `#` has no count to render, so show the argument name instead.
                    out += other ? renderWithoutFormatter(other.value, params, locale, `{${name}}`, selected, plain) : `{${name}}`;
                    break;
                }
                const adjusted = count - (node.offset ?? 0);
                let branch = options[`=${count}`];
                if (!branch) {
                    try {
                        branch = options[new Intl.PluralRules(locale, { type: node.pluralType ?? 'cardinal' }).select(adjusted)];
                    } catch {
                        // no CLDR rules for this locale: `other` below
                    }
                }
                branch = branch ?? options.other;
                out += branch ? renderWithoutFormatter(branch.value, params, locale, adjusted, selected, plain) : `{${name}}`;
                break;
            }
            default:
                // Plain, number, date and time arguments.
                if (!supplied) out += `{${name}}`;
                else if (node.type === ICU_ARGUMENT && selected.has(name!) && isNumeric(value)) out += String(value);
                else out += formatScalar(value, locale, plain);
        }
    }
    return out;
}

/**
 * The message with every plain argument that is given a number turned into a number
 * argument, so `{n}` renders `1.234,5` in German as it does outside ICU and as langsys-php
 * renders it (it formats a plain number with NumberFormatter before ICU sees it).
 * intl-messageformat formats only `{n, number}` and `#`, and writes a number in a plain
 * `{n}`, or a count written as `{count}` inside its own plural, as `String(n)`. The server
 * adds ICU to a translation per language, so an app can't know which of its sentences that
 * would leave unformatted. A string stays a string, which is how a caller opts out, as on
 * the simple path. A name the message also selects on stays as written, as langsys-php
 * leaves it: a select's value is a key, and `{n}` beside it repeats that key.
 */
function numbersFormatted(message: IntlMessageFormat, params: Record<string, unknown>, locale: string): IntlMessageFormat {
    const ast = (message as unknown as { ast?: unknown }).ast;
    if (!Array.isArray(ast)) return message;
    const rewritten = withNumberArgs(ast as IcuNode[], params);
    return rewritten === ast ? message : new IntlMessageFormat(rewritten as never, locale);
}

/** `nodes` with each plain argument given a number made a number argument; the same array when none is. */
function withNumberArgs(nodes: IcuNode[], params: Record<string, unknown>, selected: Set<string> = selectNames(nodes)): IcuNode[] {
    let changed = false;
    const out = nodes.map((node) => {
        const name = node.value;
        if (node.type === ICU_ARGUMENT && name !== undefined && !selected.has(name) && params && isNumeric(params[name])) {
            changed = true;
            return { ...node, type: ICU_NUMBER, style: null };
        }
        // A tag reaches the formatter only when the caller passes a handler for it.
        if (node.type === ICU_TAG && node.children) {
            const children = withNumberArgs(node.children, params, selected);
            if (children === node.children) return node;
            changed = true;
            return { ...node, children };
        }
        if ((node.type === ICU_SELECT || node.type === ICU_PLURAL) && node.options) {
            let branchChanged = false;
            const options: Record<string, { value: IcuNode[] }> = {};
            for (const [key, branch] of Object.entries(node.options)) {
                const value = withNumberArgs(branch.value, params, selected);
                if (value !== branch.value) branchChanged = true;
                options[key] = { ...branch, value };
            }
            if (!branchChanged) return node;
            changed = true;
            return { ...node, options };
        }
        return node;
    });
    return changed ? out : nodes;
}

/** Every name a `select` in these nodes selects on, at any depth. */
function selectNames(nodes: IcuNode[], names: Set<string> = new Set()): Set<string> {
    for (const node of nodes) {
        if (node.type === ICU_SELECT && node.value !== undefined) names.add(node.value);
        if (node.children) selectNames(node.children, names);
        for (const branch of Object.values(node.options ?? {})) selectNames(branch.value, names);
    }
    return names;
}

function isNumeric(value: unknown): boolean {
    return typeof value === 'number' || typeof value === 'bigint';
}

/**
 * An ICU message formatted to one string. When a plain argument is neither a string nor a
 * number (a Date, or `true`), the formatter returns its parts instead, or that one value
 * when it is the whole output, and it writes `false` as nothing. So a boolean goes in as
 * `true` or `false`, and any value that is not a string is written as the simple path
 * writes it (`formatScalar`).
 */
function formatIcu(message: IntlMessageFormat, params: Record<string, unknown>, locale: string): string {
    const scalars = Object.fromEntries(Object.entries(params ?? {}).map(([name, value]) => [name, typeof value === 'boolean' ? String(value) : value]));
    const out: unknown = message.format(scalars as never);
    if (typeof out === 'string') return out;
    return Array.isArray(out) ? out.map((part) => (typeof part === 'string' ? part : formatScalar(part, locale))).join('') : formatScalar(out, locale);
}

/** A supplied value as the simple path renders it: CLDR numbers, or plain digits with `plain`, and medium dates. */
function formatScalar(value: unknown, locale: string, plain = false): string {
    if (plain && isNumeric(value)) return String(value);
    try {
        if (value instanceof Date) return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(value);
        if (typeof value === 'number' || typeof value === 'bigint') return new Intl.NumberFormat(locale).format(value);
    } catch {
        // an invalid locale tag: the locale-blind rendering below
    }
    return value instanceof Date ? value.toISOString() : String(value);
}

function simpleInterpolate(template: string, params: Record<string, unknown>, locale?: string, plain = false): string {
    // The `[^{},]` character class excludes `{`, `}`, and `,` from placeholder
    // names so we don't accidentally consume ICU-shaped slots that somehow
    // routed through this path (e.g. malformed ICU after fall-through).
    return template.replace(/\{([^{},]+)\}/g, (match, rawKey: string) => {
        const key = rawKey.trim();
        if (!(key in params)) return match;
        const value = params[key];
        if (value === undefined || value === null) return match;
        // CLDR-formatted output for numbers and dates, mirroring what the ICU
        // defaults (`{n, number}`, `{d, date}` → medium) would produce. The
        // try/catch guards against invalid locale tags — fall back to the
        // locale-blind rendering rather than throwing mid-render.
        if (value instanceof Date) {
            try {
                return new Intl.DateTimeFormat(locale || 'en', { dateStyle: 'medium' }).format(value);
            } catch {
                return value.toISOString();
            }
        }
        if (typeof value === 'number' || typeof value === 'bigint') {
            if (plain) return String(value);
            try {
                return new Intl.NumberFormat(locale || 'en').format(value);
            } catch {
                return String(value);
            }
        }
        return String(value);
    });
}
