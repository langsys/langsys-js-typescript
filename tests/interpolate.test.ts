import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultedArguments, findUnusedParamKeys, interpolate, isICU, warnUnmatchedParams } from '../src/interpolate.js';
import { logger } from '../src/logger.js';

describe('isICU', () => {
    it('detects plural', () => {
        expect(isICU('{n, plural, one {# review} other {# reviews}}')).toBe(true);
    });

    it('detects select (gender)', () => {
        expect(isICU('{g, select, male {él} female {ella} other {ellos}}')).toBe(true);
    });

    it('detects selectordinal, number, date, time', () => {
        expect(isICU('{n, selectordinal, one {1st} other {#th}}')).toBe(true);
        expect(isICU('{n, number, ::compact-short}')).toBe(true);
        expect(isICU('{d, date, short}')).toBe(true);
        expect(isICU('{t, time, short}')).toBe(true);
    });

    it('detects style-less ICU args ({n, number} with locale-default style)', () => {
        expect(isICU('{n, number}')).toBe(true);
        expect(isICU('{d, date}')).toBe(true);
        expect(isICU('{t, time}')).toBe(true);
    });

    it('does not detect simple interpolation', () => {
        expect(isICU('Hello, {name}!')).toBe(false);
        expect(isICU('{count} items in your cart')).toBe(false);
        expect(isICU('plain text with no slots')).toBe(false);
    });

    it('tolerates the ICU keyword appearing as text only', () => {
        // No comma after the keyword → not ICU shape.
        expect(isICU('something plural here {n}')).toBe(false);
    });

    it('detects ICU mixed with regular text', () => {
        expect(isICU('Hello {name}, {n, plural, one {1 alert} other {# alerts}}')).toBe(true);
    });
});

describe('interpolate — simple {name} path', () => {
    it('substitutes a single placeholder', () => {
        expect(interpolate('Hello, {name}!', { name: 'X' })).toBe('Hello, X!');
    });

    it('substitutes multiple placeholders', () => {
        expect(interpolate('Hi {first} {last}', { first: 'A', last: 'B' })).toBe('Hi A B');
    });

    it('leaves unknown placeholders untouched (visible to dev)', () => {
        expect(interpolate('Hello, {name}!', {})).toBe('Hello, {name}!');
    });

    it('leaves null/undefined values untouched', () => {
        expect(interpolate('Hello, {name}!', { name: null })).toBe('Hello, {name}!');
        expect(interpolate('Hello, {name}!', { name: undefined })).toBe('Hello, {name}!');
    });

    it('coerces booleans via String()', () => {
        expect(interpolate('On: {b}', { b: true })).toBe('On: true');
    });

    it('formats numbers with the target locale CLDR rules', () => {
        expect(interpolate('Count: {n}', { n: 42 })).toBe('Count: 42');
        expect(interpolate('Count: {n}', { n: 1234.5 }, 'en')).toBe('Count: 1,234.5');
        expect(interpolate('Count: {n}', { n: 1234.5 }, 'de-DE')).toBe('Count: 1.234,5');
    });

    it('leaves string-typed numeric params untouched (opt-out for IDs)', () => {
        expect(interpolate('Order {id}', { id: '12345' }, 'en')).toBe('Order 12345');
    });

    it('formats Date values per locale (medium date style)', () => {
        const d = new Date('2026-05-27T12:00:00.000Z');
        const expectedEn = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(d);
        const expectedDe = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' }).format(d);
        expect(interpolate('When: {d}', { d }, 'en')).toBe(`When: ${expectedEn}`);
        expect(interpolate('When: {d}', { d }, 'de-DE')).toBe(`When: ${expectedDe}`);
    });

    it('trims keys with whitespace', () => {
        expect(interpolate('Hello, { name }!', { name: 'X' })).toBe('Hello, X!');
    });
});

describe('interpolate — ICU plural path', () => {
    it('renders en plural one/other correctly', () => {
        const tpl = '{n, plural, one {Based on # review} other {Based on # reviews}}';
        expect(interpolate(tpl, { n: 1 }, 'en')).toBe('Based on 1 review');
        expect(interpolate(tpl, { n: 5 }, 'en')).toBe('Based on 5 reviews');
        expect(interpolate(tpl, { n: 0 }, 'en')).toBe('Based on 0 reviews');
    });

    it('renders es-es plural one/other correctly', () => {
        const tpl = '{n, plural, one {Basado en # reseña} other {Basado en # reseñas}}';
        expect(interpolate(tpl, { n: 1 }, 'es-es')).toBe('Basado en 1 reseña');
        expect(interpolate(tpl, { n: 5 }, 'es-es')).toBe('Basado en 5 reseñas');
    });

    it('honors ar-sa six-category plural rules', () => {
        // Arabic distinguishes zero/one/two/few/many/other. Distinct branches:
        const tpl =
            '{n, plural, zero {zero-branch} one {one-branch} two {two-branch} few {few-branch} many {many-branch} other {other-branch}}';
        expect(interpolate(tpl, { n: 0 }, 'ar-sa')).toBe('zero-branch');
        expect(interpolate(tpl, { n: 1 }, 'ar-sa')).toBe('one-branch');
        expect(interpolate(tpl, { n: 2 }, 'ar-sa')).toBe('two-branch');
        // few: 3-10 are "few" in Arabic
        expect(interpolate(tpl, { n: 3 }, 'ar-sa')).toBe('few-branch');
        expect(interpolate(tpl, { n: 11 }, 'ar-sa')).toBe('many-branch');
    });

    it('falls back to other for missing categories', () => {
        const tpl = '{n, plural, other {fallback #}}';
        expect(interpolate(tpl, { n: 1 }, 'en')).toBe('fallback 1');
        expect(interpolate(tpl, { n: 100 }, 'en')).toBe('fallback 100');
    });
});

describe('interpolate — style-less ICU args', () => {
    it('formats {n, number} via the ICU path with locale-default style', () => {
        expect(interpolate('Total: {n, number}', { n: 1234.5 }, 'en')).toBe('Total: 1,234.5');
        expect(interpolate('Total: {n, number}', { n: 1234.5 }, 'de-DE')).toBe('Total: 1.234,5');
    });

    it('does not render {n, number} as a literal string', () => {
        expect(interpolate('Total: {n, number}', { n: 7 }, 'en')).not.toContain('{');
    });
});

describe('interpolate — ICU select (gender)', () => {
    it('selects the matching branch', () => {
        const tpl = '{g, select, male {Él} female {Ella} other {Elles}}';
        expect(interpolate(tpl, { g: 'male' }, 'es-es')).toBe('Él');
        expect(interpolate(tpl, { g: 'female' }, 'es-es')).toBe('Ella');
        expect(interpolate(tpl, { g: 'nonbinary' }, 'es-es')).toBe('Elles');
    });
});

describe('interpolate — mixed ICU + simple slots', () => {
    it('routes the whole template through ICU when ICU syntax is present', () => {
        // IntlMessageFormat handles {name} alongside ICU constructs natively.
        const tpl = 'Hello {name}, {n, plural, one {1 alert} other {# alerts}}';
        expect(interpolate(tpl, { name: 'Sarah', n: 1 }, 'en')).toBe('Hello Sarah, 1 alert');
        expect(interpolate(tpl, { name: 'Sarah', n: 5 }, 'en')).toBe('Hello Sarah, 5 alerts');
    });

    it('writes a Date or a boolean in a plain argument as the simple path does, as one string', () => {
        const d = new Date('2026-05-27T12:00:00.000Z');
        const tpl = '{n, plural, one {# alert} other {# alerts}} since {d}; muted {a}, pinned {b}';
        const out = interpolate(tpl, { n: 2, d, a: true, b: false }, 'de-DE');
        expect(out).toBe(`2 alerts since ${interpolate('{d}', { d }, 'de-DE')}; muted true, pinned false`);
        expect(typeof out).toBe('string');
    });

    it('the same where an argument is recovered: one the caller does not pass, and a null one', () => {
        const d = new Date('2026-05-27T12:00:00.000Z');
        const medium = interpolate('{d}', { d }, 'es-ES');
        expect(interpolate('{g, select, f {Ella} other {Elle}} desde {d}, fijado {b}', { d, b: false }, 'es-ES')).toBe(`Elle desde ${medium}, fijado false`);
        expect(interpolate('{n, plural, one {# item} other {# items}} since {d}, pinned {b}', { n: null, d, b: true }, 'es-ES')).toBe(`{n} items since ${medium}, pinned true`);
    });

    it('a Date that is the whole output of its branch is written as the simple path writes it', () => {
        const d = new Date('2026-05-27T12:00:00.000Z');
        expect(interpolate('{s, select, done {{d}} other {pending}}', { s: 'done', d }, 'de-DE')).toBe(interpolate('{d}', { d }, 'de-DE'));
    });

    // Reported by langsys-skill on 0.7.3: intl-messageformat formats only `{n, number}` and `#`,
    // so once the server made a translation ICU, a plain `{n}` lost its grouping and decimal mark.
    it('formats a number in a plain argument for the locale, as the simple path does', () => {
        const d = new Date('2026-03-14T12:00:00.000Z');
        const tpl = '{count, plural, one {Am {d}: # Element, {n}} other {Am {d}: # Elemente, {n}}}';
        expect(interpolate(tpl, { d, count: 2, n: 1234.5 }, 'de-DE')).toBe(`Am ${interpolate('{d}', { d }, 'de-DE')}: 2 Elemente, 1.234,5`);
        expect(interpolate('{g, select, female {Sie hat {n}} other {Er hat {n}}}', { g: 'female', n: 1234.5 }, 'de-DE')).toBe('Sie hat 1.234,5');
        expect(interpolate('{g, select, other {{n} / {big}}}', { g: 'x', n: 1234.5, big: 12345678901234567890n }, 'en')).toBe('1,234.5 / 12,345,678,901,234,567,890');
    });

    it('formats a count written as {count} inside its own plural, as # is', () => {
        expect(interpolate('{count, plural, one {{count} Element} other {{count} Elemente}}', { count: 1234 }, 'de-DE')).toBe('1.234 Elemente');
    });

    it('the same on the recovery path, where another argument is missing', () => {
        expect(interpolate('{g, select, f {Sie hat {n}} other {Hat {n}}}', { n: 1234.5 }, 'de-DE')).toBe('Hat 1.234,5');
    });

    it('a number in a tag the caller handles is formatted too', () => {
        const b = (chunks: unknown[]) => `[${chunks.join('')}]`;
        expect(interpolate('{g, select, other {<b>{n}</b>}}', { g: 'x', n: 1234.5, b } as never, 'de-DE')).toBe('[1.234,5]');
    });

    it('a name the phrase also selects on is written as given, as langsys-php writes it', () => {
        expect(interpolate('{n, select, other {o {n}}}', { n: 1234.5 }, 'de-DE')).toBe('o 1234.5');
        expect(interpolate('{g, select, other {{n, select, 1000 {k {n}} other {x}}}}', { g: 'x', n: 1000 }, 'de-DE')).toBe('k 1000');
        expect(interpolate('{n, plural, one {# item} other {{n} items}}', { n: 1234 }, 'de-DE')).toBe('1.234 items');
    });

    // A tag with no handler makes the formatter throw, so the phrase renders without it (ICU-6),
    // which formats numbers as the formatter path does: each case says the fallback ran.
    it('the same where the formatter fails and the phrase renders without it, a selected name as written', () => {
        const failures: unknown[] = [];
        const onFormatterFailure = (error: unknown) => failures.push(error);
        expect(interpolate('{g, select, other {<b>{n}</b>}}', { g: 'x', n: 1234.5 }, 'de-DE', { onFormatterFailure })).toBe('<b>1.234,5</b>');
        expect(interpolate('{n, select, other {<b>{n}</b>}}', { n: 1234.5 }, 'de-DE', { onFormatterFailure })).toBe('<b>1234.5</b>');
        expect(interpolate('{g, select, other {<b>{n, select, 1000 {k {n}} other {x}}</b>}}', { g: 'x', n: 1000 }, 'de-DE', { onFormatterFailure })).toBe('<b>k 1000</b>');
        expect(interpolate('{n, plural, one {<b># item</b>} other {<b>{n} items</b>}}', { n: 1234 }, 'de-DE', { onFormatterFailure })).toBe('<b>1.234 items</b>');
        expect(failures).toHaveLength(4);
    });

    it('control: a number passed as a string is written as given', () => {
        expect(interpolate('{g, select, other {Code {id}}}', { g: 'x', id: '12345' }, 'de-DE')).toBe('Code 12345');
    });

    it('control: a boolean still selects its branch', () => {
        const tpl = '{a, select, true {on} false {off} other {?}} {n, plural, one {# item} other {# items}}';
        expect(interpolate(tpl, { a: true, n: 1 }, 'en')).toBe('on 1 item');
        expect(interpolate(tpl, { a: false, n: 1 }, 'en')).toBe('off 1 item');
    });
});

describe('interpolate — malformed ICU fallback', () => {
    it('falls back to simple interpolation on parse failure (no throw)', () => {
        // Missing closing branch — IntlMessageFormat constructor throws.
        // Our fallback should silently route through simpleInterpolate so the
        // developer sees a broken-but-visible string rather than a runtime
        // crash. simpleInterpolate won't substitute `{n` (no closing brace)
        // so the original template is returned mostly intact.
        const malformed = '{n, plural, one {one #}';
        expect(() => interpolate(malformed, { n: 1 }, 'en')).not.toThrow();
    });

    it('does not consume ICU-shaped slots in fallback', () => {
        // simpleInterpolate's regex excludes `,` from key chars so malformed
        // ICU content doesn't get incorrectly substituted.
        const malformed = '{n, plural, one {one #}';
        const out = interpolate(malformed, { n: 1 }, 'en');
        expect(out).toBe(malformed);
    });
});

describe('interpolate — missing select arguments fall back to `other`', () => {
    // The ICU promoter in langsys-ai introduces a select argument the source
    // phrase never carried (`{name}` → `{name_gender, select, …}` in the
    // gendered target locales), so apps that don't know their user's gender
    // can't supply it. Those apps must get the neutral branch, not raw ICU.
    const welcome =
        '{name_gender, select, male {Bienvenido, {name}!} female {Bienvenida, {name}!} other {Te damos la bienvenida, {name}!}}';

    it('uses the supplied branch when the argument is present', () => {
        expect(interpolate(welcome, { name: 'Laura', name_gender: 'female' }, 'es')).toBe('Bienvenida, Laura!');
        expect(interpolate(welcome, { name: 'Diego', name_gender: 'male' }, 'es')).toBe('Bienvenido, Diego!');
    });

    it('falls back to `other` when the argument is absent', () => {
        expect(interpolate(welcome, { name: 'Laura' }, 'es')).toBe('Te damos la bienvenida, Laura!');
    });

    it('treats null and undefined as absent', () => {
        expect(interpolate(welcome, { name: 'Laura', name_gender: null }, 'es')).toBe('Te damos la bienvenida, Laura!');
        expect(interpolate(welcome, { name: 'Laura', name_gender: undefined }, 'es')).toBe(
            'Te damos la bienvenida, Laura!'
        );
    });

    it('routes an unrecognized value to `other` (ICU select semantics)', () => {
        expect(interpolate(welcome, { name: 'Laura', name_gender: 'nonbinary' }, 'es')).toBe(
            'Te damos la bienvenida, Laura!'
        );
    });

    it('fills only the missing argument when several selects are present', () => {
        const tpl = '{a_gender, select, female {Ella} other {Elle}} y {b_gender, select, female {ella} other {elle}}';
        expect(interpolate(tpl, { a_gender: 'female' }, 'es')).toBe('Ella y elle');
    });

    it('fills selects nested inside a plural branch', () => {
        const tpl = '{n, plural, one {{g, select, female {Una invitada} other {Un invitado}}} other {# invitados}}';
        expect(interpolate(tpl, { n: 1 }, 'es')).toBe('Un invitado');
        expect(interpolate(tpl, { n: 1, g: 'female' }, 'es')).toBe('Una invitada');
    });

    it('fills plurals nested inside a select branch', () => {
        const tpl =
            '{g, select, female {Ella tiene {n, plural, one {# mensaje} other {# mensajes}}} other {Tiene {n, plural, one {# mensaje} other {# mensajes}}}}';
        expect(interpolate(tpl, { n: 3 }, 'es')).toBe('Tiene 3 mensajes');
        expect(interpolate(tpl, { n: 3, g: 'female' }, 'es')).toBe('Ella tiene 3 mensajes');
    });

    it('leaves plural-only templates untouched (no select args to fill)', () => {
        const tpl = '{n, plural, one {# mensaje} other {# mensajes}}';
        expect(interpolate(tpl, { n: 1 }, 'es')).toBe('1 mensaje');
    });

    it('still recovers rather than throwing when a plural argument is missing', () => {
        const tpl = '{n, plural, one {# mensaje} other {# mensajes}}';
        expect(() => interpolate(tpl, {}, 'es')).not.toThrow();
    });
});

describe('interpolate — a recovered argument survives the format call', () => {
    // Cross-leg hole PHP hit live: if recovery rewrites the missing nodes but
    // the ORIGINAL params object still reaches the formatter, a
    // present-but-null argument gets substituted as an EMPTY STRING, erasing
    // the `{argName}` literal the rewrite just produced. Their fixture row went
    // from '{count} items' to ' items'.
    //
    // This leg is safe by a different mechanism than theirs, and the mechanism
    // is the thing worth pinning: recovery REPLACES the argument node with a
    // literal, so no node bearing that name survives for the formatter to
    // substitute. Nothing is withheld from `params` — there is simply nothing
    // left to bind. An implementation that instead left the node in place and
    // filtered `params` would pass every other test in this file.
    //
    // The discriminating vector is a null-VALUED argument. An absent one does
    // not expose it, which is why the control below sits next to it.
    it('does not erase a recovered plain argument whose value is null', () => {
        expect(interpolate('{name} has {count, plural, one {# item} other {# items}}', { name: null, count: 2 }, 'en')).toBe(
            '{name} has 2 items'
        );
    });

    it('does not erase a recovered plural count whose value is null', () => {
        expect(interpolate('{count, plural, one {# item} other {# items}}', { count: null }, 'en')).toBe('{count} items');
    });

    it('reaches a null argument nested inside a SUPPLIED select branch', () => {
        expect(interpolate('{g, select, female {Ella {n}} other {Elle {n}}}', { g: 'female', n: null }, 'en')).toBe(
            'Ella {n}'
        );
    });

    it('covers number and date arguments, not only plain ones', () => {
        expect(interpolate('{amt, number} due', { amt: null }, 'en')).toBe('{amt} due');
        expect(interpolate('{when, date} due', { when: null }, 'en')).toBe('{when} due');
    });

    it('control: an ABSENT argument behaves identically', () => {
        // If this and the null cases ever diverge, ICU-2's "null is missing"
        // has stopped holding somewhere in the path.
        expect(interpolate('{name} has {count, plural, one {# item} other {# items}}', { count: 2 }, 'en')).toBe(
            '{name} has 2 items'
        );
    });
});

describe('interpolate — debug notice for defaulted arguments', () => {
    // The fallback above is silent by design in production, which is also what
    // makes the argument undiscoverable: it never appears in the source phrase,
    // so nothing tells a developer that `{name}` became `{name_gender, select,
    // …}` in Spanish and that their app could be supplying it.
    //
    // Each test uses its own template because the notice is deduped per
    // template+locale for the process lifetime.
    const template = (branch: string) =>
        `{u_gender, select, male {Invitado ${branch}} female {Invitada ${branch}} other {Invitado/a ${branch}}}`;

    function captureWarnings(run: () => void): string[] {
        const seen: string[] = [];
        const spy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
            seen.push(args.map(String).join(' '));
        });
        try {
            run();
        } finally {
            spy.mockRestore();
        }
        return seen;
    }

    afterEach(() => {
        logger.debugEnabled = false;
    });

    it('names the missing argument when debug is on', () => {
        logger.debugEnabled = true;
        const warnings = captureWarnings(() => interpolate(template('a'), {}, 'es'));

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('u_gender');
        expect(warnings[0]).toContain('es');
    });

    it('says nothing in production', () => {
        expect(captureWarnings(() => interpolate(template('b'), {}, 'es'))).toHaveLength(0);
    });

    it('says nothing when the argument was supplied', () => {
        logger.debugEnabled = true;
        expect(captureWarnings(() => interpolate(template('c'), { u_gender: 'female' }, 'es'))).toHaveLength(0);
    });

    it('warns once per template, not once per render', () => {
        logger.debugEnabled = true;
        const tpl = template('d');

        const warnings = captureWarnings(() => {
            for (let i = 0; i < 5; i++) interpolate(tpl, {}, 'es');
        });

        expect(warnings).toHaveLength(1);
    });

    it('warns separately for each locale', () => {
        logger.debugEnabled = true;
        const tpl = template('e');

        const warnings = captureWarnings(() => {
            interpolate(tpl, {}, 'es');
            interpolate(tpl, {}, 'fr');
        });

        expect(warnings).toHaveLength(2);
    });

    it('also names a defaulted plural argument, not only selects', () => {
        logger.debugEnabled = true;
        const tpl = '{msg_count, plural, one {# mensaje nuevo} other {# mensajes nuevos}}';

        const warnings = captureWarnings(() => interpolate(tpl, {}, 'es'));

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('msg_count');
    });
});

describe('findUnusedParamKeys agrees with what interpolate actually resolves', () => {
    /**
     * The predicate and `adoptPercentPlaceholders` are two halves of one rule:
     * "is this key a placeholder in this text". They disagreed. The predicate
     * accepted the brace spellings only, on the documented assumption that texts
     * arrive canonical (post-`normalizeMarkupPlaceholders`) — which is still true
     * of both internal callers, `<Translate>` normalizing its tokens at capture
     * and `<Phrase>`'s string coming out of `encodeRichText` already rewritten.
     *
     * It stopped being true of the exported function once `interpolate` began
     * adopting `%name%` at RENDER time. Then a caller holding a raw stored
     * translation got the key reported unused for a param that renders
     * perfectly, and `warnUnmatchedParams` advised them to "write %name%
     * instead" — the spelling they had used. Reported by the JS Server lane,
     * which consumes the predicate from `/pure` over server-rendered text.
     */
    it('reports nothing for a param spelled %name% in the text', () => {
        expect(findUnusedParamKeys(['Hi %name%'], { name: 'Ada' })).toEqual([]);
    });

    it('and interpolate does resolve that text, which is why', () => {
        // The pairing is the point: a key the renderer substitutes must never be
        // reported unused. One assertion per half, same input.
        expect(interpolate('Hi %name%', { name: 'Ada' }, 'en')).toBe('Hi Ada');
        expect(findUnusedParamKeys(['Hi %name%'], { name: 'Ada' })).toEqual([]);
    });

    it('still reports a key that appears in neither spelling', () => {
        // The warning has to keep working — this is the case it exists for.
        expect(findUnusedParamKeys(['Hi {name}'], { name: 'Ada', count: 2 })).toEqual(['count']);
        expect(findUnusedParamKeys(['Hi there'], { name: 'Ada' })).toEqual(['name']);
    });

    it('accepts the brace spellings exactly as before', () => {
        expect(findUnusedParamKeys(['Hi {name}'], { name: 'Ada' })).toEqual([]);
        expect(findUnusedParamKeys(['{n, plural, one {#} other {#}}'], { n: 1 })).toEqual([]);
        expect(findUnusedParamKeys(['Hi { name }'], { name: 'Ada' })).toEqual([]);
    });

    it('does NOT accept %key% for a key that could never resolve that way', () => {
        // `adoptPercentPlaceholders` only rewrites identifiers, so `%a.b%` never
        // becomes a placeholder. Accepting it here would suppress a warning that
        // is correct — a false negative is worse than the false positive fixed
        // above, because it hides a real mistake instead of misdirecting it.
        expect(interpolate('Hi %a.b%', { 'a.b': 'x' }, 'en')).toBe('Hi %a.b%');
        expect(findUnusedParamKeys(['Hi %a.b%'], { 'a.b': 'x' })).toEqual(['a.b']);
    });

    it('but a dotted key in BRACE form is still accepted', () => {
        // The control on the other side of the gate, from the JS Server lane.
        // Restricting the PERCENT spelling to identifiers must not turn into
        // "reject every dotted key" — that is the same error pointing the other
        // way, and it would report a key that resolves perfectly as unused.
        expect(interpolate('Hi {a.b}', { 'a.b': 'X' }, 'en')).toBe('Hi X');
        expect(findUnusedParamKeys(['Hi {a.b}'], { 'a.b': 'X' })).toEqual([]);
    });

    it('does not treat a percent run in prose as a placeholder', () => {
        expect(findUnusedParamKeys(['Save 20% to 30%'], { off: 1 })).toEqual(['off']);
    });

    it('matches a key across the multi-text join without bleeding over it', () => {
        // Texts are joined on NUL; a key must match within one text, not across
        // two. `%` + NUL + `name%` must not count as `%name%`.
        expect(findUnusedParamKeys(['ends with %', 'name% starts'], { name: 'Ada' })).toEqual(['name']);
    });
});

describe('interpolate — notices routed to the caller (ICU-4 and ICU-6 for a host with its own logger)', () => {
    // A server with a per-instance debug setting cannot reach this module's
    // process-wide logger. These show the notices reach its handlers instead,
    // on every occurrence, and that the core logger then stays silent.
    afterEach(() => {
        logger.debugEnabled = false;
        vi.restoreAllMocks();
    });

    const SELECT = (tag: string) => `{g, select, male {He ${tag}} other {They ${tag}}} left {count, plural, one {# day} other {# days}} ago`;

    it('onDefaulted receives every defaulted name once, the template and the locale, on every call', () => {
        const calls: unknown[][] = [];
        const template = SELECT('a');
        for (let i = 0; i < 2; i++) interpolate(template, {}, 'es', { onDefaulted: (...args) => calls.push(args) });
        expect(calls).toEqual([
            [['g', 'count'], template, 'es'],
            [['g', 'count'], template, 'es'],
        ]);
    });

    it('with a handler, the core logger stays silent even with debug on', () => {
        logger.debugEnabled = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        interpolate(SELECT('b'), {}, 'es', { onDefaulted: () => {} });
        expect(warn).not.toHaveBeenCalled();
    });

    it('control: without a handler the core notice still fires under debug', () => {
        logger.debugEnabled = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        interpolate(SELECT('c'), {}, 'es');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('nothing is reported when every argument is supplied', () => {
        const onDefaulted = vi.fn();
        interpolate(SELECT('d'), { g: 'male', count: 2 }, 'es', { onDefaulted });
        expect(onDefaulted).not.toHaveBeenCalled();
    });

    it('defaultedArguments names exactly what the render defaulted, null counting as missing', () => {
        const cases: Array<[string, Record<string, unknown>]> = [
            [SELECT('e'), {}],
            [SELECT('e'), { g: 'male' }],
            [SELECT('e'), { g: null, count: 3 }],
            [SELECT('e'), { g: 'x', count: 1 }],
            ['{name} has {n, plural, one {# car} other {# cars}}', { name: 'Ada' }],
            ['Plain {name} text', {}],
            ['{broken, select, ', {}],
        ];
        for (const [template, params] of cases) {
            let reported: string[] = [];
            interpolate(template, params, 'en', { onDefaulted: (names) => (reported = names) });
            expect(defaultedArguments(template, params, 'en'), template).toEqual(reported);
        }
        expect(defaultedArguments(SELECT('e'), {})).toEqual(['g', 'count']);
        expect(defaultedArguments(SELECT('e'), { g: null, count: 3 })).toEqual(['g']);
        expect(defaultedArguments('Plain {name} text', {})).toEqual([]);
    });
});

describe('a <name>_gender companion counts as used wherever name is a placeholder', () => {
    /**
     * Langsys promotes `{username}` to `{username_gender, select, …}` in gendered target
     * locales, so an app passes `username_gender` beside `username` (issue #5). The source
     * text never names it, and a debug session at the base locale was told to write
     * `%username_gender%`, a placeholder that does not exist.
     */
    const SOURCE = '{username} has been invited';
    const GENDERED = '{username_gender, select, female {{username} ha sido invitada} other {{username} ha sido invitado}}';

    it('is not reported beside its placeholder, in either spelling', () => {
        expect(findUnusedParamKeys([SOURCE], { username: 'Ada', username_gender: 'female' })).toEqual([]);
        expect(findUnusedParamKeys(['%username% has been invited'], { username: 'Ada', username_gender: 'female' })).toEqual([]);
    });

    it('and the gendered translation does select on it, which is why', () => {
        expect(interpolate(GENDERED, { username: 'Ada', username_gender: 'female' }, 'es')).toBe('Ada ha sido invitada');
        expect(findUnusedParamKeys([GENDERED], { username: 'Ada', username_gender: 'female' })).toEqual([]);
    });

    it('is still reported when the text has no such placeholder', () => {
        expect(findUnusedParamKeys([SOURCE], { username: 'Ada', team_gender: 'female' })).toEqual(['team_gender']);
        expect(findUnusedParamKeys(['Welcome back'], { username_gender: 'female' })).toEqual(['username_gender']);
    });

    it('warnUnmatchedParams stays quiet for it under debug, and still names a real stray', () => {
        logger.debugEnabled = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            warnUnmatchedParams('<Translate>', [SOURCE], { username: 'Ada', username_gender: 'female' });
            expect(warn).not.toHaveBeenCalled();
            warnUnmatchedParams('<Translate>', [SOURCE], { username: 'Ada', team_gender: 'female' });
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0]!.join(' '))).toContain('%team_gender%');
        } finally {
            warn.mockRestore();
            logger.debugEnabled = false;
        }
    });
});

describe('interpolate — plainNumbers prints a number as the legacy framework did (MIG-4)', () => {
    const plain = { plainNumbers: true };
    const grouped = (n: number, locale: string) => new Intl.NumberFormat(locale).format(n);

    it.each(['en', 'fr', 'es', 'de-de'])('a plain argument is plain digits in %s; control: without it, grouped for the locale', (locale) => {
        expect(interpolate('© {year} Northwind', { year: 2026 }, locale, plain)).toBe('© 2026 Northwind');
        expect(interpolate('Total {n}', { n: 1234.5 }, locale, plain)).toBe('Total 1234.5');
        expect(interpolate('© {year} Northwind', { year: 2026 }, locale)).toBe(`© ${grouped(2026, locale)} Northwind`);
        expect(interpolate('Total {n}', { n: 1234.5 }, locale)).toBe(`Total ${grouped(1234.5, locale)}`);
    });

    it('a plural selects by the number and prints # as plain digits, an offset subtracted', () => {
        const items = '{count, plural, one {# item} other {# items}}';
        expect(interpolate(items, { count: 1 }, 'en', plain)).toBe('1 item');
        expect(interpolate(items, { count: 1234 }, 'en', plain)).toBe('1234 items');
        expect(interpolate(items, { count: 1234 }, 'en')).toBe('1,234 items');
        expect(interpolate('{count, plural, one {# item} other {{count} items}} in {year}', { count: 1234, year: 2026 }, 'fr', plain)).toBe('1234 items in 2026');
        expect(interpolate('{n, plural, offset:1 =1 {just you} other {# others}}', { n: 1234 }, 'en', plain)).toBe('1233 others');
        expect(interpolate('{n, plural, offset:1 =1 {just you} other {# others}}', { n: 1234 }, 'en')).toBe('1,233 others');
    });

    it('an unstyled number argument is plain; a styled one and a date format as without it', () => {
        expect(interpolate('{n, number} pts', { n: 12345 }, 'en', plain)).toBe('12345 pts');
        expect(interpolate('{n, number} pts', { n: 12345 }, 'en')).toBe('12,345 pts');
        for (const styled of ['{n, number, percent}', '{n, number, integer}', '{n, number, ::currency/EUR}']) {
            expect(interpolate(styled, { n: 12345.5 }, 'en', plain), styled).toBe(interpolate(styled, { n: 12345.5 }, 'en'));
        }
        const when = new Date(Date.UTC(2026, 0, 2, 12));
        expect(interpolate('On {d, date, medium}, {n} left', { d: when, n: 1500 }, 'en', plain)).toBe(
            `On ${new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(when)}, 1500 left`
        );
    });

    it('a bigint and a name a select selects on are written as given', () => {
        expect(interpolate('{n} bytes', { n: 12345678901234567890n }, 'en', plain)).toBe('12345678901234567890 bytes');
        expect(interpolate('{g, select, male {He} other {They}} paid {n}', { g: 'x', n: 12345 }, 'en', plain)).toBe('They paid 12345');
    });

    it('a sentence recovered from a missing argument keeps its numbers plain; control: grouped without it', () => {
        const sentence = '{g, select, male {He} other {They}} bought {count, plural, one {# item} other {# items}}';
        expect(interpolate(sentence, { count: 1234 }, 'en', { ...plain, onDefaulted: () => {} })).toBe('They bought 1234 items');
        expect(interpolate(sentence, { count: 1234 }, 'en', { onDefaulted: () => {} })).toBe('They bought 1,234 items');
    });

    it('the simple path writes a number as plain digits too', () => {
        expect(isICU('{n} of {total} done')).toBe(false);
        expect(interpolate('{n} of {total} done', { n: 1500, total: 20000 }, 'en', plain)).toBe('1500 of 20000 done');
        expect(interpolate('{n} of {total} done', { n: 1500, total: 20000 }, 'en')).toBe('1,500 of 20,000 done');
    });
});
