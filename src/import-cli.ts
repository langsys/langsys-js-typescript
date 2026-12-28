/**
 * `langsys-import`: the one-time import (MIG-9) as a command, over `importLegacyTranslations()`.
 * It reads JSON language files from disk, so a browser app's build or a developer's shell runs
 * it in Node, where the key that can write stays.
 */
import { basename, extname } from 'node:path';
import { importLegacyTranslations, LegacyImportError, planLegacyImport, type LegacyImportPlan, type LegacyImportResult } from './import.js';
import { LegacyFormatError, type LegacyKeyFile } from './legacy-keys.js';

export const IMPORT_USAGE = `langsys-import: register an app's existing translations in Langsys, once, before its other languages' files are deleted.

Usage:
  langsys-import --source <file> --target <locale>=<file> [options]

  --source <file>            A source-language JSON file. Its keys are what is imported. Repeatable.
  --target <locale>=<file>   A target locale's JSON file, holding the same keys. Repeatable.
  --format <format>          i18next, vue-i18n or plain (the default), for every file.
  --namespaces               Each file is an i18next namespace named after the file: common.json answers common.* keys.
  --project <id>             The project id. Default: LANGSYS_PROJECT_ID.
  --key <key>                An API key that can write. Default: LANGSYS_API_KEY, so the key can come from a CI secret or an env file rather than the command line.
  --api-url <url>            The API's address. Default: LANGSYS_API_URL, else the production API.
  --dry-run                  List what would be sent, with no key and no request.
  --json                     Print the plan or the result as JSON.
  -h, --help                 Show this.

Exit status: 0 when everything was imported (or planned); 1 when nothing or not everything was, translations left past the human-translation word limit included; 2 for a usage or configuration error.
`;

export interface ImportCliIo {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
    readFile: (path: string) => string;
}

interface Parsed {
    source: string[];
    targets: Array<[string, string]>;
    format?: string;
    namespaces: boolean;
    project?: string;
    key?: string;
    apiUrl?: string;
    dryRun: boolean;
    json: boolean;
    help: boolean;
}

class UsageError extends Error {}

/** Run the command: the exit status, with its output written through `io`. */
export async function runImportCli(argv: string[], env: Record<string, string | undefined>, io: ImportCliIo): Promise<number> {
    let parsed: Parsed;
    try {
        parsed = parse(argv);
    } catch (error) {
        io.stderr(`${(error as Error).message}\n\n${IMPORT_USAGE}`);
        return 2;
    }
    if (parsed.help) {
        io.stdout(IMPORT_USAGE);
        return 0;
    }

    try {
        if (parsed.source.length === 0) throw new UsageError('Name at least one source-language file with --source.');
        if (parsed.targets.length === 0) throw new UsageError('Name at least one target locale\'s file with --target <locale>=<file>.');
        const source = parsed.source.map((path) => readFile(path, parsed, io));
        const targets: Record<string, LegacyKeyFile[]> = {};
        for (const [locale, path] of parsed.targets) (targets[locale] ??= []).push(readFile(path, parsed, io));

        if (parsed.dryRun) {
            const plan = planLegacyImport(source, targets);
            io.stdout(parsed.json ? `${JSON.stringify(plan, null, 2)}\n` : describePlan(plan));
            return 0;
        }

        const projectid = parsed.project ?? env.LANGSYS_PROJECT_ID;
        const key = parsed.key ?? env.LANGSYS_API_KEY;
        if (!projectid) throw new UsageError('Name the project with --project or LANGSYS_PROJECT_ID.');
        if (!key) throw new UsageError('Give an API key that can write in LANGSYS_API_KEY, or with --key.');

        const result = await importLegacyTranslations({ projectid, key, source, targets, apiUrl: parsed.apiUrl ?? env.LANGSYS_API_URL });
        io.stdout(parsed.json ? `${JSON.stringify(result, null, 2)}\n` : describeResult(result));
        return result.success && result.humanTranslationsSkipped === 0 ? 0 : 1;
    } catch (error) {
        if (error instanceof UsageError) {
            io.stderr(`${error.message}\n\n${IMPORT_USAGE}`);
            return 2;
        }
        if (error instanceof LegacyImportError || error instanceof LegacyFormatError) {
            io.stderr(`${error.message}\n`);
            return 2;
        }
        throw error;
    }
}

function parse(argv: string[]): Parsed {
    const parsed: Parsed = { source: [], targets: [], namespaces: false, dryRun: false, json: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        // `--flag=value` splits at the first `=`, so `--target=es-es=es.json` is the target `es-es=es.json`.
        const split = arg.startsWith('--') ? arg.indexOf('=') : -1;
        const [flag, inline] = split > 0 ? [arg.slice(0, split), arg.slice(split + 1)] : [arg, undefined];
        const value = () => {
            if (inline !== undefined) return inline;
            const next = argv[++i];
            if (next === undefined || next.startsWith('--')) throw new UsageError(`${flag} needs a value.`);
            return next;
        };
        // A switch takes no value: `--namespaces=false` would otherwise turn namespaces on.
        const on = () => {
            if (inline !== undefined) throw new UsageError(`${flag} takes no value.`);
            return true;
        };
        switch (flag) {
            case '--source':
                parsed.source.push(value());
                break;
            case '--target': {
                const given = value();
                const at = given.indexOf('=');
                if (at <= 0 || at === given.length - 1) throw new UsageError(`--target takes <locale>=<file>, not "${given}".`);
                parsed.targets.push([given.slice(0, at), given.slice(at + 1)]);
                break;
            }
            case '--format':
                parsed.format = value();
                break;
            case '--project':
                parsed.project = value();
                break;
            case '--key':
                parsed.key = value();
                break;
            case '--api-url':
                parsed.apiUrl = value();
                break;
            case '--namespaces':
                parsed.namespaces = on();
                break;
            case '--dry-run':
                parsed.dryRun = on();
                break;
            case '--json':
                parsed.json = on();
                break;
            case '-h':
            case '--help':
                parsed.help = on();
                break;
            default:
                throw new UsageError(`Unknown argument: ${arg}`);
        }
    }
    return parsed;
}

function readFile(path: string, parsed: Parsed, io: ImportCliIo): LegacyKeyFile {
    let text: string;
    try {
        text = io.readFile(path);
    } catch (error) {
        throw new LegacyImportError(`Cannot read ${path}: ${(error as Error).message}`);
    }
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (error) {
        throw new LegacyImportError(`${path} is not JSON: ${(error as Error).message}`);
    }
    return {
        name: path,
        ...(parsed.format ? { format: parsed.format } : {}),
        ...(parsed.namespaces ? { namespace: basename(path, extname(path)) } : {}),
        data,
    };
}

function describeSkips(skipped: LegacyImportPlan['skipped']): string {
    if (!skipped.length) return '';
    const lines = skipped.map((s) => `  ${s.locale}  ${s.key}: ${s.reason.replace('_', ' ')}`);
    return `Not translations, left for machine translation:\n${lines.join('\n')}\n`;
}

function describeWordLimitSkips(skipped: LegacyImportResult['wordLimitSkipped']): string {
    if (!skipped.length) return '';
    const lines = skipped.map((s) => `  ${s.locale}  ${s.key}`);
    return `Past the human-translation word limit, not stored (keep these in your files):\n${lines.join('\n')}\n`;
}

function describeConflicts(conflicts: LegacyImportPlan['conflicts']): string {
    if (!conflicts.length) return '';
    const lines = conflicts.map((c) => `  ${c.locale}  ${c.key}: ${JSON.stringify(c.translation)}, set aside for ${c.keptKey}: ${JSON.stringify(c.keptTranslation)}`);
    return `Same text as another key, with a different translation; the other key's is kept (word one differently, or put it in a content block, to keep both):\n${lines.join('\n')}\n`;
}

function describeUnconverted(unconverted: LegacyImportPlan['unconverted']): string {
    if (!unconverted.length) return '';
    const lines = unconverted.map((u) => `  ${u.file}  ${u.key}: ${u.issue}`);
    return `Registered as written, not converted (rewrite these as Langsys source text):\n${lines.join('\n')}\n`;
}

function describePlan(plan: LegacyImportPlan): string {
    const translations = plan.phrases.reduce((sum, p) => sum + Object.keys(p.translations).length, 0);
    return `Would register ${plan.phrases.length} phrase(s) with ${translations} translation(s).\n` + describeUnconverted(plan.unconverted) + describeConflicts(plan.conflicts) + describeSkips(plan.skipped);
}

function describeResult(result: LegacyImportResult): string {
    if (result.reason === 'not_write_enabled') {
        return 'Nothing was imported: this key may not write from here. Use a write key, or an ip_write key from an address its allow-list holds.\n';
    }
    const stored =
        `Registered ${result.phrases} phrase(s) with ${result.translations} translation(s): ` +
        `${result.humanTranslationsSaved} stored as human translations, ${result.humanTranslationsSkipped} past the human-translation word limit and left for machine translation.\n`;
    if (result.reason === 'send_failed') {
        return `The import stopped: the API refused a batch (${result.errors.join('; ') || 'no reason given'}). Before it: ${stored}` + describeWordLimitSkips(result.wordLimitSkipped) + describeUnconverted(result.unconverted) + describeConflicts(result.conflicts) + describeSkips(result.skipped);
    }
    return stored + describeWordLimitSkips(result.wordLimitSkipped) + describeUnconverted(result.unconverted) + describeConflicts(result.conflicts) + describeSkips(result.skipped);
}
