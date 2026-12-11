#!/usr/bin/env node
/**
 * The version, summary and notification of this package's release on a merge to main (SDK spec
 * REL-2), read from git with the markers of the Langsys API's deploy (deploy-server.sh in langsys,
 * Steps 2, 18 and 19), so a merge here is marked as one in langsys is.
 *
 *   node _dev_/release-plan.mjs              the release run on a push to main: HEAD as merged
 *   node _dev_/release-plan.mjs --dry-run    what a merge would release, publishing nothing: on a
 *                                            pull request its title and description, read from the
 *                                            event file, stand for the merge's; on a manual run,
 *                                            HEAD's own
 *   node _dev_/release-plan.mjs --withheld   prints `withheld` when HEAD releases nothing
 *                                            ([bump:none]), and nothing when it releases or fails,
 *                                            for the failure notice
 *
 * A release run writes `release`, `version`, `tag`, `publish`, `notify` and `notes_file` to
 * $GITHUB_OUTPUT, and the summary to `notes.md` in $RELEASE_DIR ($RUNNER_TEMP/release by default).
 * No output carries the summary itself. A run that cannot release fails with an ::error:: before
 * anything is published.
 *
 * A commit is read as its subject, the lines before its first blank line, read as written, and
 * its text, what follows. GitHub writes a merge commit's body from the pull request's description
 * wrapped at 72 columns, which breaks long lines and can leave a marker named in a sentence alone
 * on a line, so a commit whose body holds a directive line is looked up on GitHub
 * (`gh api repos/<owner>/<repo>/commits/<sha>/pulls`): when a merged pull request's
 * `merge_commit_sha` is the commit, and its description equals the body once every space, tab,
 * carriage return and line feed is removed, the text is the description, and a line of it is a
 * directive line only when the body holds the same line. A description edited after the merge
 * fails the run on HEAD, and leaves an earlier commit read as its body. Any other commit's text is
 * its body: one whose body holds no directive line gives the same markers either way, and its
 * notes are never read. A lookup that fails fails the run before anything is published.
 *
 * Markers count only on a directive line, a line of nothing but `[…]` markers and whitespace, read
 * with carriage returns removed, one inside a fenced code block too. HEAD's directive lines
 * decide; only when they hold no version marker do those of every commit since the last version
 * tag, with `[bump:none]` taken out. Among the markers read, `[version:X.Y.Z]` decides first, then
 * `[bump:none]`, `[bump:major]`, `[bump:minor]` and `[bump:patch]`; with none, a patch. Any other
 * `[version:…]` or `[bump:…]` on a line read for the version fails the run, since every version
 * is a plain X.Y.Z with no leading zero, and so do two different `[version:X.Y.Z]` among the lines
 * read.
 *
 * The last version is the highest vX.Y.Z tag in the repository. The new one must be higher than it
 * and than every version npm lists. A HEAD that carries a version tag is released as that version
 * whatever its markers say, so its run can be re-run: it publishes only when npm does not list the
 * version, and fails when npm lists a higher one. When the last version's tag is on a commit HEAD
 * does not reach, a later merge was released first: if that commit descends from HEAD, HEAD's
 * changes went out in it and the run releases nothing, whatever HEAD's markers say; otherwise it
 * fails. Until the last version is tagged on a commit holding this script, which is until the
 * first release on merge (and in a repository with no version tag), main may hold changes past it
 * that a computed version would misname, so every push's HEAD carries `[version:X.Y.Z]`, which
 * releases that version, or `[bump:none]`, which merges without releasing.
 *
 * The summary is HEAD's text without its directive lines when HEAD carries `[deploy_summary]`,
 * which for a merge is the pull request's description as it was written, and otherwise, or when
 * that leaves nothing, the subjects of the commits since the version before this one, newest
 * first, without merge commits, subjects starting `Release v`, `[bump:` or `[version:`, and
 * commits with `[skip changelog]` on a directive line: a `- <subject>` list of at most 15.
 * `[skip notification]` on HEAD, without `[notify]`, silences the announcement.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This script's path in the repository: a version tagged on a commit without it was not released on a merge. */
export const PLAN_SCRIPT = '_dev_/release-plan.mjs';

const DIRECTIVE_LINE = /^[ \t\v\f]*(\[[^[\]\n]+\][ \t\v\f]*)+$/;
const MARKER = /\[[^[\]\n]+\]/g;
const NUMBER = '(?:0|[1-9][0-9]*)';
const PLAIN_VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}$`);
const VERSION_TAG = new RegExp(`^v(${NUMBER}\\.${NUMBER}\\.${NUMBER})$`);
const VERSION_MARKER = new RegExp(`^\\[version:(${NUMBER}\\.${NUMBER}\\.${NUMBER})\\]$`);
const BUMP_MARKER = /^\[bump:(major|minor|patch|none)\]$/;
const SKIPPED_SUBJECT = /^(Release v|\[bump:|\[version:)/;
const SUMMARY_SUBJECTS = 15;

/** GitHub wraps a merge commit's body at this many columns, so a longer directive line never reaches it whole. */
const WRAP_COLUMNS = 72;

/** A run that cannot release: the message says why and what to do. */
export class ReleaseError extends Error {}

/** The lines of a text made of nothing but `[…]` markers and whitespace. */
export function directiveLines(text) {
    return text.split('\r').join('').split('\n').filter((line) => DIRECTIVE_LINE.test(line));
}

/** Every marker on the lines, in order. */
export function markersOn(lines) {
    return lines.flatMap((line) => line.match(MARKER) ?? []);
}

/**
 * Whether a marker is meant as a version marker: `version:` or `bump:` in any letter case and with
 * any spaces inside its brackets, so `[Bump:Minor]` fails as a misspelt one instead of reading as
 * no marker and releasing a patch.
 */
function namesAVersion(marker) {
    return /^(?:version|bump):/.test(marker.slice(1, -1).replace(/\s+/g, '').toLowerCase());
}

/**
 * What the version markers on the lines decide: `{ kind: 'version', version }`, `{ kind: 'none' |
 * 'major' | 'minor' | 'patch' }`, or null when they hold none. Throws on a marker that names a
 * version or a bump and is neither.
 */
function versionMarkersOn(lines, where) {
    const markers = markersOn(lines).filter(namesAVersion);
    const wrong = markers.filter((marker) => !VERSION_MARKER.test(marker) && !BUMP_MARKER.test(marker));
    if (wrong.length > 0) {
        throw new ReleaseError(
            `${wrong.join(' ')}, in ${where}, ${wrong.length > 1 ? 'are' : 'is'} no version marker. The version markers are [version:X.Y.Z] ` +
                '(three numbers, none starting with 0 unless it is 0, and no pre-release), [bump:major], [bump:minor], [bump:patch] and [bump:none].'
        );
    }
    const versions = [...new Set(markers.map((marker) => VERSION_MARKER.exec(marker)?.[1]).filter(Boolean))];
    if (versions.length > 1) {
        throw new ReleaseError(
            `${versions.map((v) => `[version:${v}]`).join(' and ')}, in ${where}, name different versions. ` +
                "A [version:X.Y.Z] on the last line of the description settles it, since HEAD's markers are then the only ones read."
        );
    }
    if (versions.length === 1) return { kind: 'version', version: versions[0] };
    for (const kind of ['none', 'major', 'minor', 'patch']) {
        if (markers.includes(`[bump:${kind}]`)) return { kind };
    }
    return null;
}

/**
 * The release HEAD's directive lines and the commits since the last version tag ask for.
 * `commits` are `{ subject, read: { lines } }`, newest first, and may include HEAD; a commit's
 * lines are read only when HEAD's hold no version marker.
 */
export function decide(headLines, commits) {
    const head = versionMarkersOn(headLines, "HEAD's message");
    if (head) return { ...head, from: 'HEAD' };
    const lines = [];
    for (const commit of commits) {
        const own = commit.read.lines.map((line) => line.split('[bump:none]').join(''));
        versionMarkersOn(own, `the commit "${commit.subject}"`);
        lines.push(...own);
    }
    const range = versionMarkersOn(lines, 'the commits since the last version tag');
    return range ? { ...range, from: 'the commits since the last version tag' } : { kind: 'patch', from: 'no marker' };
}

/** Whether HEAD's directive lines silence the announcement. */
export function notifies(headLines) {
    const markers = markersOn(headLines);
    return !markers.includes('[skip notification]') || markers.includes('[notify]');
}

/**
 * A message as git holds it, carriage returns removed: its subject, the lines before its first
 * blank line, and its body, what follows that blank line.
 */
export function messageParts(message) {
    const text = message.split('\r').join('').replace(/^\n+/, '');
    const blank = /\n[ \t]*\n/.exec(text);
    return blank ? { subject: text.slice(0, blank.index), body: text.slice(blank.index + blank[0].length) } : { subject: text, body: '' };
}

/** A text with every space, tab, carriage return and line feed removed: the only characters GitHub's wrap changes. */
function squeezed(text) {
    return text.replace(/[ \t\r\n]/g, '');
}

/** The text without the lines `counts` says are its directive lines. */
function without(text, counts) {
    return text
        .split('\n')
        .filter((line) => !(DIRECTIVE_LINE.test(line) && counts(line)))
        .join('\n');
}

/**
 * How the run reads a commit: `{ lines, prose, from }`, its directive lines (its subject's, as
 * written, then its text's), its text without them, and where the text came from. `lookup(hash)`
 * gives the pull requests GitHub lists for the commit, and is called only for a commit whose body
 * holds a directive line; null reads every commit as its body. Throws when HEAD's pull request's
 * description was changed after the merge.
 */
export function readCommit({ hash, message }, lookup, { head = false } = {}) {
    const { subject, body } = messageParts(message);
    const subjectLines = directiveLines(subject);
    const asBody = { lines: [...subjectLines, ...directiveLines(body)], prose: without(body, () => true), from: 'its body' };
    if (asBody.lines.length === subjectLines.length || lookup === null) return asBody;

    const merged = lookup(hash).find((pull) => pull?.merge_commit_sha === hash && pull.merged_at);
    if (!merged) return asBody;
    const description = String(merged.body ?? '').split('\r').join('');
    if (squeezed(description) !== squeezed(body)) {
        if (!head) return asBody;
        throw new ReleaseError(
            `The description of pull request #${merged.number}, which HEAD merged, was changed after the merge, so neither it nor the merge commit, ` +
                'which holds it wrapped, is the text that was merged. Put the description back as it was merged, then re-run this run.'
        );
    }
    const held = new Set(body.split('\n').map((line) => line.trim()));
    const counts = (line) => held.has(line.trim());
    return {
        lines: [...subjectLines, ...directiveLines(description).filter(counts)],
        prose: without(description, counts),
        from: `pull request #${merged.number}`,
    };
}

/** The release's notes, from how HEAD and the commits since the version before it are read. */
export function summary(head, commits) {
    if (markersOn(head.lines).includes('[deploy_summary]')) {
        const notes = head.prose.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
        if (notes.trim() !== '') return notes;
    }
    return commits
        .filter((commit) => !commit.merge)
        .filter((commit) => !SKIPPED_SUBJECT.test(commit.subject))
        .filter((commit) => !markersOn(commit.read.lines).includes('[skip changelog]'))
        .slice(0, SUMMARY_SUBJECTS)
        .map((commit) => `- ${commit.subject}`)
        .join('\n');
}

/** The version a bump of `version` gives. */
export function bumped(version, kind) {
    const [major, minor, patch] = version.split('.').map(Number);
    if (kind === 'major') return `${major + 1}.0.0`;
    if (kind === 'minor') return `${major}.${minor + 1}.0`;
    return `${major}.${minor}.${patch + 1}`;
}

/** Semver precedence of two versions, pre-release parts included: negative, zero or positive. */
export function compareVersions(a, b) {
    const parse = (version) => {
        const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
        if (!match) throw new ReleaseError(`"${version}" is not a version.`);
        return { numbers: match.slice(1, 4).map(Number), pre: match[4] ? match[4].split('.') : [] };
    };
    const left = parse(a);
    const right = parse(b);
    for (let i = 0; i < 3; i++) {
        if (left.numbers[i] !== right.numbers[i]) return left.numbers[i] - right.numbers[i];
    }
    if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length;
    for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
        const [x, y] = [left.pre[i], right.pre[i]];
        if (x === undefined) return -1;
        if (y === undefined) return 1;
        if (x === y) continue;
        const [xn, yn] = [/^\d+$/.test(x), /^\d+$/.test(y)];
        if (xn && yn) return Number(x) - Number(y);
        if (xn !== yn) return xn ? -1 : 1;
        return x < y ? -1 : 1;
    }
    return 0;
}

function git(args) {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

function gitSucceeds(args) {
    try {
        git(args);
        return true;
    } catch {
        return false;
    }
}

/** Every vX.Y.Z tag, with the commit it names, highest first. Other tags starting with v are not versions. */
function versionTags() {
    const lines = git(['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(*objectname)', 'refs/tags/v*']).split('\n');
    return lines
        .filter(Boolean)
        .map((line) => {
            const [tag, object, peeled] = line.split('\t');
            const match = VERSION_TAG.exec(tag);
            return match ? { tag, version: match[1], commit: peeled || object } : null;
        })
        .filter(Boolean)
        .sort((a, b) => compareVersions(b.version, a.version));
}

/** The commits `range` holds, newest first: `{ hash, merge, subject, message }`. */
function commitsIn(range) {
    const out = git(['log', '--format=%x1e%H%x1f%P%x1f%s%x1f%B', range]);
    return out
        .split('\x1e')
        .filter((record) => record.trim() !== '')
        .map((record) => {
            const [hash, parents, subject, message] = record.replace(/^\n/, '').split('\x1f');
            return { hash, merge: parents.trim().split(' ').length > 1, subject, message };
        });
}

/** Whether `ancestor` is `descendant` or reached from it. */
function reaches(descendant, ancestor) {
    return gitSucceeds(['merge-base', '--is-ancestor', ancestor, descendant]);
}

/** The versions npm lists for the package, none when it has never been published. */
function registryVersions(name) {
    let out;
    try {
        out = execFileSync('npm', ['view', name, 'versions', '--json', '--prefer-online'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 120_000,
        });
    } catch (error) {
        let code;
        try {
            code = JSON.parse(error.stdout ?? '').error?.code;
        } catch {
            code = undefined;
        }
        if (code === 'E404') return [];
        throw new ReleaseError(`npm did not say which versions of ${name} it lists, so the new version cannot be checked against them. Re-run this run.`);
    }
    const listed = out.trim() === '' ? [] : JSON.parse(out);
    return Array.isArray(listed) ? listed : [listed];
}

/** The pull requests GitHub lists for a commit. Throws when GitHub does not answer with a list. */
function pullRequestsOf(repository, hash) {
    const failed = () =>
        new ReleaseError(`GitHub did not say which pull request merged ${hash.slice(0, 7)}, so its description cannot be read. Re-run this run.`);
    let listed;
    try {
        listed = JSON.parse(
            execFileSync('gh', ['api', `repos/${repository}/commits/${hash}/pulls?per_page=100`], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: 60_000,
                maxBuffer: 64 * 1024 * 1024,
            })
        );
    } catch {
        throw failed();
    }
    if (!Array.isArray(listed)) throw failed();
    return listed;
}

/**
 * How this run reads commits, each once: `read(commit, { head })`, and `skipped`, whether a commit
 * was read as its body because there was no repository to ask. On a runner the repository is
 * $GITHUB_REPOSITORY; elsewhere a dry run reads every commit as its body and says so, and a
 * release run that needs a lookup fails.
 */
function commitReader(env, dryRun) {
    const repository = env.GITHUB_REPOSITORY;
    const reader = { skipped: false };
    let lookup = (hash) => pullRequestsOf(repository, hash);
    if (!repository) {
        lookup = dryRun
            ? null
            : () => {
                  throw new ReleaseError('GITHUB_REPOSITORY is not set, so the pull request that merged a commit cannot be looked up.');
              };
    }
    const cache = new Map();
    reader.read = (commit, { head = false } = {}) => {
        if (!cache.has(commit.hash)) {
            const read = readCommit(commit, lookup, { head });
            if (lookup === null && directiveLines(messageParts(commit.message).body).length > 0) reader.skipped = true;
            cache.set(commit.hash, read);
        }
        return cache.get(commit.hash);
    };
    return reader;
}

/** The commits `range` holds, newest first, each read the first time something asks. */
function readCommitsIn(range, reader) {
    return commitsIn(range).map((commit) => ({
        ...commit,
        get read() {
            return reader.read(commit);
        },
    }));
}

/**
 * HEAD as a pull request's merge would write it, from the event file: the subject GitHub gives the
 * merge, the title then ` (#<number>)`, and the description as its text, which is what the release
 * reads of the merge as long as the description is not edited after it. A directive line over 72
 * characters fails, since the merge commit would hold it split and the release would never read it.
 */
function readPullRequestEvent(env) {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    const title = event.pull_request?.title ?? '';
    const number = event.pull_request?.number;
    const subject = number ? `${title} (#${number})` : title;
    const description = String(event.pull_request?.body ?? '').split('\r').join('');
    const long = directiveLines(description).filter((line) => [...line.trimEnd()].length > WRAP_COLUMNS);
    if (long.length > 0) {
        throw new ReleaseError(
            `The directive line "${long[0].trim()}" is over ${WRAP_COLUMNS} characters. GitHub writes the description into the merge commit ` +
                `wrapped at ${WRAP_COLUMNS} columns, which splits it, so the release would never read it. Put its markers on lines of at most ${WRAP_COLUMNS}.`
        );
    }
    return { lines: [...directiveLines(subject), ...directiveLines(description)], prose: without(description, () => true), from: 'the pull request' };
}

/** A release's body as the notes file holds it: the notes and a final newline, or nothing. */
export function releaseBody(notes) {
    return notes === '' ? '' : `${notes}\n`;
}

/**
 * GitHub refuses a release whose body is over 125,000 characters, and the release is made after
 * the publish, so longer notes fail the run before anything is published. JavaScript's length
 * counts UTF-16 code units, never fewer than the characters GitHub counts.
 */
const RELEASE_BODY_LIMIT = 125_000;

function checkedNotes(notes) {
    const length = releaseBody(notes).length;
    if (length > RELEASE_BODY_LIMIT) {
        throw new ReleaseError(
            `The release notes are ${length} characters, over the ${RELEASE_BODY_LIMIT} GitHub allows a release. ` +
                "Shorten HEAD's description, or leave out [deploy_summary] to release the commit subjects."
        );
    }
    return notes;
}

/**
 * What this run releases: `{ release: false, reason }`, or `{ release: true, version, tag, publish,
 * notify, notes, reason }`, with `skipped` when a commit was read as its body because there was no
 * repository to ask. Throws a ReleaseError when it must fail before anything is published.
 */
export function plan({ dryRun = false, env = process.env } = {}) {
    const name = JSON.parse(readFileSync('package.json', 'utf8')).name;
    const head = git(['rev-parse', 'HEAD']).trim();
    const tags = versionTags();
    const reader = commitReader(env, dryRun);
    const readHead = () =>
        dryRun && env.GITHUB_EVENT_NAME === 'pull_request'
            ? readPullRequestEvent(env)
            : reader.read({ hash: head, message: git(['log', '-1', '--format=%B', 'HEAD']) }, { head: true });

    // A HEAD already released keeps its version, so its run can be re-run.
    const own = tags.find((tag) => tag.commit === head);
    if (own) {
        const headRead = readHead();
        const before = tags.find((tag) => compareVersions(tag.version, own.version) < 0);
        const listed = registryVersions(name);
        const published = listed.includes(own.version);
        const higher = listed.filter((other) => compareVersions(other, own.version) > 0).sort(compareVersions);
        if (!published && higher.length > 0) {
            throw new ReleaseError(
                `HEAD carries ${own.tag}, which npm does not list, and npm lists ${higher[higher.length - 1]}, higher than ${own.version}. ` +
                    'A release run publishes only versions above every one npm lists, so only a tag pushed by hand names this one, and npm refuses it as the latest version.'
            );
        }
        return {
            release: true,
            version: own.version,
            tag: own.tag,
            publish: !published,
            notify: notifies(headRead.lines),
            notes: checkedNotes(summary(headRead, readCommitsIn(before ? `${before.tag}..HEAD` : 'HEAD', reader))),
            reason: `HEAD carries ${own.tag}, so this run releases ${own.version} again: ${published ? 'npm lists it, so nothing is published' : 'npm does not list it, so it is published'}.`,
            skipped: reader.skipped,
        };
    }

    const last = tags[0];
    // A merge a later release already holds went out in it, so its markers are never read: a re-run
    // of a run its own markers failed finishes green, releasing nothing.
    if (last && !reaches(head, last.commit)) {
        if (reaches(last.commit, head)) {
            return {
                release: false,
                reason: `${last.tag}, on ${last.commit.slice(0, 7)}, was released from a later merge that holds this one, so this run releases nothing.`,
            };
        }
        throw new ReleaseError(
            `${last.tag}, the last version, is on ${last.commit.slice(0, 7)}, which neither this HEAD reaches nor holds this HEAD. ` +
                'Releasing it would publish code older than the last release under a newer version.'
        );
    }

    const headRead = readHead();
    const commits = readCommitsIn(last ? `${last.tag}..HEAD` : 'HEAD', reader);
    const decision = decide(headRead.lines, commits);
    if (decision.kind === 'none') {
        return { release: false, reason: 'HEAD carries [bump:none]: this merge goes to main and releases nothing.', skipped: reader.skipped };
    }

    // Until the last version is tagged on a commit holding this script, main may hold changes past
    // it that a computed version would misname, so every push names its version or holds.
    const held = !last || !gitSucceeds(['cat-file', '-e', `${last.tag}^{commit}:${PLAN_SCRIPT}`]);
    if (held && !(decision.kind === 'version' && decision.from === 'HEAD')) {
        const how =
            'HEAD names its version with [version:X.Y.Z] on a line of its own, the last line of a pull request\'s description, ' +
            'or merges without releasing with [bump:none].';
        throw new ReleaseError(
            last
                ? `${last.tag}, the last version, was not released on a merge, so main may hold changes past it that a computed version would misname. Until a release on merge is tagged, ${how}`
                : `This repository has no version tag, so its first release is named, never computed: ${how}`
        );
    }

    const version = decision.kind === 'version' ? decision.version : bumped(last.version, decision.kind);
    if (!PLAIN_VERSION.test(version)) throw new ReleaseError(`"${version}" is not a plain X.Y.Z version.`);
    if (last && compareVersions(version, last.version) <= 0) {
        throw new ReleaseError(`[version:${version}] is not higher than ${last.version}, the last version (${last.tag}). A release is higher than every version before it.`);
    }
    const listed = registryVersions(name);
    const higher = listed.filter((other) => compareVersions(version, other) <= 0).sort(compareVersions);
    if (higher.length > 0) {
        throw new ReleaseError(
            `${version} is not higher than ${higher[higher.length - 1]}, which npm lists for ${name}. ` +
                'A version published with no tag on its commit is released by pushing that tag by hand and re-running the run that published it.'
        );
    }

    const how = decision.kind === 'version' ? `[version:${version}]` : decision.from === 'no marker' ? 'a patch, as no marker names one' : `[bump:${decision.kind}]`;
    const where = decision.from === 'HEAD' || decision.from === 'no marker' ? '' : ` on ${decision.from}`;
    return {
        release: true,
        version,
        tag: `v${version}`,
        publish: true,
        notify: notifies(headRead.lines),
        notes: checkedNotes(summary(headRead, commits)),
        reason: `Releasing ${version}, ${how}${where}, after ${last ? last.tag : 'no version tag'}.`,
        skipped: reader.skipped,
    };
}

/**
 * Whether HEAD releases nothing because it carries [bump:none]: no version tag of its own, and its
 * markers, read as the release reads them, decide none. Anything that stops the reading, a lookup
 * that fails included, gives false, so the failure is posted.
 */
export function withheld({ env = process.env } = {}) {
    try {
        const head = git(['rev-parse', 'HEAD']).trim();
        if (versionTags().some((tag) => tag.commit === head)) return false;
        const read = commitReader(env, false).read({ hash: head, message: git(['log', '-1', '--format=%B', 'HEAD']) }, { head: true });
        return versionMarkersOn(read.lines, "HEAD's message")?.kind === 'none';
    } catch {
        return false;
    }
}

/** Prints text a workflow must not read as commands: release notes can hold a line starting `::`. */
function printQuoted(text) {
    const token = randomBytes(16).toString('hex');
    console.log(`::stop-commands::${token}`);
    console.log(text === '' ? '(no notes)' : text);
    console.log(`::${token}::`);
}

function main(argv, env) {
    if (argv.includes('--withheld')) {
        // The failure notice reads the word, not the exit status, so a plan that never ran, or
        // failed, leaves a failed run posted.
        if (withheld({ env })) {
            console.log('withheld');
            process.exit(0);
        }
        process.exit(1);
    }
    const dryRun = argv.includes('--dry-run');
    let result;
    try {
        result = plan({ dryRun, env });
    } catch (error) {
        if (!(error instanceof ReleaseError)) throw error;
        console.log(`${env.GITHUB_ACTIONS === 'true' ? '::error::' : 'Error: '}${error.message}`);
        process.exit(1);
    }

    if (dryRun) {
        if (result.skipped) {
            console.log('GITHUB_REPOSITORY is not set, so no pull request was looked up: every commit is read as git holds it, as GitHub wraps a merge.');
        }
        if (!result.release) {
            console.log(`This releases nothing. ${result.reason}`);
            return;
        }
        console.log(`This would release ${result.version} as ${result.tag}. ${result.reason}`);
        console.log(result.notify ? 'It would be announced in Langsys Logs.' : 'HEAD carries [skip notification], so it would not be announced.');
        console.log('Its release notes:');
        printQuoted(result.notes);
        return;
    }

    const outputs = { release: String(result.release) };
    console.log(result.reason);
    if (result.release) {
        const dir = env.RELEASE_DIR || (env.RUNNER_TEMP ? join(env.RUNNER_TEMP, 'release') : mkdtempSync(join(tmpdir(), 'release-')));
        mkdirSync(dir, { recursive: true });
        const notesFile = join(dir, 'notes.md');
        writeFileSync(notesFile, releaseBody(result.notes));
        Object.assign(outputs, {
            version: result.version,
            tag: result.tag,
            publish: String(result.publish),
            notify: String(result.notify),
            notes_file: notesFile,
        });
        if (!result.notify) console.log('HEAD carries [skip notification], so the release is not announced.');
        console.log('Its release notes:');
        printQuoted(result.notes);
    }
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`).join('\n') + '\n';
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, lines);
    else process.stdout.write(lines);
}

/**
 * Whether node was started with this file. Node gives the main module's URL with every symlink in
 * its path resolved and argv[1] as written, so the two are compared as real paths: a checkout
 * reached through a symlink, as macOS's temporary folders are, still runs.
 */
function startedAsScript() {
    if (!process.argv[1]) return false;
    try {
        return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
    } catch {
        return false;
    }
}

if (startedAsScript()) main(process.argv.slice(2), process.env);
