import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMPORT_USAGE } from '../src/import-cli.js';

/**
 * MIG-9's import as the package ships it: the `./import` entry and the `langsys-import` command
 * are built for Node, and the main entry and the browser build carry neither. It reads `dist/`,
 * so the build precedes it, as for `pure-subpath`.
 */
describe('MIG-9: the build ships the import for Node, and only there', () => {
    const dist = (file: string) => join(__dirname, '..', 'dist', file);

    it('dist/langsys-import.js is the bin package.json names, a Node script that prints the usage', () => {
        const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { bin: Record<string, string> };
        expect(pkg.bin).toEqual({ 'langsys-import': 'dist/langsys-import.js' });
        expect(readFileSync(dist('langsys-import.js'), 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
        const run = spawnSync(process.execPath, [dist('langsys-import.js'), '--help'], { encoding: 'utf8' });
        expect([run.status, run.stdout, run.stderr]).toEqual([0, IMPORT_USAGE, '']);
    });

    it('./import resolves to a build that exports the import, in ESM and CommonJS', async () => {
        const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { exports: Record<string, Record<string, string>> };
        expect(pkg.exports['./import']).toEqual({ types: './dist/import.d.ts', import: './dist/import.mjs', require: './dist/import.js' });
        const names = ['LegacyFormatError', 'LegacyImportError', 'importLegacyTranslations', 'planLegacyImport'];
        expect(Object.keys(await import(dist('import.mjs'))).sort()).toEqual(names);
        expect(Object.keys(createRequire(import.meta.url)(dist('import.js'))).sort()).toEqual(names);
        expect(existsSync(dist('import.d.ts'))).toBe(true);
    });

    it('neither the main entry nor the browser build carries it', () => {
        for (const file of ['index.mjs', 'index.js', 'pure.mjs', 'pure.js', 'langsys.browser.mjs', 'langsys.browser.global.js']) {
            expect(readFileSync(dist(file), 'utf8'), file).not.toContain('importLegacyTranslations');
        }
    });
});
