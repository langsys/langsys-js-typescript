/**
 * The Langsys Logs posts (SDK spec REL-1): `_dev_/announce-release.sh`, which announces each
 * release and posts each release run that fails, and the steps of `.github/workflows/publish.yml`
 * and `announce-release-dry-run.yml` that run it.
 *
 * The script runs for real, with bash, jq and curl, against stand-ins for what it talks to: a
 * stand-in Mattermost, an HTTP server here that answers 201 only to the post REL-1 describes and
 * refuses anything else; an `npm` on PATH that answers `npm view` from a list, late or never;
 * and a `gh` that answers a release and a run as GitHub's API does. Recorders in front of curl and jq keep
 * every argument either was given. The workflow steps run as a runner runs them: their own `run` text under
 * `bash -e`, the shell a runner gives a step that names none, with the env their workflow gives them.
 *
 * CI runs this file on Linux, where one environment variable or argument over 128 KiB is
 * refused; macOS has no such limit, so there the large-notes case passes either way.
 */
import { HtmlRenderer, Parser } from 'commonmark';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

vi.setConfig({ testTimeout: 30_000 });

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = '_dev_/announce-release.sh';
const PACKAGE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).name as string;
const REPO = 'langsys/langsys-js-typescript';
const ZWSP = '\u200b';
const ELLIPSIS = '…';

// The three repository secrets as a release run gets them. None may ever be printed or passed
// as an argument; the base URL's path and the stand-in's address count as the host.
const TOKEN = 'bot-token-never-printed';
const CHANNEL = 'channel-id-never-printed';
const BASE_PATH = '/base-path-never-printed/api/v4';
const SECRET_NAMES = ['MATTERMOST_BASE_URL', 'MATTERMOST_BOT_TOKEN', 'MATTERMOST_BOT_CHANNEL_ID'] as const;
type SecretName = (typeof SECRET_NAMES)[number];

// ---------------------------------------------------------------------------------------------
// The stand-in Mattermost: 201 only to POST <base>/posts with the bot's bearer token,
// Content-Type: application/json and a body of exactly channel_id (the channel) and message.

interface Post {
    channel_id: string;
    message: string;
}

let server: Server;
let port: number;
let posts: Post[] = [];
let requests = 0;
let forcedStatus: number | undefined;

function baseUrl(): string {
    return `http://127.0.0.1:${port}${BASE_PATH}`;
}

beforeAll(async () => {
    server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            requests++;
            const answer = (status: number) => res.writeHead(status, { 'Content-Type': 'application/json' }).end('{}');
            if (forcedStatus !== undefined) return answer(forcedStatus);
            if (req.method !== 'POST' || req.url !== `${BASE_PATH}/posts`) return answer(404);
            if (req.headers.authorization !== `Bearer ${TOKEN}`) return answer(401);
            if (req.headers['content-type'] !== 'application/json') return answer(415);
            let post: unknown;
            try {
                post = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
                return answer(400);
            }
            const p = post as Record<string, unknown>;
            if (
                typeof p !== 'object' ||
                p === null ||
                Object.keys(p).sort().join() !== 'channel_id,message' ||
                p.channel_id !== CHANNEL ||
                typeof p.message !== 'string'
            ) {
                return answer(400);
            }
            posts.push(p as unknown as Post);
            answer(201);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

// ---------------------------------------------------------------------------------------------
// Stand-ins on PATH, in a fresh directory per case.

function realPath(command: string): string {
    return execFileSync('/bin/sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).trim();
}
const REAL_CURL = realPath('curl');
const REAL_JQ = realPath('jq');

const STANDINS: Record<string, string> = {
    // `npm view <package>@<version> version …`: prints the version when NPM_LISTS names it and
    // more than NPM_LISTS_AFTER reads came before, answers E404 otherwise, never with NPM_HANGS,
    // and not on its first NPM_HANGS_FIRST reads.
    npm: `#!/bin/sh
printf '%s\\n' "$*" >> "$STANDIN_DIR/npm.log"
printf 'npm %s\\n' "$1" >> "$STANDIN_DIR/calls.log"
[ "$1" = view ] || exit 2
reads=$(wc -l < "$STANDIN_DIR/npm.log")
[ -n "\${NPM_HANGS:-}" ] && exec sleep 6061
[ "$reads" -le "\${NPM_HANGS_FIRST:-0}" ] && exec sleep 6061
version="\${2##*@}"
case " \${NPM_LISTS:-} " in
    *" $version "*) [ "$reads" -gt "\${NPM_LISTS_AFTER:-0}" ] && { echo "$version"; exit 0; } ;;
esac
echo "npm error 404 No match found for version $version" >&2
exit 1
`,
    // Recorders: every argument, one per line, then the real command.
    curl: `#!/bin/sh
printf '%s\\n' "$@" >> "$STANDIN_DIR/curl.args"
exec ${REAL_CURL} "$@"
`,
    jq: `#!/bin/sh
printf '%s\\n' "$@" >> "$STANDIN_DIR/jq.args"
exec ${REAL_JQ} "$@"
`,
    // \`gh api <path>\`: latest.json for the latest release, tag-<tag>.json for a tag, run-<id>.json
    // for a run, never answering a run with GH_RUN_HANGS, an empty list of pull requests for any
    // commit, and GitHub's 404 with a failure for anything else. Each call is also logged in
    // calls.log beside npm's reads, in the order they came.
    gh: `#!/bin/sh
printf '%s\\n' "$*" >> "$STANDIN_DIR/gh.log"
printf 'gh %s\\n' "$2" >> "$STANDIN_DIR/calls.log"
file=
case "$2" in
    */releases/latest) file="$STANDIN_DIR/latest.json" ;;
    */releases/tags/*) file="$STANDIN_DIR/tag-\${2##*/}.json" ;;
    */actions/runs/*)
        [ -n "\${GH_RUN_HANGS:-}" ] && exec sleep 6062
        file="$STANDIN_DIR/run-\${2##*/}.json" ;;
    */commits/*/pulls*) echo '[]'; exit 0 ;;
esac
if [ -n "$file" ] && [ -f "$file" ]; then cat "$file"; exit 0; fi
echo '{"message":"Not Found","status":"404"}'
exit 1
`,
};

let dir: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'announce-release-'));
    mkdirSync(join(dir, 'bin'));
    for (const [name, text] of Object.entries(STANDINS)) {
        writeFileSync(join(dir, 'bin', name), text, { mode: 0o755 });
    }
    posts = [];
    requests = 0;
    forcedStatus = undefined;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function logLines(name: string): string[] {
    const file = join(dir, name);
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

// ---------------------------------------------------------------------------------------------
// Running the script and the workflow steps.

interface Run {
    code: number | null;
    stdout: string;
    stderr: string;
    ms: number;
}

type Env = Record<string, string | undefined>;

/** Runs `args` in `cwd`, the repository root by default, with only the environment given, the stand-ins first on PATH. */
function run(args: string[], env: Env, cwd = ROOT): Promise<Run> {
    const full: Record<string, string> = {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        HOME: process.env.HOME ?? dir,
        TMPDIR: tmpdir(),
        STANDIN_DIR: dir,
        NPM_LISTS: '0.6.8 0.7.7 0.7.8',
    };
    for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete full[k];
        else full[k] = v;
    }
    const start = Date.now();
    return new Promise((resolve, reject) => {
        const child = spawn(args[0], args.slice(1), { cwd, env: full });
        // Decoded whole at the end: a pipe's chunk can end inside a character.
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => stdout.push(d));
        child.stderr.on('data', (d: Buffer) => stderr.push(d));
        const timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
        child.on('error', reject);
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), ms: Date.now() - start });
        });
    });
}

/** A step's `run` text as a runner on Linux runs a step that names no shell: `bash -e`, no pipefail. */
function runStep(text: string, env: Env, cwd = ROOT): Promise<Run> {
    return run(['bash', '-e', '-c', text], env, cwd);
}

interface Release {
    tag_name?: string;
    body?: string | null;
}

function eventFile(release: Release | string): string {
    const file = join(dir, 'event.json');
    writeFileSync(file, typeof release === 'string' ? release : JSON.stringify({ release }));
    return file;
}

/** A warning as the script writes it: a workflow command on a runner, plain text anywhere else. */
const WARNING = /^(?:::warning::|Warning: )/m;

/**
 * A release run's environment: the secrets as their values, a short wait for npm. A read the
 * stand-in answers ends as soon as it answers, so the read limit only bounds one that hangs; it is
 * long enough that a loaded machine still starts the stand-in before a read is ended.
 */
function releaseEnv(over: Env = {}): Env {
    return {
        GITHUB_REPOSITORY: REPO,
        MATTERMOST_BASE_URL: baseUrl(),
        MATTERMOST_BOT_TOKEN: TOKEN,
        MATTERMOST_BOT_CHANNEL_ID: CHANNEL,
        ANNOUNCE_NPM_WINDOW: '2',
        ANNOUNCE_NPM_READ_LIMIT: '10',
        ANNOUNCE_NPM_INTERVAL: '1',
        ...over,
    };
}

/** A dry run's environment: only whether each secret is set. */
function dryEnv(over: Env = {}): Env {
    return {
        GITHUB_REPOSITORY: REPO,
        DRY_RUN: '1',
        MATTERMOST_BASE_URL: 'true',
        MATTERMOST_BOT_TOKEN: 'true',
        MATTERMOST_BOT_CHANNEL_ID: 'true',
        ...over,
    };
}

function announce(release: Release | string, env: Env = {}): Promise<Run> {
    return run([SCRIPT, eventFile(release)], releaseEnv(env));
}

function dryRun(release: Release | string, env: Env = {}): Promise<Run> {
    return run([SCRIPT, eventFile(release)], dryEnv(env));
}

/** The payload a dry run prints, from the line after "Payload:". */
function printedPayload(r: Run): Post {
    const lines = r.stdout.split('\n');
    const at = lines.indexOf('Payload:');
    expect(at, r.stdout + r.stderr).toBeGreaterThan(-1);
    return JSON.parse(lines[at + 1]);
}

async function messageOf(release: Release): Promise<string> {
    const r = await dryRun(release);
    expect(r.code, r.stderr).toBe(0);
    return printedPayload(r).message;
}

const release = (body: string | null | undefined, tag = 'v0.7.8'): Release => ({ tag_name: tag, body });

/** A release's post up to its last fact, with no Duration: the heading, then the version, npm and the release. */
function header(version: string, tag = `v${version}`): string {
    return [
        `##### ${PACKAGE} - :rocket: Release v${version} successful`,
        `\`Version\` ${version}`,
        `\`Registry\` [npm](https://www.npmjs.com/package/${PACKAGE}/v/${version})`,
        `\`Release notes\` [GitHub](https://github.com/${REPO}/releases/tag/${tag})`,
    ].join('\n');
}

/** What comes between a post's facts and its notes. */
const CHANGES = '\n\n**Changes:**\n';

/** The notes a post gives, after its Changes line; none without one. */
function notesOf(message: string): string {
    const at = message.indexOf(CHANGES);
    return at === -1 ? '' : message.slice(at + CHANGES.length);
}

/** The Duration a post gives, in seconds, or undefined without the line. */
function durationOf(message: string): number | undefined {
    const line = message.split(CHANGES)[0].split('\n').find((l) => l.startsWith('`Duration` '));
    if (line === undefined) return undefined;
    expect(line).toMatch(/^`Duration` [0-9]+s$/);
    return Number(line.slice('`Duration` '.length, -1));
}

/** A run's start as GitHub's API gives run_started_at: whole seconds, in UTC. */
function startedSecondsAgo(seconds: number): string {
    return new Date(Date.now() - seconds * 1000).toISOString().replace(/\.[0-9]{3}Z$/, 'Z');
}

/** The run GitHub's API answers for run `id`, started that many seconds ago. */
function writeRun(id: string, started: string): void {
    writeFileSync(join(dir, `run-${id}.json`), JSON.stringify({ id: Number(id), run_attempt: 1, run_started_at: started, status: 'in_progress' }));
}

/**
 * A checkout whose HEAD carries `message`, one commit after v0.7.7, for the failure notice,
 * which reads HEAD's markers. It holds package.json and the two scripts, as the failure-notice
 * job's checkout does. With `tag`, HEAD carries that tag too.
 */
function repoWithHead(message: string, tag?: string): string {
    const repo = mkdtempSync(join(dir, 'repo-'));
    mkdirSync(join(repo, '_dev_'));
    for (const file of ['package.json', SCRIPT, '_dev_/release-plan.mjs']) copyFileSync(join(ROOT, file), join(repo, file));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Release Test');
    git('config', 'user.email', 'release-test@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    git('add', '.');
    git('commit', '-q', '-m', 'Released');
    git('tag', 'v0.7.7');
    writeFileSync(join(repo, '.git', 'TEST_MESSAGE'), message);
    git('commit', '-q', '--allow-empty', '--cleanup=verbatim', '-F', join(repo, '.git', 'TEST_MESSAGE'));
    if (tag) git('tag', tag);
    return repo;
}

const RUN_PAGE = `https://github.com/${REPO}/actions/runs/4242`;

/** A channel-wide mention, as Mattermost finds one: @ then all, channel or here, in any letter case. */
const MENTION = /@(?:all|channel|here)/i;

/**
 * Character references decoded as Mattermost's server decodes them before it looks for mentions:
 * `&#…;` and `&#x…;` of up to eight digits, and the named `&commat;`. A reference without its `;`
 * is plain text.
 */
function decodeReferences(text: string): string {
    return text
        .replace(/&#[xX]([0-9a-fA-F]{1,8});/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#([0-9]{1,8});/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&commat;/g, '@');
}

/** The failure notice's message, for run 4242, with no Duration. */
function failedMessage(job: string, version = ''): string {
    return [
        `##### ${PACKAGE} - :rotating_light: Release${version ? ` v${version}` : ''} failed`,
        ...(version ? [`\`Version\` ${version}`] : []),
        `\`Failed at\` ${job}`,
        `\`Run\` [4242](${RUN_PAGE})`,
    ].join('\n');
}

/** Nothing secret in this text: no token, channel, base URL path or host. */
function expectNoSecret(text: string): void {
    for (const secret of [TOKEN, CHANNEL, BASE_PATH, 'never-printed', '127.0.0.1', `:${port}`]) {
        expect(text).not.toContain(secret);
    }
}

// ---------------------------------------------------------------------------------------------
// Mattermost's two renderers: its fork of marked on the web and desktop apps, vendored byte for
// byte from mattermost/marked lib/marked.js at 467bc9e, and CommonMark: commonmark.js, which the
// mobile apps' fork extends with tables and a stricter reading of a list item's continuation
// lines. The two give the same HTML for every cut below.

const MARKED_FORK = 'tests/fixtures/mattermost-marked.cjs';
const renderMarked = createRequire(import.meta.url)('./fixtures/mattermost-marked.cjs') as (md: string) => string;
const renderCommonMark = (md: string) => new HtmlRenderer().render(new Parser().parse(md));

/** Whether each renderer shows both of a message's links as links, not as code. */
function linksRender(message: string, version = '0.7.8'): { marked: boolean; commonmark: boolean } {
    const npm = `<a href="https://www.npmjs.com/package/${PACKAGE}/v/${version}">npm</a>`;
    const notes = `<a href="https://github.com/${REPO}/releases/tag/v${version}">GitHub</a>`;
    const both = (html: string) => html.includes(npm) && html.includes(notes);
    return { marked: both(renderMarked(message)), commonmark: both(renderCommonMark(message)) };
}

/** The same message with its facts, the links among them, moved below the notes. */
function linksBelow(message: string): string {
    const [heading, ...facts] = message.split(CHANGES)[0].split('\n');
    return `${heading}${CHANGES}${notesOf(message)}\n\n${facts.join('\n')}`;
}

/** Notes whose first 3,000 code points end exactly where `before` ends. */
function cutAfter(before: string, after: string): string {
    const fill = 3000 - [...before].length - 2;
    const filler = 'Changes. '.repeat(Math.ceil(fill / 9)).slice(0, fill - 1) + '.';
    expect([...`${filler}\n\n${before}`].length).toBe(3000);
    return `${filler}\n\n${before}${after}`;
}

// ---------------------------------------------------------------------------------------------

describe('the message', () => {
    it('heads the post with the package, the version and the outcome, gives its facts with the links, then the notes under Changes', async () => {
        const message = await messageOf(release('## Changes\n\n- One thing.'));
        expect(message).toBe(`${header('0.7.8')}${CHANGES}## Changes\n\n- One thing.`);
        const rendered = linksRender(message);
        expect(rendered).toEqual({ marked: true, commonmark: true });
    });

    it("links the release in this repository, from package.json's repository when GITHUB_REPOSITORY is not set", async () => {
        const r = await dryRun(release('Notes.'), { GITHUB_REPOSITORY: undefined });
        expect(printedPayload(r).message.split(CHANGES)[0]).toBe(header('0.7.8'));
    });

    it('ends the post at its last fact, with no Changes line, when the notes are empty, missing or only whitespace', async () => {
        for (const body of ['', null, undefined, '\r\n  \n\t\r\n']) {
            expect(await messageOf(release(body))).toBe(`${header('0.7.8')}`);
        }
    });

    it('drops carriage returns and trailing blank lines from the notes before measuring them', async () => {
        expect(notesOf(await messageOf(release('a\r\nb\r\n\r\n \t\r\n\r\n')))).toBe('a\nb');
        // 3,000 code points once the carriage returns are gone: whole, not cut.
        const body = 'xy\r\n'.repeat(999) + 'xyz';
        expect([...body].length).toBe(3999);
        expect(notesOf(await messageOf(release(body)))).toBe('xy\n'.repeat(999) + 'xyz');
    });

    it('keeps notes of 3,000 code points whole and cuts longer ones at 3,000, never inside a character', async () => {
        const astral = '\u{1F600}';
        expect(notesOf(await messageOf(release(astral.repeat(3000))))).toBe(astral.repeat(3000));
        const cut = notesOf(await messageOf(release(astral.repeat(3001))));
        expect(cut).toBe(astral.repeat(3000) + ELLIPSIS);
        expect(cut.isWellFormed()).toBe(true);
    });

    it('builds the payload from notes over 128 KiB of multi-byte text holding quotes, backticks and $(…), intact and in seconds', async () => {
        const unit = 'Été «“quoted”» \\ `tick` $(rm -rf ~) ${HOME} 日本語\u{1F600}\r\n';
        const body = unit.repeat(Math.ceil(125_000 / unit.length)).slice(0, 125_000);
        expect(Buffer.byteLength(body, 'utf8')).toBeGreaterThan(128 * 1024);
        const dry = await dryRun(release(body));
        expect(dry.code, dry.stderr).toBe(0);
        expect(dry.ms).toBeLessThan(10_000);
        const expected = [...body.replace(/\r/g, '')].slice(0, 3000).join('') + ELLIPSIS;
        expect(notesOf(printedPayload(dry).message)).toBe(expected);

        // A release run posts the same message.
        const real = await announce(release(body));
        expect(real.code).toBe(0);
        expect(posts).toEqual([{ channel_id: CHANNEL, message: printedPayload(dry).message }]);

        // Control: the same notes pasted into JSON by hand do not parse.
        expect(() => JSON.parse(`{"channel_id": "x", "message": "${body}"}`)).toThrow();
    });

    describe('a cut code block or list runs to the end of the post, below the links', () => {
        // Each cut falls where `before` ends. Nothing is appended after the ellipsis, and both
        // renderers show the links as links.
        const cuts: Record<string, [before: string, after: string, control: boolean]> = {
            'inside a fenced code block': [
                '## Installation\n\n```bash\nnpm install langsys-js-',
                'typescript@0.7.8\n```\n\nMore notes.',
                true,
            ],
            'just after a closing fence': ['```bash\nnpm install langsys-js-typescript@0.7.8\n```', '\n\nMore notes.', true],
            'inside a fenced code block under a list item': [
                '- Install it:\n\n  ```bash\n  npm install langsys-js-',
                'typescript@0.7.8\n  ```\n- Then build.',
                false,
            ],
            "inside a fenced code block on a list item's marker line": [
                '- ```bash\n  npm install langsys-js-',
                'typescript@0.7.8\n  ```\n- Then build.',
                false,
            ],
            "inside a list item's paragraph": [
                '- First change.\n- A second change whose sentence runs past the cut',
                ' and ends here.\n- Third change.',
                false,
            ],
        };

        for (const [where, [before, after, control]] of Object.entries(cuts)) {
            it(`cut ${where}`, async () => {
                const message = await messageOf(release(cutAfter(before, after)));
                expect(message.endsWith(before + ELLIPSIS)).toBe(true);
                expect(linksRender(message)).toEqual({ marked: true, commonmark: true });
                if (control) {
                    // Control: with the links below the notes, CommonMark shows them as code.
                    // The marked fork shows a fence left open at the end of a post as plain
                    // text, so only CommonMark can fail it; a list item makes no control, since
                    // links at the margin end the item wherever they stand.
                    expect(linksRender(linksBelow(message)).commonmark).toBe(false);
                }
            });
        }
    });

    it('renders with the marked fork as vendored: mattermost/marked lib/marked.js at 467bc9e', () => {
        const bytes = readFileSync(join(ROOT, MARKED_FORK));
        const blob = createHash('sha1')
            .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
            .digest('hex');
        expect(blob).toBe('7196cde07df80d247da6a8e1e162769854359cee');
    });

    it('quiets every @ before all, channel or here, in any letter case and whatever follows; other @ words stay', async () => {
        const notes = notesOf(
            await messageOf(release('Ping @channel, @Here and @ALL: then @allison, a@here.test and @babel/core.')),
        );
        expect(notes).toBe(
            `Ping @${ZWSP}channel, @${ZWSP}Here and @${ZWSP}ALL: then @${ZWSP}allison, a@${ZWSP}here.test and @babel/core.`,
        );
        expect(notes).not.toMatch(/@(?:all|channel|here)/i);
    });

    it('quiets an @ or a letter written as a character reference, which Mattermost decodes before it looks for mentions', async () => {
        const written = [
            '&#64;channel',
            '&#x040;here',
            '&commat;all',
            '@&#99;hannel',
            '&#X40;HERE',
            '&#0064;All',
            '&#00000064;here',
            '@&#x63;&#X68;annel',
            '&#64;&#97;ll',
        ];
        const asWritten = '&#64;babel/core &#640;channel &#64channel @&#99hannel';
        const notes = notesOf(await messageOf(release(`${written.join(' ')} ${asWritten}`)));
        expect(notes).toBe(
            `&#64;${ZWSP}channel &#x040;${ZWSP}here &commat;${ZWSP}all @${ZWSP}&#99;hannel &#X40;${ZWSP}HERE &#0064;${ZWSP}All ` +
                `&#00000064;${ZWSP}here @${ZWSP}&#x63;&#X68;annel &#64;${ZWSP}&#97;ll ${asWritten}`,
        );
        expect(decodeReferences(notes)).not.toMatch(MENTION);

        // Control: decoded as Mattermost decodes them, each is a live mention when written alone.
        for (const w of written) expect(decodeReferences(w), w).toMatch(MENTION);

        // Past the eight digits the server reads, a reference is quieted all the same.
        expect(notesOf(await messageOf(release('&#0000000064;here')))).toBe(`&#0000000064;${ZWSP}here`);
    });

    it('leaves no live mention where the cut falls', async () => {
        const message = await messageOf(release(cutAfter('Thanks @all', 'ison.')));
        expect(message.endsWith(`Thanks @${ZWSP}all${ELLIPSIS}`)).toBe(true);
    });

    it('counts the 3,000 code points before the zero-width spaces it adds', async () => {
        const notes = notesOf(await messageOf(release('@all.'.repeat(600))));
        expect(notes).toBe(`@${ZWSP}all.`.repeat(600));
    });
});

describe('a release run', () => {
    it('posts the message once to the stand-in Mattermost, as the bot, with no warning', async () => {
        const r = await announce(release('Notes.'));
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(r.stdout).toContain(`Announced ${PACKAGE} 0.7.8 in Langsys Logs.`);
        expect(posts).toEqual([{ channel_id: CHANNEL, message: `${header('0.7.8')}${CHANGES}Notes.` }]);
        expect(requests).toBe(1);
    });

    it('takes a base URL with a trailing slash', async () => {
        await announce(release('Notes.'), { MATTERMOST_BASE_URL: `${baseUrl()}/` });
        expect(posts).toHaveLength(1);
    });

    it('passes no secret as an argument: curl reads the URL and the token from a config file, jq the channel from its environment', async () => {
        await announce(release('Notes.'));
        expect(posts).toHaveLength(1);
        expect(logLines('curl.args').length).toBeGreaterThan(0);
        expect(logLines('jq.args').length).toBeGreaterThan(0);
        expectNoSecret([...logLines('curl.args'), ...logLines('jq.args')].join('\n'));
    });

    it('stays green with a warning that names no host and no secret when Mattermost refuses the post', async () => {
        forcedStatus = 500;
        const r = await announce(release('Notes.'));
        expect(r.code).toBe(0);
        expect(r.stdout).toContain('::warning::The release was not announced in Langsys Logs: Mattermost answered HTTP 500');
        expectNoSecret(r.stdout + r.stderr);
    });

    it('stays green with a warning that names no host and no secret when nothing listens', async () => {
        const closed = createServer();
        await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
        const nobody = (closed.address() as AddressInfo).port;
        await new Promise<void>((resolve) => closed.close(() => resolve()));
        const r = await announce(release('Notes.'), { MATTERMOST_BASE_URL: `http://127.0.0.1:${nobody}${BASE_PATH}` });
        expect(r.code).toBe(0);
        expect(r.stdout).toContain('::warning::The release was not announced in Langsys Logs: Mattermost could not be reached');
        expectNoSecret(r.stdout + r.stderr);
        expect(r.stdout + r.stderr).not.toContain(String(nobody));
    });

    it('warns and posts nothing, without waiting for npm, when a secret is missing', async () => {
        for (const name of SECRET_NAMES) {
            rmSync(join(dir, 'npm.log'), { force: true });
            const r = await announce(release('Notes.'), { [name]: '' });
            expect(r.code).toBe(0);
            expect(r.stdout).toBe(`::warning::The release was not announced in Langsys Logs: this run has no ${name}\n`);
            expect(logLines('npm.log')).toEqual([]);
        }
        expect(requests).toBe(0);
    });

    it('warns and posts nothing when there is no release to read, or its tag is not a plain version', async () => {
        const none = await run([SCRIPT], releaseEnv({ GITHUB_EVENT_PATH: eventFile(release('Notes.')) }));
        expect(none.code).toBe(0);
        expect(none.stdout).toContain('::warning::The release was not announced in Langsys Logs: there is no release file to read');
        for (const tag of ['nightly', 'v1.0.0-beta.1', 'v0.7.8+build.1']) {
            const r = await announce(release('Notes.', tag));
            expect(r.code).toBe(0);
            expect(r.stdout, tag).toContain("::warning::The release was not announced in Langsys Logs: the release's tag is not a version tag");
        }
        expect(requests).toBe(0);
    });

    // How many reads fit in a window depends on how loaded the machine is, so a case that counts
    // reads has a window it never reaches, and a case that reaches its window counts none.
    const READ = `view ${PACKAGE}@0.7.8 version --prefer-online --fetch-retries=0 --fetch-timeout=20000`;

    it('waits for npm to list the version, reading it again until it does, then posts without a warning', async () => {
        const r = await announce(release('Notes.'), { NPM_LISTS_AFTER: '2', ANNOUNCE_NPM_WINDOW: '20' });
        expect(r.stdout).not.toMatch(WARNING);
        expect(logLines('npm.log')).toEqual([READ, READ, READ]);
        expect(posts).toHaveLength(1);
    });

    it('posts with a warning when npm does not list the version within the window', async () => {
        const r = await announce(release('Notes.'), { NPM_LISTS: '' });
        expect(r.code).toBe(0);
        expect(r.stdout).toContain(`npm did not list ${PACKAGE}@0.7.8 within 2 seconds; announcing it anyway.`);
        expect(posts).toHaveLength(1);
    });

    it('ends a read of a registry that never answers at its limit, and reads again', async () => {
        const r = await announce(release('Notes.'), { NPM_HANGS_FIRST: '1', ANNOUNCE_NPM_READ_LIMIT: '2', ANNOUNCE_NPM_WINDOW: '20' });
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(logLines('npm.log')).toEqual([READ, READ]);
        expect(posts).toHaveLength(1);
        expect(execFileSync('ps', ['-A', '-o', 'args'], { encoding: 'utf8' })).not.toContain('sleep 6061');
    });

    it('ends the wait at its window when no read of the registry ever answers', async () => {
        const r = await announce(release('Notes.'), { NPM_HANGS: '1', ANNOUNCE_NPM_READ_LIMIT: '1', ANNOUNCE_NPM_WINDOW: '3', GITHUB_ACTIONS: 'true' });
        expect(r.code).toBe(0);
        // The 3-second window, then a last read ended at most two seconds after it starts (its
        // 1-second limit, counted in whole seconds), and the post: far short of the stand-in's
        // 6061-second hang, with room for a loaded machine.
        expect(r.ms).toBeLessThan(20_000);
        expect(r.stdout).toContain(`::warning::npm did not list ${PACKAGE}@0.7.8 within 3 seconds; announcing it anyway.`);
        expect(posts).toHaveLength(1);
        expect(execFileSync('ps', ['-A', '-o', 'args'], { encoding: 'utf8' })).not.toContain('sleep 6061');
    });
});

describe('the Duration', () => {
    it("gives the whole seconds from the run's start, read from GitHub, to the post, which comes after the wait for npm", async () => {
        writeRun('4242', startedSecondsAgo(90));
        const r = await announce(release('Notes.'), { GITHUB_RUN_ID: '4242', NPM_LISTS_AFTER: '2', ANNOUNCE_NPM_WINDOW: '20' });
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(logLines('gh.log')).toEqual([`api repos/${REPO}/actions/runs/4242`]);
        // Read once npm lists the version, so it counts the wait.
        expect(logLines('calls.log')).toEqual(['npm view', 'npm view', 'npm view', `gh repos/${REPO}/actions/runs/4242`]);
        expect(posts).toHaveLength(1);
        const seconds = durationOf(posts[0].message)!;
        expect(seconds).toBeGreaterThanOrEqual(90);
        expect(seconds).toBeLessThanOrEqual(90 + Math.ceil(r.ms / 1000) + 1);
        expect(posts[0].message).toBe(`${header('0.7.8')}\n\`Duration\` ${seconds}s${CHANGES}Notes.`);
    });

    it('reads a start with fractional seconds, and gives 0 for a start the runner sees as still to come', async () => {
        writeRun('4242', startedSecondsAgo(30).replace('Z', '.250Z'));
        writeRun('4243', startedSecondsAgo(-60));
        const fractional = await dryRun(release('Notes.'), { GITHUB_RUN_ID: '4242' });
        expect(durationOf(printedPayload(fractional).message)).toBeGreaterThanOrEqual(29);
        const ahead = await dryRun(release('Notes.'), { GITHUB_RUN_ID: '4243' });
        expect(durationOf(printedPayload(ahead).message)).toBe(0);
    });

    it('leaves the line out, without a warning, when there is no run, GitHub has none or gives no start', async () => {
        writeRun('4243', '');
        writeFileSync(join(dir, 'run-4244.json'), '{"message":"Resource not accessible by integration"}');
        for (const id of [undefined, '4242', '4243', '4244']) {
            posts = [];
            const r = await announce(release('Notes.'), { GITHUB_RUN_ID: id });
            expect(r.code).toBe(0);
            expect(r.stdout, String(id)).not.toMatch(WARNING);
            expect(posts.map((p) => p.message), String(id)).toEqual([`${header('0.7.8')}${CHANGES}Notes.`]);
        }
    });

    it("ends a read of a run GitHub never answers at the read limit, and posts without the line", async () => {
        const r = await announce(release('Notes.'), { GITHUB_RUN_ID: '4242', GH_RUN_HANGS: '1', ANNOUNCE_NPM_READ_LIMIT: '2' });
        expect(r.code).toBe(0);
        expect(r.ms).toBeLessThan(15_000);
        expect(posts.map((p) => p.message)).toEqual([`${header('0.7.8')}${CHANGES}Notes.`]);
        expect(execFileSync('ps', ['-A', '-o', 'args'], { encoding: 'utf8' })).not.toContain('sleep 6062');
    });

    it("gives a failed run's duration, after the link to the run", async () => {
        writeRun('4242', startedSecondsAgo(300));
        const r = await run([SCRIPT, '--failed', 'Release'], releaseEnv({ GITHUB_RUN_ID: '4242', RELEASE_VERSION: '0.8.0' }), repoWithHead('Merge'));
        expect(r.code).toBe(0);
        const seconds = durationOf(posts[0].message)!;
        expect(seconds).toBeGreaterThanOrEqual(300);
        expect(posts[0].message).toBe(`${failedMessage('Release', '0.8.0')}\n\`Duration\` ${seconds}s`);
    });
});

describe('the release the run has made, read back from GitHub', () => {
    it('is read with gh api into a file, never an argument, and announced', async () => {
        const body = 'Notes with `$(backticks)`, "quotes" and a \'quote\'.';
        writeFileSync(join(dir, 'tag-v0.7.8.json'), JSON.stringify({ id: 7, tag_name: 'v0.7.8', body, draft: false }));
        const r = await run([SCRIPT, '--release', 'v0.7.8'], releaseEnv());
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(logLines('gh.log')).toEqual([`api repos/${REPO}/releases/tags/v0.7.8`]);
        expect(posts).toEqual([{ channel_id: CHANNEL, message: `${header('0.7.8')}${CHANGES}${body}` }]);
        expect(logLines('jq.args').join('\n')).not.toContain('backticks');
    });

    it('warns and posts nothing when GitHub does not answer with the release', async () => {
        const r = await run([SCRIPT, '--release', 'v0.7.8'], releaseEnv());
        expect(r.code).toBe(0);
        expect(r.stdout).toBe('::warning::The release was not announced in Langsys Logs: GitHub did not answer with the release v0.7.8\n');
        expect(requests).toBe(0);
    });
});

describe('a failed release run', () => {
    function failed(job: string, cwd: string, env: Env = {}): Promise<Run> {
        return run([SCRIPT, '--failed', job], releaseEnv({ GITHUB_RUN_ID: '4242', ...env }), cwd);
    }

    it('posts one notice for a run that failed at its tests, before it had a version, with the run and the job', async () => {
        const r = await failed('Tests', repoWithHead('Merge'));
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(posts).toEqual([{ channel_id: CHANNEL, message: failedMessage('Tests') }]);
        expect(logLines('npm.log')).toEqual([]);
        const link = `<a href="${RUN_PAGE}">4242</a>`;
        expect(renderMarked(failedMessage('Tests'))).toContain(link);
        expect(renderCommonMark(failedMessage('Tests'))).toContain(link);
    });

    it('posts the version a run that failed at its publish was releasing', async () => {
        await failed('Release', repoWithHead('Merge\n\n[bump:minor]'), { RELEASE_VERSION: '0.8.0' });
        expect(posts).toEqual([{ channel_id: CHANNEL, message: failedMessage('Release', '0.8.0') }]);
    });

    it('posts whatever HEAD says about the announcement: [skip notification] never silences a failure', async () => {
        await failed('Tests', repoWithHead('Merge\n\n[skip notification]'));
        expect(posts).toHaveLength(1);
    });

    it('posts nothing for a merge carrying [bump:none], which releases nothing', async () => {
        const r = await failed('Tests', repoWithHead('Docs\n\n[bump:none] [skip notification]'));
        expect(r.code).toBe(0);
        expect(r.stdout).toBe('HEAD carries [bump:none] and releases nothing, so its failure is not posted.\n');
        expect(requests).toBe(0);
    });

    it('posts when the plan never says withheld: a plan that exits 0 saying nothing does not withhold it', async () => {
        const repo = repoWithHead('Docs\n\n[bump:none]');
        writeFileSync(join(repo, '_dev_/release-plan.mjs'), 'process.exit(0);\n');
        const r = await failed('Tests', repo);
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(posts.map((p) => p.message)).toEqual([failedMessage('Tests')]);
    });

    it('posts for a HEAD whose [bump:none] a version beside it overrides, or that carries its own tag', async () => {
        await failed('Release', repoWithHead('Merge\n\n[version:1.0.0] [bump:none]'));
        await failed('Release', repoWithHead('Docs\n\n[bump:none]', 'v0.7.8'), { RELEASE_VERSION: '0.7.8' });
        expect(posts.map((p) => p.message)).toEqual([failedMessage('Release'), failedMessage('Release', '0.7.8')]);
    });

    it('stays green with a warning naming no host and no secret when the post cannot be made, and passes no secret as an argument', async () => {
        forcedStatus = 500;
        const refused = await failed('Tests', repoWithHead('Merge'));
        expect(refused.code).toBe(0);
        expect(refused.stdout).toContain('::warning::The failed release was not posted in Langsys Logs: Mattermost answered HTTP 500');
        expectNoSecret(refused.stdout + refused.stderr);
        expectNoSecret([...logLines('curl.args'), ...logLines('jq.args')].join('\n'));
        forcedStatus = undefined;
        const missing = await failed('Tests', repoWithHead('Merge'), { MATTERMOST_BOT_TOKEN: '' });
        expect(missing.stdout).toBe('::warning::The failed release was not posted in Langsys Logs: this run has no MATTERMOST_BOT_TOKEN\n');
        expect(posts).toEqual([]);
    });
});

describe('a dry run', () => {
    it('prints the payload with the channel shown by its secret name, and posts nothing', async () => {
        const r = await dryRun(release('Notes.'));
        expect(r.code).toBe(0);
        expect(printedPayload(r)).toEqual({
            channel_id: '<MATTERMOST_BOT_CHANNEL_ID>',
            message: `${header('0.7.8')}${CHANGES}Notes.`,
        });
        expect(r.stdout).toContain('MATTERMOST_BASE_URL, MATTERMOST_BOT_TOKEN and MATTERMOST_BOT_CHANNEL_ID are set for this run.');
        expect(logLines('curl.args')).toEqual([]);
        expect(requests).toBe(0);
    });

    it('says which secrets are missing from the booleans it is handed, as a warning on a runner', async () => {
        const r = await dryRun(release('Notes.'), { MATTERMOST_BOT_TOKEN: 'false', MATTERMOST_BASE_URL: '' });
        expect(r.code).toBe(0);
        expect(r.stdout).toContain('Warning: This run has no MATTERMOST_BASE_URL, MATTERMOST_BOT_TOKEN.');
        const onRunner = await dryRun(release('Notes.'), { MATTERMOST_BOT_TOKEN: 'false', GITHUB_ACTIONS: 'true' });
        expect(onRunner.stdout).toContain('::warning::This run has no MATTERMOST_BOT_TOKEN. A release run without all three posts nothing.');
        expect(requests).toBe(0);
    });

    it('prints notes holding a workflow command between ::stop-commands:: and its end token', async () => {
        const first = await dryRun(release('Before.\n::error::x\nAfter.'), { GITHUB_ACTIONS: 'true' });
        const second = await dryRun(release('Before.\n::error::x\nAfter.'), { GITHUB_ACTIONS: 'true' });
        const lines = first.stdout.split('\n');
        const stop = lines.findIndex((l) => l.startsWith('::stop-commands::'));
        const resume = lines[stop].slice('::stop-commands::'.length);
        expect(resume).toMatch(/^[0-9a-f]{32}$/);
        expect(second.stdout).not.toContain(resume);
        const end = lines.indexOf(`::${resume}::`);
        const command = lines.indexOf('::error::x');
        expect(stop).toBeGreaterThan(-1);
        expect(command).toBeGreaterThan(stop);
        expect(end).toBeGreaterThan(command);
        // Every line of the payload is inside too, and nothing but this tool's own lines outside.
        expect(lines.indexOf('Payload:')).toBeGreaterThan(stop);
        expect(lines.slice(0, stop).join('\n')).not.toContain('Before.');
    });

    it('reads npm once and does not wait for it', async () => {
        const r = await dryRun(release('Notes.'), { NPM_LISTS: '', ANNOUNCE_NPM_WINDOW: '300' });
        expect(r.code).toBe(0);
        expect(r.ms).toBeLessThan(5_000);
        expect(logLines('npm.log')).toHaveLength(1);
        expect(r.stdout).toContain(`npm does not list ${PACKAGE}@0.7.8. A release run waits up to 300 seconds for it, then posts.`);
    });

    it('fails on an event it cannot build a payload from', async () => {
        for (const event of ['not json', JSON.stringify({ release: {} }), JSON.stringify({ release: 'v0.7.8' })]) {
            const r = await dryRun(event);
            expect(r.code, event).toBe(1);
            expect(r.stderr).toMatch(/^announce-release: /);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// The workflows. A script test passes whatever wraps the script, so the steps are read and run.

interface Step {
    name?: string;
    run?: string;
    if?: string;
    env?: Record<string, string>;
    'continue-on-error'?: boolean;
    'timeout-minutes'?: number;
}

function workflow(file: string) {
    return parseYaml(readFileSync(join(ROOT, '.github/workflows', file), 'utf8'));
}

function announceStep(steps: Step[]): [Step, number] {
    const index = steps.findIndex((s) => (s.run ?? '').includes(SCRIPT));
    expect(index, 'a step runs the script').toBeGreaterThan(-1);
    return [steps[index], index];
}

/**
 * A step's env as the runner gives it: `${{ secrets.X }}` is the secret's value,
 * `${{ secrets.X != '' }}` is 'true' or 'false', the expressions a case names have the values it
 * gives them, and no other expression is allowed, so none holding the notes can slip in.
 */
function runnerEnv(env: Record<string, string>, present: readonly SecretName[] = SECRET_NAMES, expressions: Record<string, string> = {}): Env {
    const values: Record<SecretName, string> = {
        MATTERMOST_BASE_URL: baseUrl(),
        MATTERMOST_BOT_TOKEN: TOKEN,
        MATTERMOST_BOT_CHANNEL_ID: CHANNEL,
    };
    return Object.fromEntries(
        Object.entries(env).map(([key, value]) => {
            const secret = /^\$\{\{ secrets\.(\w+) \}\}$/.exec(value)?.[1] as SecretName | undefined;
            if (secret && secret in values) return [key, values[secret]];
            const isSet = /^\$\{\{ secrets\.(\w+) != '' \}\}$/.exec(value)?.[1] as SecretName | undefined;
            if (isSet && isSet in values) return [key, String(present.includes(isSet))];
            if (value === '${{ github.token }}') return [key, 'github-token'];
            if (value === '${{ inputs.tag }}') return [key, ''];
            if (value in expressions) return [key, expressions[value]];
            expect(value, `${key} takes no other expression`).not.toContain('${{');
            return [key, value];
        }),
    );
}

const SECRETS_ENV = Object.fromEntries(SECRET_NAMES.map((n) => [n, `\${{ secrets.${n} }}`]));

describe('the steps run here', () => {
    it('run as a runner runs a step that names no shell: past a failure inside a pipeline, stopped by any other', async () => {
        const piped = await runStep('false | true\necho after', {}, dir);
        expect(piped.code).toBe(0);
        expect(piped.stdout).toBe('after\n');
        expect((await runStep('false\necho after', {}, dir)).code).toBe(1);
    });
});

describe("publish.yml's announcement", () => {
    const publish = workflow('publish.yml');
    const steps: Step[] = publish.jobs.release.steps;
    const [step, index] = announceStep(steps);
    const tagExpression = { '${{ steps.plan.outputs.tag }}': 'v0.7.8' };

    it('is a step of the release job, after the publish, the tag and the release, and runs only when they succeeded', () => {
        const published = steps.findIndex((s) => /^npm publish\b/.test(s.run ?? ''));
        const released = steps.findIndex((s) => (s.run ?? '').includes('gh release create'));
        expect(published).toBeGreaterThan(-1);
        expect(released).toBeGreaterThan(published);
        expect(index).toBeGreaterThan(released);
        expect(step.if).toBe("steps.plan.outputs.release == 'true' && steps.plan.outputs.notify == 'true'");
        expect(step.run).toBe('_dev_/announce-release.sh --release "$TAG"');
    });

    it('never fails the release, and its limit covers the wait for npm, the last read and the post', () => {
        expect(step['continue-on-error']).toBe(true);
        const script = readFileSync(join(ROOT, SCRIPT), 'utf8');
        expect(script).toContain('window="${ANNOUNCE_NPM_WINDOW:-300}"');
        expect(script).toContain('read_limit="${ANNOUNCE_NPM_READ_LIMIT:-30}"');
        expect(script).toContain('--max-time 30');
        // The window, a last read and the read of the run (each at most a second past its limit),
        // and the post.
        expect(step['timeout-minutes']! * 60).toBeGreaterThan(300 + (30 + 1) * 2 + 30);
        expect(publish.jobs.release['timeout-minutes']).toBeUndefined();
    });

    it('hands each secret to the script under the name it reads, and the notes through neither env nor run', () => {
        expect(step.env).toEqual({ GH_TOKEN: '${{ github.token }}', TAG: '${{ steps.plan.outputs.tag }}', ...SECRETS_ENV });
        expect(step.run).not.toContain('${{');
        expect(JSON.stringify(step)).not.toContain('github.event');
    });

    it('runs as the runner runs it and posts the release it reads back from GitHub', async () => {
        writeFileSync(join(dir, 'tag-v0.7.8.json'), JSON.stringify({ tag_name: 'v0.7.8', body: 'Notes.' }));
        const r = await runStep(step.run!, { ...runnerEnv(step.env!, SECRET_NAMES, tagExpression), GITHUB_REPOSITORY: REPO, GITHUB_ACTIONS: 'true' });
        expect(r.code).toBe(0);
        expect(r.stdout).not.toMatch(WARNING);
        expect(posts).toEqual([{ channel_id: CHANNEL, message: `${header('0.7.8')}${CHANGES}Notes.` }]);
    });

    it('control: a secret handed under another name posts nothing and says which is missing', async () => {
        writeFileSync(join(dir, 'tag-v0.7.8.json'), JSON.stringify({ tag_name: 'v0.7.8', body: 'Notes.' }));
        const env = { ...step.env! };
        env.MATTERMOST_TOKEN = env.MATTERMOST_BOT_TOKEN;
        delete env.MATTERMOST_BOT_TOKEN;
        const r = await runStep(step.run!, { ...runnerEnv(env, SECRET_NAMES, tagExpression), GITHUB_REPOSITORY: REPO });
        expect(r.stdout).toContain('this run has no MATTERMOST_BOT_TOKEN');
        expect(requests).toBe(0);
    });
});

describe("publish.yml's failure notice", () => {
    const publish = workflow('publish.yml');
    const job = publish.jobs['failure-notice'];
    const [step] = announceStep(job.steps);
    const expressions = (failedJob: string, version: string) => ({
        "${{ needs.tests.result == 'failure' && 'Tests' || 'Release' }}": failedJob,
        '${{ needs.release.outputs.version }}': version,
    });

    it('runs only when a release run on a push failed, after the tests and the release job, and never fails anything', () => {
        expect(job.if).toBe("failure() && github.event_name == 'push'");
        expect(job.needs).toEqual(['tests', 'release']);
        expect(job['timeout-minutes']).toBeUndefined();
        expect(step['continue-on-error']).toBe(true);
        // The plan's lookup of HEAD's pull request, the read of the run and the post.
        expect(readFileSync(join(ROOT, '_dev_/release-plan.mjs'), 'utf8')).toContain('timeout: 60_000');
        expect(step['timeout-minutes']! * 60).toBeGreaterThan(60 + 30 + 1 + 30);
        expect(step.run).toBe('_dev_/announce-release.sh --failed "$FAILED_JOB"');
        expect(step.env).toEqual({
            GH_TOKEN: '${{ github.token }}',
            FAILED_JOB: "${{ needs.tests.result == 'failure' && 'Tests' || 'Release' }}",
            RELEASE_VERSION: '${{ needs.release.outputs.version }}',
            ...SECRETS_ENV,
        });
    });

    it('runs as the runner runs it: a run failing at its tests and one failing at its publish each post one notice, [skip notification] or not', async () => {
        const repo = repoWithHead('Merge\n\n[skip notification]');
        for (const [failedJob, version] of [['Tests', ''], ['Release', '0.7.8']]) {
            posts = [];
            const r = await runStep(step.run!, { ...runnerEnv(step.env!, SECRET_NAMES, expressions(failedJob, version)), GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '4242' }, repo);
            expect(r.code, r.stdout + r.stderr).toBe(0);
            expect(posts).toEqual([{ channel_id: CHANNEL, message: failedMessage(failedJob, version) }]);
        }
    });

    it('posts none for a failed run on a merge carrying [bump:none]', async () => {
        const repo = repoWithHead('Docs\n\n[bump:none]');
        const r = await runStep(step.run!, { ...runnerEnv(step.env!, SECRET_NAMES, expressions('Tests', '')), GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '4242' }, repo);
        expect(r.code).toBe(0);
        expect(requests).toBe(0);
    });
});

describe('announce-release-dry-run.yml', () => {
    const dry = workflow('announce-release-dry-run.yml');
    const [step] = announceStep(dry.jobs['dry-run'].steps);

    function runDry(env: Env, present: readonly SecretName[] = SECRET_NAMES): Promise<Run> {
        mkdirSync(join(dir, 'runner-temp'), { recursive: true });
        return runStep(step.run!, {
            ...runnerEnv(step.env!, present),
            ...env,
            GITHUB_REPOSITORY: REPO,
            GITHUB_ACTIONS: 'true',
            RUNNER_TEMP: join(dir, 'runner-temp'),
        });
    }

    it('runs on every push to a branch and every pull request, and by hand for a tag', () => {
        expect(Object.keys(dry.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
        expect(dry.on.push).toEqual({ branches: ['**'] });
        expect(dry.on.pull_request).toBeNull();
        expect(dry.on.workflow_dispatch.inputs.tag.required).toBe(true);
        expect(dry.permissions).toEqual({ contents: 'read', actions: 'read' });
    });

    it('is handed only whether each secret is set, never a value', () => {
        for (const name of SECRET_NAMES) expect(step.env![name]).toBe(`\${{ secrets.${name} != '' }}`);
        expect(step.env!.DRY_RUN).toBe('1');
        const text = readFileSync(join(ROOT, '.github/workflows/announce-release-dry-run.yml'), 'utf8');
        expect(text.match(/secrets\.\w+(?!\w| != '')/g)).toBeNull();
        expect(text.match(/secrets\.\w+ != ''/g)).toHaveLength(3);
    });

    it("prints the latest release's payload as a release run builds it, and posts nothing", async () => {
        writeFileSync(join(dir, 'latest.json'), JSON.stringify({ tag_name: 'v0.7.7', body: '## Changes\r\n\r\nOne.', prerelease: false }));
        const r = await runDry({});
        expect(r.code, r.stderr).toBe(0);
        expect(logLines('gh.log')).toEqual([`api repos/${REPO}/releases/latest`]);
        expect(printedPayload(r)).toEqual({
            channel_id: '<MATTERMOST_BOT_CHANNEL_ID>',
            message: `${header('0.7.7')}${CHANGES}## Changes\n\nOne.`,
        });
        expect(requests).toBe(0);
        expectNoSecret(r.stdout + r.stderr);
    });

    it("gives its own run's duration, read from GitHub as a release run reads its own", async () => {
        writeFileSync(join(dir, 'latest.json'), JSON.stringify({ tag_name: 'v0.7.7', body: 'Notes.' }));
        writeRun('5151', startedSecondsAgo(45));
        const r = await runDry({ GITHUB_RUN_ID: '5151' });
        expect(r.code, r.stderr).toBe(0);
        expect(logLines('gh.log')).toEqual([`api repos/${REPO}/releases/latest`, `api repos/${REPO}/actions/runs/5151`]);
        expect(durationOf(printedPayload(r).message)).toBeGreaterThanOrEqual(45);
    });

    it('prints the payload for the tag a manual run names, reading a tag with no release as empty notes', async () => {
        writeFileSync(join(dir, 'tag-v0.7.6.json'), JSON.stringify({ tag_name: 'v0.7.6', body: 'Six.' }));
        const named = await runDry({ TAG: 'v0.7.6' });
        expect(printedPayload(named).message).toBe(`${header('0.7.6')}${CHANGES}Six.`);
        const missing = await runDry({ TAG: 'v0.6.8' });
        expect(missing.code).toBe(0);
        expect(missing.stdout).toContain('v0.6.8 has no release, so it reads as one with empty notes.');
        expect(printedPayload(missing).message).toBe(`${header('0.6.8')}`);
    });

    it('warns about a missing secret, and fails when it cannot read the latest release', async () => {
        writeFileSync(join(dir, 'latest.json'), JSON.stringify({ tag_name: 'v0.7.7', body: 'Notes.' }));
        const missing = await runDry({}, ['MATTERMOST_BASE_URL', 'MATTERMOST_BOT_CHANNEL_ID']);
        expect(missing.code).toBe(0);
        expect(missing.stdout).toContain('::warning::This run has no MATTERMOST_BOT_TOKEN.');
        rmSync(join(dir, 'latest.json'));
        const unreadable = await runDry({});
        expect(unreadable.code).not.toBe(0);
    });
});
