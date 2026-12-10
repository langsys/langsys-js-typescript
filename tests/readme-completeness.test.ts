import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NON_TRANSLATABLE_ELEMENTS } from '../src/identity.js';
import * as pure from '../src/pure.js';

/**
 * The README must at least NAME every element the tokenizer excludes, and every symbol `/pure`
 * exports. Excluding an element moves custom_id for every block containing one, and the README is
 * where a consumer reads what the tokenizer skips; its "The `/pure` subpath" section is where
 * other SDKs look up what the subpath holds instead of reimplementing it. A name added to the code
 * and never to the README is the failure this catches: the README is written for people outside
 * this repository, who will not re-derive it, so it is the document that goes stale first.
 *
 * This is a COMPLETENESS check, not a correctness one. It proves a name is mentioned; it cannot
 * prove the sentence around it is true. The whole file is read, so a section moving never fails
 * it.
 */

const README = readFileSync(join(process.cwd(), 'README.md'), 'utf8');

/** Names are required in backticks, which is how the README refers to code. */
function mentions(token: string): boolean {
    return README.includes('`' + token + '`');
}

describe('the README names every excluded element', () => {
    it('has something to check', () => {
        // Guard against the vacuous pass: an empty list would satisfy every assertion below.
        expect(NON_TRANSLATABLE_ELEMENTS.length).toBeGreaterThanOrEqual(5);
        expect(README.length).toBeGreaterThan(5000);
    });

    it.each(NON_TRANSLATABLE_ELEMENTS)('`<%s>` is documented', (element) => {
        // The angle-bracket form specifically. Bare `template` and `math` would collide with
        // ordinary prose; `<template>` does not.
        expect(
            mentions(`<${element}>`),
            `The README never mentions \`<${element}>\`. It is in NON_TRANSLATABLE_ELEMENTS, so excluding it ` +
                'moves custom_id for every block containing one, which a consumer learns from the README.'
        ).toBe(true);
    });

    it('and names <svg> as the deliberate non-exclusion', () => {
        // The absence is part of the contract: a reader who sees code-bearing elements excluded
        // will reasonably assume svg is among them.
        expect(mentions('<svg>')).toBe(true);
        expect(NON_TRANSLATABLE_ELEMENTS).not.toContain('svg');
    });
});

describe('the README names every /pure export', () => {
    const exported = Object.keys(pure).sort();

    it('has something to check', () => {
        expect(exported.length).toBeGreaterThanOrEqual(22);
    });

    it.each(exported)('`%s` is documented', (name) => {
        expect(
            mentions(name),
            `The README never mentions \`${name}\`, which /pure exports. The subpath exists so other SDKs can ` +
                'import these instead of reimplementing them, and they find out what is available from its ' +
                '"The `/pure` subpath" section.'
        ).toBe(true);
    });
});

describe('the check can actually fail', () => {
    // Without this, every assertion above could be a `mentions()` that always returns true.
    it('finds a name that is there and not one that is not', () => {
        expect(mentions('generateCustomId')).toBe(true);
        expect(mentions('definitelyNotASymbolInThisProject')).toBe(false);
    });

    it('requires the backticks, so prose coincidence is not a pass', () => {
        // "math" appears in ordinary English; `<math>` does not.
        expect(README.includes('math')).toBe(true);
        expect(mentions('notAFencedName')).toBe(false);
    });
});
