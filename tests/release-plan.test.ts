/**
 * Release on every merge to main (SDK spec REL-2): `_dev_/release-plan.mjs`, which reads the
 * version, release notes and notification from git with the Langsys API's markers, and the
 * workflow that runs it, `.github/workflows/publish.yml`.
 *
 * Every vector is a git history built here, in a repository of its own, with the script run on it
 * as the release job runs it: from the repository's root, writing its outputs to $GITHUB_OUTPUT
 * and its notes to $RELEASE_DIR. An `npm` on PATH stands in for the registry, listing the versions
 * a vector names. The expectations are what deploy-server.sh's `_directive_lines` and
 * `_bump_marker` give for the same messages, where the rule reads them the same.
 *
 * The workflow is read and its steps run as a runner runs them: their own `run` text under
 * `bash -e`, the shell a runner gives a step that names none, with a stand-in `gh`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
// @ts-expect-error: a plain ES module script with no declarations
import { PLAN_SCRIPT, decide, directiveLines } from '../_dev_/release-plan.mjs';

vi.setConfig({ testTimeout: 30_000 });

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLAN = join(ROOT, '_dev_/release-plan.mjs');
const NAME = 'pkg-under-test';

let dirs: string[] = [];
afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs = [];
});

function tempDir(prefix: string): string {
    const d = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(d);
    return d;
}

// ---------------------------------------------------------------------------------------------
// Git histories. Every commit is a minute after the one before, so "newest first" is certain.

let clock = 1_750_000_000;

class Repo {
    readonly dir = tempDir('release-plan-');

    /** A repository whose first commit holds package.json and, unless `withPlan` is false, this script. */
    constructor({ withPlan = true } = {}) {
        this.git('init', '-q', '-b', 'main');
        this.git('config', 'user.name', 'Release Test');
        this.git('config', 'user.email', 'release-test@example.invalid');
        this.git('config', 'commit.gpgsign', 'false');
        this.git('config', 'tag.gpgsign', 'false');
        this.commit('Start', { 'package.json': JSON.stringify({ name: NAME, version: '0.0.0' }), ...(withPlan ? { [PLAN_SCRIPT]: '// plan\n' } : {}) });
    }

    git(...args: string[]): string {
        const date = `@${clock} +0000`;
        return execFileSync('git', args, {
            cwd: this.dir,
            encoding: 'utf8',
            env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        }).trim();
    }

    private message(text: string): string {
        const file = join(this.dir, '.git', 'TEST_MESSAGE');
        writeFileSync(file, text);
        return file;
    }

    /** A commit with the message as written, carriage returns kept, and the files given. */
    commit(message: string, files: Record<string, string> = {}): string {
        clock += 60;
        for (const [path, text] of Object.entries(files)) {
            mkdirSync(dirname(join(this.dir, path)), { recursive: true });
            writeFileSync(join(this.dir, path), text);
        }
        this.git('add', '-A');
        this.git('commit', '-q', '--allow-empty', '--cleanup=verbatim', '-F', this.message(message));
        return this.git('rev-parse', 'HEAD');
    }

    /** A merge commit of `branch` into the current branch, as GitHub merges a pull request. */
    merge(branch: string, message: string): string {
        clock += 60;
        this.git('merge', '-q', '--no-ff', '--cleanup=verbatim', '-F', this.message(message), branch);
        return this.git('rev-parse', 'HEAD');
    }

    tag(name: string, ref = 'HEAD'): void {
        this.git('tag', name, ref);
    }

    checkout(ref: string, create = false): void {
        this.git('checkout', '-q', ...(create ? ['-b'] : []), ref);
    }
}

/** A repository whose last version is `tag`, with HEAD one commit past it carrying `message`. */
function after(tag: string, message: string): Repo {
    const repo = new Repo();
    repo.commit('Released');
    repo.tag(tag);
    repo.commit(message);
    return repo;
}

// ---------------------------------------------------------------------------------------------
// Running the script. `npm view <name> versions --json` answers NPM_VERSIONS: a JSON list, `404`
// for a package npm has never had, or `down`.

const STANDINS: Record<string, string> = {
    npm: `#!/bin/sh
printf '%s\\n' "$*" >> "$STANDIN_DIR/npm.log"
[ "$1" = view ] && [ "$3" = versions ] || exit 2
case "\${NPM_VERSIONS:-[]}" in
    404) printf '{"error":{"code":"E404","summary":"Not Found"}}\\n'; exit 1 ;;
    down) echo "npm error code ETIMEDOUT" >&2; exit 1 ;;
esac
printf '%s\\n' "$NPM_VERSIONS"
`,
    gh: `#!/bin/sh
printf '%s\\n' "$*" >> "$STANDIN_DIR/gh.log"
if [ "$1 $2" = "release view" ]; then
    [ -f "$STANDIN_DIR/release-$3" ] && exit 0
    echo "release not found" >&2
    exit 1
fi
if [ "$1 $2" = "release create" ]; then
    while [ $# -gt 0 ]; do
        [ "$1" = --notes-file ] && cp "$2" "$STANDIN_DIR/created-notes"
        shift
    done
    exit 0
fi
exit 2
`,
};

function standins(): string {
    const d = tempDir('release-plan-bin-');
    mkdirSync(join(d, 'bin'));
    for (const [name, text] of Object.entries(STANDINS)) writeFileSync(join(d, 'bin', name), text, { mode: 0o755 });
    return d;
}

type Env = Record<string, string | undefined>;

interface PlanRun {
    code: number | null;
    stdout: string;
    stderr: string;
    outputs: Record<string, string>;
    notes: string | undefined;
}

/** Runs the script in the repository as the release job does, or as its dry run with `--dry-run`. */
function plan(repo: Repo, { args = [] as string[], versions = '[]', env = {} as Env } = {}): PlanRun {
    const standin = standins();
    const output = join(standin, 'github-output');
    writeFileSync(output, '');
    const releaseDir = join(standin, 'release');
    const full: Record<string, string> = {
        PATH: `${join(standin, 'bin')}:${process.env.PATH}`,
        HOME: process.env.HOME ?? standin,
        STANDIN_DIR: standin,
        GITHUB_ACTIONS: 'true',
        GITHUB_OUTPUT: output,
        RELEASE_DIR: releaseDir,
        NPM_VERSIONS: versions,
    };
    for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete full[k];
        else full[k] = v;
    }
    const r = spawnSync('node', [PLAN, ...args], { cwd: repo.dir, env: full, encoding: 'utf8' });
    const outputs = Object.fromEntries(
        readFileSync(output, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
    );
    const notesFile = join(releaseDir, 'notes.md');
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, outputs, notes: existsSync(notesFile) ? readFileSync(notesFile, 'utf8') : undefined };
}

/** The version a release run releases, failing the test when it releases nothing or fails. */
function released(repo: Repo, versions = '[]', env: Env = {}): string {
    const r = plan(repo, { versions, env });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.outputs.release, r.stdout).toBe('true');
    return r.outputs.version;
}

/** A run that fails before anything is published: an error, and no output that would release. */
function refused(repo: Repo, versions = '[]', env: Env = {}): string {
    const r = plan(repo, { versions, env });
    expect(r.code, r.stdout + r.stderr).toBe(1);
    expect(r.outputs).toEqual({});
    expect(r.notes).toBeUndefined();
    const error = r.stdout.split('\n').find((l) => l.startsWith('::error::'));
    expect(error, r.stdout).toBeDefined();
    return error!;
}

/** A run that releases nothing and finishes green. */
function releasesNothing(repo: Repo, env: Env = {}): string {
    const r = plan(repo, { env });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.outputs).toEqual({ release: 'false' });
    expect(r.notes).toBeUndefined();
    return r.stdout;
}

// ---------------------------------------------------------------------------------------------

describe('the version', () => {
    it('is a patch of the highest vX.Y.Z tag with no marker anywhere; a tag starting with v that is no version is not one', () => {
        const beside = new Repo();
        beside.commit('Released');
        beside.tag('v4.1.0');
        beside.tag('v-last-svelte4-compat');
        beside.commit('A change');
        expect(released(beside)).toBe('4.1.1');

        const older = new Repo();
        older.commit('Released');
        older.tag('v4.1.0');
        older.commit('A maintenance release');
        older.tag('v4.0.9');
        older.commit('A change');
        expect(released(older)).toBe('4.1.1');
    });

    it('is bumped by [bump:minor] on a line of its own, CRLF line ends included, and never by the words in a sentence', () => {
        expect(released(after('v4.1.0', 'Add a thing\n\nWhat it does.\n\n[bump:minor]'))).toBe('4.2.0');
        expect(released(after('v4.1.0', 'Add a thing\r\n\r\nWhat it does.\r\n\r\n[bump:minor]\r\n'))).toBe('4.2.0');
        expect(released(after('v4.1.0', 'Add a thing\n\nThis would be [bump:minor] if it were bigger.'))).toBe('4.1.1');
    });

    it("reads HEAD's markers first: [bump:patch] there wins over [bump:major] or [version:2.0.0] on an earlier commit", () => {
        for (const earlier of ['[bump:major]', '[version:2.0.0]']) {
            const repo = new Repo();
            repo.commit('Released');
            repo.tag('v1.4.2');
            repo.commit(`Big change\n\n${earlier}`);
            repo.commit('Merge it\n\n[bump:patch]');
            expect(released(repo), earlier).toBe('1.4.3');
        }
    });

    it('takes the largest bump the commits since the last version name, and [bump:none] on HEAD over any bump beside it', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.4.2');
        repo.commit('A fix\n\n[bump:patch]');
        repo.commit('A feature\n\n[bump:minor]');
        repo.commit('Another fix\n\n[bump:patch]');
        repo.commit('Merge');
        expect(released(repo)).toBe('1.5.0');
        releasesNothing(after('v1.4.2', 'Hold it\n\n[bump:major] [bump:none]'));
    });

    it('is exactly [version:X.Y.Z], which decides before any bump beside it', () => {
        expect(released(after('v1.4.2', 'Rewrite\n\n[version:3.0.0] [bump:major]'))).toBe('3.0.0');
    });

    it('fails on two different [version:X.Y.Z] among the lines read, unless HEAD names one', () => {
        expect(refused(after('v1.4.2', 'Rewrite\n\n[version:3.0.0]\n[version:2.5.0]'))).toContain('[version:3.0.0] and [version:2.5.0]');

        const twoCommits = new Repo();
        twoCommits.commit('Released');
        twoCommits.tag('v1.4.2');
        twoCommits.commit('One\n\n[version:3.0.0]');
        twoCommits.commit('Two\n\n[version:2.5.0]');
        twoCommits.commit('Merge');
        expect(refused(twoCommits)).toContain('name different versions');

        twoCommits.commit('Merge them\n\n[version:3.0.0]');
        expect(released(twoCommits)).toBe('3.0.0');
        expect(released(after('v1.4.2', 'Same twice\n\n[version:3.0.0]\n[version:3.0.0] [deploy_summary]'))).toBe('3.0.0');
    });

    it('fails, with nothing published, on a marker that names a version or a bump and is neither', () => {
        const misspelt = ['[version:2.0.0-beta.1]', '[version:2.03.0]', '[bump:minro]', '[version:2.0]'];
        const misCased = ['[Bump:Minor]', '[ bump:minor]', '[bump: minor]', '[VERSION:2.0.0]', '[Bump:none]'];
        for (const marker of [...misspelt, ...misCased]) {
            expect(refused(after('v1.4.2', `Change\n\n${marker}`)), marker).toContain(`${marker}, in HEAD's message, is no version marker`);
        }
        const onEarlier = new Repo();
        onEarlier.commit('Released');
        onEarlier.tag('v1.4.2');
        onEarlier.commit('Change\n\n[bump:minro]');
        onEarlier.commit('Merge');
        expect(refused(onEarlier)).toContain('[bump:minro], in the commit "Change", is no version marker');
    });

    it('fails when [version:X.Y.Z] is not above the last version tag, or not above a version npm lists', () => {
        expect(refused(after('v1.4.2', 'Change\n\n[version:1.4.2]'))).toContain('is not higher than 1.4.2, the last version (v1.4.2)');
        expect(refused(after('v1.4.2', 'Change\n\n[version:1.3.0]'))).toContain('is not higher than 1.4.2');
        expect(refused(after('v1.4.2', 'Change\n\n[version:1.5.0]'), '["1.4.2","1.6.0"]')).toContain('1.5.0 is not higher than 1.6.0, which npm lists');
        expect(refused(after('v1.4.2', 'Change\n\n[version:1.5.0]'), '["1.4.2","1.5.0"]')).toContain('1.5.0 is not higher than 1.5.0');
        expect(released(after('v1.4.2', 'Change\n\n[version:1.5.0]'), '["1.4.2","1.5.0-beta.1"]')).toBe('1.5.0');
        expect(released(after('v1.4.2', 'Change\n\n[version:1.5.0]'), '"1.4.2"')).toBe('1.5.0');
    });

    it('fails, with nothing published, when npm cannot say which versions it lists, and reads a package npm never had as listing none', () => {
        expect(refused(after('v1.4.2', 'Change'), 'down')).toContain('npm did not say which versions');
        expect(released(after('v1.4.2', 'Change'), '404')).toBe('1.4.3');
    });
});

describe('[bump:none]', () => {
    it('on HEAD releases nothing: no version, no notes, no publish', () => {
        expect(releasesNothing(after('v1.4.2', 'Docs\n\n[bump:none]'))).toContain('HEAD carries [bump:none]');
    });

    it('on an earlier commit withholds nothing, and [bump:minor] on another decides', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.4.2');
        repo.commit('Work in progress\n\n[bump:none] [skip changelog]');
        repo.commit('Feature\n\n[bump:minor]');
        repo.commit('Merge');
        expect(released(repo)).toBe('1.5.0');
    });
});

describe('the first release', () => {
    it('fails with no marker, or a bump, in a repository with no version tag', () => {
        const repo = new Repo();
        repo.commit('First');
        expect(refused(repo)).toContain('This repository has no version tag, so its first release is named, never computed');
        repo.commit('Second\n\n[bump:minor]');
        expect(refused(repo)).toContain('This repository has no version tag');
    });

    it('releases [version:0.1.0] on HEAD with the subjects of the newest 15 commits', () => {
        const repo = new Repo();
        for (let i = 1; i <= 19; i++) repo.commit(`Change ${i}`);
        repo.commit('Change 20\n\n[version:0.1.0]');
        const r = plan(repo);
        expect(r.outputs).toMatchObject({ release: 'true', version: '0.1.0', tag: 'v0.1.0', publish: 'true' });
        expect(r.notes).toBe(Array.from({ length: 15 }, (_, i) => `- Change ${20 - i}`).join('\n') + '\n');
    });

    it('needs the version on HEAD: one on an earlier commit does not name it', () => {
        const repo = new Repo();
        repo.commit('Name it early\n\n[version:0.1.0]');
        repo.commit('And go on');
        expect(refused(repo)).toContain('This repository has no version tag');
    });
});

describe('a merge a later release already holds', () => {
    it('releases and posts nothing, green, when the last version is on a commit that descends from HEAD', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        const older = repo.commit('First merge\n\n[bump:minor]');
        repo.commit('Second merge');
        repo.tag('v1.1.0');
        repo.checkout(older);
        expect(releasesNothing(repo)).toContain('v1.1.0');
    });

    it('fails when that commit neither descends from HEAD nor is reached from it', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.checkout('side', true);
        repo.commit('Elsewhere');
        repo.checkout('main');
        repo.commit('On main');
        repo.tag('v1.0.1');
        repo.checkout('side');
        expect(refused(repo)).toContain('older than the last release');
    });

    it('releases nothing, green, whatever its markers say, when a re-run reads one that failed its own run', () => {
        for (const markers of ['[bump:minro]', '[version:1.2.0]\n[version:1.3.0]', '[Bump:Minor]']) {
            const repo = new Repo();
            repo.commit('Released');
            repo.tag('v1.0.0');
            const failed = repo.commit(`First merge\n\n${markers}`);
            repo.commit('Second merge\n\n[version:1.1.0]');
            repo.tag('v1.1.0');
            repo.checkout(failed);
            expect(releasesNothing(repo), markers).toContain('v1.1.0');
        }
    });
});

describe('a HEAD that already carries its tag', () => {
    function tagged(): Repo {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.commit('Fix');
        repo.commit('Merge the fix\n\n[bump:minor]');
        repo.tag('v1.0.1');
        return repo;
    }

    it('is released as that version whatever its markers say, published when npm does not list it', () => {
        const r = plan(tagged(), { versions: '["1.0.0"]' });
        expect(r.outputs).toMatchObject({ release: 'true', version: '1.0.1', tag: 'v1.0.1', publish: 'true', notify: 'true' });
    });

    it('publishes nothing on a re-run once npm lists it, and still releases and announces', () => {
        const r = plan(tagged(), { versions: '["1.0.0","1.0.1"]' });
        expect(r.code).toBe(0);
        expect(r.outputs).toMatchObject({ release: 'true', version: '1.0.1', publish: 'false', notify: 'true' });
        expect(r.notes).toBe('- Merge the fix\n- Fix\n');
    });

    it('control: the same history without the tag fails before its publish when npm lists the version', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.commit('Fix');
        expect(refused(repo, '["1.0.0","1.0.1"]')).toContain('1.0.1 is not higher than 1.0.1, which npm lists');
    });
});

describe('the release notes', () => {
    it("are HEAD's body without its directive lines when HEAD carries [deploy_summary], with no carriage return left", () => {
        const description = '## What changed\r\n\r\n- One thing\r\n- Another `$(thing)`\r\n\r\n[bump:minor] [deploy_summary]\r\n';
        const r = plan(after('v1.0.0', `Merge pull request #7 from langsys/feature\r\n\r\n${description}`));
        expect(r.outputs.version).toBe('1.1.0');
        expect(r.notes).toBe('## What changed\n\n- One thing\n- Another `$(thing)`\n');
    });

    it('fail the run before anything is published when their body is over the 125,000 characters GitHub allows a release', () => {
        // The notes file holds the notes and a final newline.
        const description = (length: number) => `Merge\n\n${'x'.repeat(length - 1)}\n\n[deploy_summary]`;
        expect(plan(after('v1.0.0', description(125_000))).notes).toHaveLength(125_000);
        expect(refused(after('v1.0.0', description(125_001)))).toContain('The release notes are 125001 characters, over the 125000 GitHub allows a release');
        const rerun = after('v1.0.0', description(125_001));
        rerun.tag('v1.0.1');
        expect(refused(rerun)).toContain('over the 125000 GitHub allows a release');
    });

    it('are the commit subjects when [deploy_summary] leaves nothing but markers', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.commit('The change');
        repo.commit('Merge\n\n[deploy_summary]');
        expect(plan(repo).notes).toBe('- Merge\n- The change\n');
    });

    it('are otherwise the subjects since the last version, newest first, without merges, release subjects or [skip changelog] on a directive line', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.checkout('feature', true);
        repo.commit('First change');
        repo.commit('Mention [skip changelog] in a sentence, which keeps it');
        repo.commit('Tidy the tests\n\n[skip changelog]');
        repo.commit('Release v1.0.1');
        repo.commit('[bump:minor] the next one');
        repo.commit('Last change');
        repo.checkout('main');
        repo.merge('feature', 'Merge pull request #8 from langsys/feature\n\nThe description.');
        const r = plan(repo);
        expect(r.outputs.version).toBe('1.0.1');
        expect(r.notes).toBe('- Last change\n- Mention [skip changelog] in a sentence, which keeps it\n- First change\n');
    });

    it('print between ::stop-commands:: and its end token, so a line starting :: runs no command', () => {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.commit('Merge\n\n::error::x\n\n[deploy_summary]');
        const lines = plan(repo).stdout.split('\n');
        const stop = lines.findIndex((l) => l.startsWith('::stop-commands::'));
        const token = lines[stop].slice('::stop-commands::'.length);
        expect(token).toMatch(/^[0-9a-f]{32}$/);
        expect(lines.indexOf('::error::x')).toBeGreaterThan(stop);
        expect(lines.indexOf(`::${token}::`)).toBeGreaterThan(lines.indexOf('::error::x'));
    });

    it('reach the workflow only as a file: no output carries them', () => {
        const r = plan(after('v1.0.0', 'Merge\n\nNotes here.\n\n[deploy_summary]'));
        expect(Object.keys(r.outputs).sort()).toEqual(['notes_file', 'notify', 'publish', 'release', 'tag', 'version']);
        expect(JSON.stringify(r.outputs)).not.toContain('Notes here');
        expect(readFileSync(r.outputs.notes_file, 'utf8')).toBe('Notes here.\n');
    });
});

describe('the announcement', () => {
    it('is silenced by [skip notification] on HEAD, unless [notify] is beside it, and never by an earlier commit', () => {
        expect(plan(after('v1.0.0', 'Merge\n\n[skip notification]')).outputs.notify).toBe('false');
        expect(plan(after('v1.0.0', 'Merge\n\n[skip notification] [notify]')).outputs.notify).toBe('true');
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.commit('Quiet work\n\n[skip notification]');
        repo.commit('Merge');
        expect(plan(repo).outputs.notify).toBe('true');
    });
});

describe('until a release on merge is tagged', () => {
    const HELD = 'v1.0.0, the last version, was not released on a merge';

    /**
     * main at v1.0.0, released by a workflow that ran on `release: published`, and a branch whose
     * first commit adds release on merge.
     */
    function adopting(): Repo {
        const repo = new Repo({ withPlan: false });
        repo.commit('Released by hand', { '.github/workflows/publish.yml': 'on:\n  release:\n    types: [published]\n' });
        repo.tag('v1.0.0');
        repo.checkout('release-on-merge', true);
        repo.commit('Release on every merge to main', { [PLAN_SCRIPT]: '// plan\n' });
        repo.commit('Post each release');
        return repo;
    }

    function merged(message: string, repo = adopting(), branch = 'release-on-merge'): Repo {
        repo.checkout('main');
        repo.merge(branch, message);
        return repo;
    }

    /** A pull request's merge into main after the ones before it. */
    function mergedNext(repo: Repo, name: string, message: string): Repo {
        repo.checkout(name, true);
        repo.commit(`Work on ${name}`);
        return merged(message, repo, name);
    }

    it('fails the push that adds it carrying neither [bump:none] nor [version:X.Y.Z], though v1.0.0 holds a publish.yml', () => {
        expect(refused(merged('Merge pull request #9\n\nRelease on merge.'))).toContain(HELD);
        expect(refused(merged('Merge pull request #9\n\n[bump:minor]'))).toContain(HELD);
    });

    it('releases [version:2.0.0] after v1.0.0, and merges without releasing with [bump:none]', () => {
        expect(released(merged('Merge pull request #9\n\n[version:2.0.0]'))).toBe('2.0.0');
        releasesNothing(merged('Merge pull request #9\n\n[bump:none]'));
    });

    it('holds a direct push of several commits whose first adds it', () => {
        const repo = adopting();
        expect(refused(repo)).toContain(HELD);
        repo.commit('Name the version\n\n[version:2.0.0]');
        expect(released(repo)).toBe('2.0.0');
    });

    it('needs the version on HEAD itself: one on a commit of the branch does not count', () => {
        const repo = adopting();
        repo.commit('Name it early\n\n[version:2.0.0]');
        repo.commit('And go on');
        expect(refused(merged('Merge pull request #9', repo))).toContain(HELD);
    });

    it('holds every merge after an adoption held with [bump:none], or whose own run failed, until one names its version', () => {
        const held = merged('Merge pull request #9\n\n[bump:none]');
        expect(refused(mergedNext(held, 'feature', 'Merge pull request #10\n\n[bump:minor]'))).toContain(HELD);

        // The adoption named 2.0.0, its run failed before the tag, and the next merge bumps.
        const failed = merged('Merge pull request #9\n\n[version:2.0.0]');
        expect(refused(mergedNext(failed, 'feature', 'Merge pull request #10\n\n[bump:minor]'))).toContain(HELD);
        expect(released(mergedNext(failed, 'another', 'Merge pull request #11\n\n[version:2.0.0]'))).toBe('2.0.0');
    });

    it('ends with the first release on merge: the push after it is versioned by its markers', () => {
        const repo = merged('Merge pull request #9\n\n[version:2.0.0]');
        expect(released(repo)).toBe('2.0.0');
        repo.tag('v2.0.0');
        expect(released(mergedNext(repo, 'feature', 'Merge pull request #10'))).toBe('2.0.1');
    });

    it('control: a version tagged on a commit holding the script releases a computed version', () => {
        expect(released(after('v1.0.0', 'Change'))).toBe('1.0.1');
    });
});

describe('a dry run', () => {
    /** GitHub's trial merge of a pull request's branch into main, checked out detached, as on a pull_request run. */
    function pullRequest(title: string, body: string | null): { repo: Repo; env: Env } {
        const repo = new Repo();
        repo.commit('Released');
        repo.tag('v1.0.0');
        repo.checkout('feature', true);
        repo.commit('Add the thing');
        repo.commit('Test the thing');
        repo.checkout('main');
        const trial = repo.merge('feature', 'Merge 1234abc into 5678def');
        repo.checkout(trial);
        const event = join(tempDir('release-plan-event-'), 'event.json');
        writeFileSync(event, JSON.stringify({ pull_request: { title, body } }));
        return { repo, env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event } };
    }

    it("reads the pull request's description as the merge's message and prints the version and notes, writing no output", () => {
        const { repo, env } = pullRequest('Add the thing', 'It does this.\r\n\r\n[bump:minor] [deploy_summary]');
        const r = plan(repo, { args: ['--dry-run'], env });
        expect(r.code, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain('This would release 1.1.0 as v1.1.0.');
        expect(r.stdout).toContain('\nIt does this.\n');
        expect(r.outputs).toEqual({});
        expect(r.notes).toBeUndefined();
    });

    it('lists the branch subjects for a description with no [deploy_summary], or none at all', () => {
        const { repo, env } = pullRequest('Add the thing', null);
        const r = plan(repo, { args: ['--dry-run'], env });
        expect(r.stdout).toContain('This would release 1.0.1 as v1.0.1.');
        expect(r.stdout).toContain('- Test the thing\n- Add the thing\n');
    });

    it('fails on a marker that would fail the release, so it shows before the merge', () => {
        const { repo, env } = pullRequest('Add the thing', 'It does this.\n\n[bump:minro]');
        const r = plan(repo, { args: ['--dry-run'], env });
        expect(r.code).toBe(1);
        expect(r.stdout).toContain("::error::[bump:minro], in HEAD's message, is no version marker");
    });

    it('fails while main waits for its first release on merge, until the description names the version or holds', () => {
        const repo = new Repo({ withPlan: false });
        repo.commit('Released by hand');
        repo.tag('v1.0.0');
        repo.checkout('feature', true);
        repo.commit('Release on every merge to main', { [PLAN_SCRIPT]: '// plan\n' });
        repo.checkout('main');
        repo.checkout(repo.merge('feature', 'Merge 1234abc into 5678def'));
        const dry = (body: string) => {
            const event = join(tempDir('release-plan-event-'), 'event.json');
            writeFileSync(event, JSON.stringify({ pull_request: { title: 'Release on merge', body } }));
            return plan(repo, { args: ['--dry-run'], env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event } });
        };
        const plain = dry('It releases every merge.');
        expect(plain.code).toBe(1);
        expect(plain.stdout).toContain('::error::v1.0.0, the last version, was not released on a merge');
        expect(dry('It releases every merge.\n\n[bump:none]').stdout).toContain('This releases nothing. HEAD carries [bump:none]');
        expect(dry('It releases every merge.\n\n[version:2.0.0]').stdout).toContain('This would release 2.0.0 as v2.0.0.');
    });

    it('says when the merge releases nothing', () => {
        const { repo, env } = pullRequest('Docs', 'Only docs.\n\n[bump:none]');
        const r = plan(repo, { args: ['--dry-run'], env });
        expect(r.code).toBe(0);
        expect(r.stdout).toContain('This releases nothing. HEAD carries [bump:none]');
    });
});

describe('--withheld, for the failure notice', () => {
    /** What the plan prints and how it exits, run from `script`, the checkout's by default. */
    function withheld(repo: Repo, script = PLAN): { code: number | null; stdout: string } {
        const r = spawnSync('node', [script, '--withheld'], { cwd: repo.dir, encoding: 'utf8' });
        return { code: r.status, stdout: r.stdout };
    }
    const WITHHELD = { code: 0, stdout: 'withheld\n' };
    const RELEASES = { code: 1, stdout: '' };

    it('says withheld for a HEAD carrying [bump:none], which releases nothing, and nothing for every other HEAD', () => {
        expect(withheld(after('v1.0.0', 'Docs\n\n[bump:none] [skip notification]'))).toEqual(WITHHELD);
        expect(withheld(after('v1.0.0', 'Change'))).toEqual(RELEASES);
        expect(withheld(after('v1.0.0', 'Change\n\n[version:2.0.0] [bump:none]'))).toEqual(RELEASES);
        expect(withheld(after('v1.0.0', 'Change\n\n[bump:none] [bump:minro]'))).toEqual(RELEASES);
        const tagged = after('v1.0.0', 'Docs\n\n[bump:none]');
        tagged.tag('v1.0.1');
        expect(withheld(tagged)).toEqual(RELEASES);
    });

    it('runs from a path through a symlink, as a checkout under macOS\'s temporary folders is reached', () => {
        const link = join(tempDir('release-plan-link-'), '_dev_');
        symlinkSync(join(ROOT, '_dev_'), link);
        const script = join(link, 'release-plan.mjs');
        expect(withheld(after('v1.0.0', 'Change'), script)).toEqual(RELEASES);
        expect(withheld(after('v1.0.0', 'Docs\n\n[bump:none]'), script)).toEqual(WITHHELD);
    });
});

describe('control: markers read anywhere', () => {
    it('would take the words in a sentence for a bump, which the sentence vector rejects', () => {
        const sentence = 'Add a thing\n\nThis would be [bump:minor] if it were bigger.';
        const anywhere = (message: string) => message.split('\r').join('').split('\n');
        expect(decide(sentence, []).kind).toBe('patch');
        expect(decide(sentence, [], anywhere).kind).toBe('minor');
        expect(directiveLines(sentence)).toEqual([]);
    });
});

// ---------------------------------------------------------------------------------------------
// The workflows.

interface Step {
    name?: string;
    uses?: string;
    with?: Record<string, unknown>;
    run?: string;
    if?: string;
    env?: Record<string, string>;
    id?: string;
    'continue-on-error'?: boolean;
}

interface Job {
    name?: string;
    if?: string;
    needs?: string | string[];
    uses?: string;
    steps?: Step[];
    concurrency?: unknown;
    environment?: string;
    permissions?: Record<string, string>;
    outputs?: Record<string, string>;
    'timeout-minutes'?: number;
}

const WORKFLOWS = join(ROOT, '.github/workflows');
const workflowText = (file: string) => readFileSync(join(WORKFLOWS, file), 'utf8');
const workflow = (file: string) => parseYaml(workflowText(file));
const publish = workflow('publish.yml');
const jobs: Record<string, Job> = publish.jobs;
const releaseSteps = jobs.release.steps!;
const stepIndex = (test: (s: Step) => boolean) => releaseSteps.findIndex(test);

function needsOf(job: Job): string[] {
    return job.needs === undefined ? [] : Array.isArray(job.needs) ? job.needs : [job.needs];
}

/**
 * A step's `run` as a runner runs it, in `cwd`, with the stand-ins first on PATH: under `bash -e`,
 * the shell a runner gives a step that names none, so a failure inside a pipeline does not stop it.
 */
function runStep(step: Step, cwd: string, env: Env, standin: string) {
    const full: Record<string, string> = { PATH: `${join(standin, 'bin')}:${process.env.PATH}`, HOME: process.env.HOME ?? cwd, STANDIN_DIR: standin };
    for (const [k, v] of Object.entries(env)) if (v !== undefined) full[k] = v;
    return spawnSync('bash', ['-e', '-c', step.run!], { cwd, env: full, encoding: 'utf8' });
}

describe('the steps run here as a runner runs them', () => {
    it('in its default shell: no step of any workflow names a shell, and runStep, like the runner, goes on past a failure inside a pipeline', () => {
        for (const file of readdirSync(WORKFLOWS)) {
            for (const [name, job] of Object.entries(workflow(file).jobs as Record<string, Job>)) {
                for (const step of job.steps ?? []) expect(step, `${file} ${name}`).not.toHaveProperty('shell');
            }
        }
        const r = runStep({ run: 'false | true\necho after' }, tempDir('release-plan-shell-'), {}, standins());
        expect(r.status).toBe(0);
        expect(r.stdout).toBe('after\n');
        expect(runStep({ run: 'false\necho after' }, tempDir('release-plan-shell-'), {}, standins()).status).toBe(1);
    });
});

describe('publish.yml', () => {
    it('runs on a push to main, runs dry runs on a pull request to main, edits included, and by hand', () => {
        expect(publish.on.push).toEqual({ branches: ['main'] });
        expect(publish.on.pull_request).toEqual({ branches: ['main'], types: ['opened', 'synchronize', 'reopened', 'edited'] });
        expect(publish.on).toHaveProperty('workflow_dispatch');
        expect(jobs['dry-run'].if).toBe("github.event_name != 'push'");
        expect(jobs['dry-run'].steps!.some((s) => s.run === 'node _dev_/release-plan.mjs --dry-run')).toBe(true);
    });

    it('releases nothing on a manual run or a pull request: every job that releases or posts runs only on a push', () => {
        expect(jobs.tests.if).toBe("github.event_name == 'push'");
        expect(jobs.release.if).toBe("github.event_name == 'push'");
        expect(jobs['failure-notice'].if).toBe("failure() && github.event_name == 'push'");
    });

    it('checks out the whole history and every tag in every job that reads tags', () => {
        for (const name of ['release', 'failure-notice', 'dry-run']) {
            const checkout = jobs[name].steps!.find((s) => s.uses?.startsWith('actions/checkout@'));
            expect(checkout?.with?.['fetch-depth'], name).toBe(0);
        }
    });

    it('runs the tests by calling ci.yml, which the release job needs, and ci.yml does not also run on a push to main', () => {
        expect(jobs.tests.uses).toBe('./.github/workflows/ci.yml');
        expect(needsOf(jobs.release)).toEqual(['tests']);
        const ci = workflow('ci.yml');
        expect(ci.on).toHaveProperty('workflow_call');
        expect(ci.on).toHaveProperty('pull_request');
        expect(ci.on.push).toBeUndefined();
    });

    it('queues every push run whole, its tests included, in one group, never cancelled, and gives every other run a group of its own', () => {
        expect(Object.keys(publish.concurrency).sort()).toEqual(['group', 'queue']);
        expect(publish.concurrency.queue).toBe('max');
        expect(workflowText('publish.yml')).not.toContain('cancel-in-progress');
        for (const [name, job] of Object.entries(jobs)) expect(job.concurrency, name).toBeUndefined();
        expect(workflow('ci.yml').concurrency).toBeUndefined();

        // The group each run joins, from the expression as GitHub reads it.
        const form = /^\$\{\{ github\.event_name == '([a-z_]+)' && '([a-z-]+)' \|\| github\.run_id \}\}$/;
        const parts = String(publish.concurrency.group).match(form);
        expect(parts, publish.concurrency.group).not.toBeNull();
        const groupOf = (event: string, runId: string) => (event === parts![1] ? parts![2] : runId);
        expect(groupOf('push', '101')).toBe(groupOf('push', '102'));
        expect(new Set([groupOf('push', '101'), groupOf('pull_request', '103'), groupOf('pull_request', '104'), groupOf('workflow_dispatch', '105')]).size).toBe(4);
    });

    it('publishes in the release job, from the environment npm trusts, before the tag and the release, and announces after both', () => {
        expect(jobs.release.environment).toBe('npm-publish');
        expect(jobs.release.permissions).toEqual({ contents: 'write', 'id-token': 'write' });
        const plan = stepIndex((s) => s.run === 'node _dev_/release-plan.mjs');
        const published = stepIndex((s) => /^npm publish\b/.test(s.run ?? ''));
        const tagged = stepIndex((s) => (s.run ?? '').includes('gh release create'));
        const announced = stepIndex((s) => (s.run ?? '').includes('_dev_/announce-release.sh --release'));
        expect(plan).toBe(2);
        expect(releaseSteps[plan].id).toBe('plan');
        expect(published).toBeGreaterThan(plan);
        expect(tagged).toBeGreaterThan(published);
        expect(announced).toBeGreaterThan(tagged);
        expect(releaseSteps[tagged].run).toContain('--target "$GITHUB_SHA"');
    });

    it('keeps no git credentials in a job whose token can write, and installs npm 11 from 11.5.1, never whatever is latest', () => {
        const writers = Object.entries(jobs).filter(([, job]) => Object.values(job.permissions ?? {}).includes('write') && job.steps);
        expect(writers.map(([name]) => name)).toEqual(['release']);
        for (const [name, job] of writers) {
            const checkouts = job.steps!.filter((s) => s.uses?.startsWith('actions/checkout@'));
            expect(checkouts.length, name).toBeGreaterThan(0);
            for (const checkout of checkouts) expect(checkout.with?.['persist-credentials'], name).toBe(false);
        }
        const install = releaseSteps.find((s) => s.name === 'Install');
        expect(install?.run).toContain('npm install -g npm@^11.5.1\n');
        expect(workflowText('publish.yml')).not.toContain('npm@latest');
    });

    it('skips a version npm lists only through the plan, which says so only for a HEAD that carries its tag', () => {
        const published = releaseSteps[stepIndex((s) => /^npm publish\b/.test(s.run ?? ''))];
        expect(published.if).toBe("steps.plan.outputs.publish == 'true'");
        for (const step of releaseSteps.slice(3)) {
            expect(step.if, step.name).toMatch(/^steps\.plan\.outputs\.(publish|release) == 'true'/);
        }
    });

    it('gives the notes to gh release create as a file, and no expression holding a message reaches an env, a run or an output', () => {
        const tagged = releaseSteps[stepIndex((s) => (s.run ?? '').includes('gh release create'))];
        expect(tagged.run).toContain('--notes-file "$NOTES_FILE"');
        expect(tagged.env!.NOTES_FILE).toBe('${{ steps.plan.outputs.notes_file }}');
        for (const file of readdirSync(WORKFLOWS)) {
            const text = workflowText(file);
            for (const banned of ['github.event.head_commit', 'github.event.commits', 'github.event.pull_request.body', 'github.event.release.body', 'github.event.pull_request.title']) {
                expect(text, `${file}: ${banned}`).not.toContain(banned);
            }
        }
        expect(jobs.release.outputs).toEqual({ version: '${{ steps.plan.outputs.version }}' });
    });

    it('is the only workflow that publishes, and none runs on a published release or a tag push', () => {
        for (const file of readdirSync(WORKFLOWS)) {
            const on = workflow(file).on;
            expect(on, file).not.toHaveProperty('release');
            expect(on.push?.tags, file).toBeUndefined();
            if (file !== 'publish.yml') expect(workflowText(file), file).not.toMatch(/npm publish/);
        }
    });

    it('makes the GitHub release only when the tag has none, from the notes file, on HEAD', () => {
        const step = releaseSteps[stepIndex((s) => (s.run ?? '').includes('gh release create'))];
        const notes = join(tempDir('release-plan-notes-'), 'notes.md');
        writeFileSync(notes, '- A change\n');
        const env = { GH_TOKEN: 'github-token', TAG: 'v1.2.3', NOTES_FILE: notes, GITHUB_SHA: 'abc123' };

        const missing = standins();
        expect(runStep(step, ROOT, env, missing).status).toBe(0);
        expect(readFileSync(join(missing, 'gh.log'), 'utf8')).toContain(`release create v1.2.3 --target abc123 --title v1.2.3 --notes-file ${notes}`);
        expect(readFileSync(join(missing, 'created-notes'), 'utf8')).toBe('- A change\n');

        const made = standins();
        writeFileSync(join(made, 'release-v1.2.3'), '');
        const rerun = runStep(step, ROOT, env, made);
        expect(rerun.status).toBe(0);
        expect(rerun.stdout).toContain('v1.2.3 already has its GitHub release.');
        expect(readFileSync(join(made, 'gh.log'), 'utf8')).not.toContain('release create');
    });

    it("writes the version into package.json and the skill's frontmatter, and refuses a skill that does not hold 0.0.0", () => {
        const step = releaseSteps[stepIndex((s) => (s.run ?? '').includes('npm pkg set'))];
        expect(step.env).toEqual({ VERSION: '${{ steps.plan.outputs.version }}' });
        const tree = tempDir('release-plan-tree-');
        mkdirSync(join(tree, 'skill'));
        copyFileSync(join(ROOT, 'package.json'), join(tree, 'package.json'));
        copyFileSync(join(ROOT, 'skill/SKILL.md'), join(tree, 'skill/SKILL.md'));
        const standin = tempDir('release-plan-path-');
        mkdirSync(join(standin, 'bin'));

        const r = runStep(step, tree, { VERSION: '1.2.3' }, standin);
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8')).version).toBe('1.2.3');
        expect(readFileSync(join(tree, 'skill/SKILL.md'), 'utf8')).toMatch(/^ {2}version: 1\.2\.3$/m);
        expect(readdirSync(join(tree, 'skill'))).toEqual(['SKILL.md']);

        const again = runStep(step, tree, { VERSION: '1.2.4' }, standin);
        expect(again.status).toBe(1);
        expect(again.stdout).toContain("::error::skill/SKILL.md's frontmatter version is not 0.0.0");
    });

    it('main names no released version: package.json, its lockfile and the skill hold 0.0.0', () => {
        expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version).toBe('0.0.0');
        const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
        expect([lock.version, lock.packages[''].version]).toEqual(['0.0.0', '0.0.0']);
        expect(readFileSync(join(ROOT, 'skill/SKILL.md'), 'utf8')).toMatch(/^ {2}version: 0\.0\.0$/m);
    });
});
