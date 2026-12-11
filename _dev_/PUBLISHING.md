# Releasing `langsys-js-typescript`

Every merge to `main` is released by `.github/workflows/publish.yml` once the tests pass on it (SDK
spec REL-2), and each release is posted in the Langsys Logs channel in Mattermost (REL-1). Nobody
publishes by hand. The version, the release notes and whether the release is announced come from
the merge's markers, the ones the Langsys API's deploy reads, so a merge here is marked as one in
langsys is.

## Marking a merge

Put the markers on the last line of the pull request's description, on a line of their own:

```
[bump:minor] [deploy_summary]
```

A marker counts only on a line of nothing but markers, so one named in a sentence is never read.
Keep each such line to 72 characters: GitHub writes the description into the merge commit wrapped
at 72 columns, and a longer one fails **What a merge would release**.

| Marker | What it does |
|---|---|
| none | releases a patch of the last version |
| `[bump:patch]`, `[bump:minor]`, `[bump:major]` | releases that bump of the last version |
| `[version:X.Y.Z]` | releases exactly that version: three numbers, none starting with `0` unless it is `0`, no pre-release |
| `[bump:none]` | merges without releasing; the next release takes in everything since the last one |
| `[deploy_summary]` | the description, without its marker lines, is the release notes |
| `[skip changelog]` | on a commit of the branch, leaves its subject out of the release notes |
| `[skip notification]` | the release is not posted in Langsys Logs (`[notify]` beside it posts it anyway) |

- **Where they are read.** On a line of the merge's subject, the pull request's title then
  `(#N)`, which GitHub never wraps, or of its text, the pull request's description. GitHub writes
  the description into the merge commit wrapped at 72 columns, which breaks long lines and can
  leave a marker named in a sentence alone on a line, so the run looks a merge up on GitHub when
  its commit holds a marker line, and reads the description when it equals the commit's body once
  spaces, tabs and line breaks are removed. A marker line of the description counts only when the
  merge commit holds the same line. A commit no pull request merged, a direct push included, is
  read as git holds it. Leave a description as it was merged: a merge whose description was
  changed after it fails its run before anything is published, and an earlier merge's changed
  description is read from its commit.
- **The version.** The last version is the highest `vX.Y.Z` tag. The merge's own markers decide;
  only when they hold no version marker do those of the commits since the last version, where
  `[bump:none]` does not count, since only the merge itself withholds a release. `[version:…]`
  decides first, then `[bump:none]`, `[bump:major]`, `[bump:minor]` and `[bump:patch]`. A new
  version must be higher than the last one and than every version npm lists. A misspelt marker
  (`[bump:minro]`, `[Bump:Minor]`, `[ bump:minor]`, `[version:2.0.0-beta.1]`), or two different
  `[version:…]` among the lines read, fails the run before anything is published; a
  `[version:…]` on the merge settles the second.
- **The release notes.** With `[deploy_summary]`, the description. Otherwise, or when the
  description holds nothing but markers, the subjects of the commits since the last version,
  newest first, without merge commits, as a list of at most 15. Notes over the 125,000
  characters GitHub allows a release fail the run before anything is published. The GitHub
  releases are the changelog: `CHANGELOG.md` holds the versions up to 0.7.7.
- **A version released by hand.** A version tagged on a commit without `_dev_/release-plan.mjs`
  was released by hand, and `main` may hold changes past it that a computed version would misname
  (a breaking change released as a patch), so while the last version is such a tag every merge
  carries `[version:X.Y.Z]` or `[bump:none]`, and any other merge fails its run before anything is
  published. v0.7.8 and every version after it were released on a merge, so a merge here is
  versioned by its markers.
- **Holding releases.** Repositories that ship together merge with `[bump:none]` until all are
  ready, then each releases with a merge carrying its marker.
- **Merging.** Merge with a merge commit. The repository's settings make it carry the pull
  request's title and description, which is where the markers are read from.

Every pull request runs **What a merge would release**, which prints the version and release notes
its merge would release and fails on a marker that would fail the release. Editing the description
runs it again. A manual run of the workflow (Actions → Release → Run workflow) reads the tip of
the branch chosen in place of a description, printing what a push of that commit to `main` would
release, and never releases.

## What a release run does

In one run, in this order, each step only if the one before it succeeded:

1. **The tests**: `ci.yml`, called from the release workflow, so a merge runs them once.
2. **The version and release notes**: `_dev_/release-plan.mjs` reads the tags and the markers,
   each merge's through its pull request. A lookup GitHub does not answer fails the run.
3. **The build**: `package.json` and the skill's frontmatter hold `0.0.0` on `main`; the run writes
   the version into both with `npm pkg set version=X.Y.Z`, then type-checks and builds. The version
   is never committed, since a commit from the workflow would race the next merge.
4. **The skill check**: the skill may hold no unfilled `{{SLOT}}`, and `tests/skill-gate.test.ts`
   holds it to the build.
5. **The publish**: `npm publish --provenance` through npm's trusted publishing, so no npm token
   is stored.
6. **The tag and the GitHub release**: `gh release create vX.Y.Z --target <HEAD> --notes-file …`.
   The tag comes after the publish, so a publish that fails leaves the version free for the next
   run.
7. **The announcement** in Langsys Logs (below).

Pushes to `main` run one at a time, their tests included, in the order they reached `main`, each
counting from the tag the run before it pushed, so a merge with quicker tests never releases before
an earlier one. A run of an older merge that finds its changes already released in a later version,
such as a re-run of its run, releases nothing and finishes green, whatever its markers say.

## When a release run fails

A run that fails, from its tests to its GitHub release, posts `##### langsys-js-typescript -
:rotating_light: Release vX.Y.Z failed`, then the version, the job that failed (`Failed at`), a
link to the run and how long it ran (`Duration`). Before the run had a version the heading reads
`Release failed` and there is no Version line. It posts whatever the merge's markers say, except
on a merge that carries `[bump:none]`, which releases nothing.

- **It failed before the publish.** Nothing was published and no tag was pushed. Fix the cause
  and merge again, or re-run the run.
- **The description was changed after the merge.** Put it back as it was merged, which the merge
  commit holds wrapped (`git log -1 --format=%B <merge>`), then re-run the run.
- **GitHub did not say which pull request merged a commit.** Re-run the run.
- **Re-running a run.** A merge whose commit already carries its `vX.Y.Z` tag is released as that
  version again, whatever its markers say: the re-run publishes only if npm does not list the
  version, makes the GitHub release only if the tag has none, and posts the release again unless
  the merge carries `[skip notification]`. A post that failed goes out by re-running its run. A
  re-run fails before its publish when npm lacks the version and lists a higher one, which only a
  tag pushed by hand can call for.
- **It published and failed before pushing its tag.** npm holds the version with no tag on its
  commit, and refuses to publish it again, so the next merge's run that counts to the same version
  fails. Push the tag on that run's commit by hand (`git tag vX.Y.Z <commit> && git push origin
  vX.Y.Z`), re-run that run, which makes the release and posts it, then re-run the later merges'
  failed runs.

## The Langsys Logs announcement

Once npm lists the new version, the release run posts it to the Langsys Logs channel in Mattermost
as the `langsys` bot, with `_dev_/announce-release.sh`, reading the release back from GitHub. The
post is laid out as the Langsys API's deploy notice is:

```
##### langsys-js-typescript - :rocket: Release vX.Y.Z successful
`Version` X.Y.Z
`Registry` [npm](https://www.npmjs.com/package/langsys-js-typescript/v/X.Y.Z)
`Release notes` [GitHub](https://github.com/langsys/langsys-js-typescript/releases/tag/vX.Y.Z)
`Duration` 184s

**Changes:**
<the release notes, cut at 3,000 code points>
```

The Duration is the whole seconds from the run's start, which the run reads from GitHub, to the
post; a run whose start cannot be read posts without it. Empty notes leave out the Changes line.
Channel-wide mentions in the notes (`@all`,
`@channel`, `@here`, in any letter case, and written with character references such as
`&#64;channel`) are quieted, so a release never notifies the whole channel. It goes to
Mattermost's `POST /posts` with the
repository secrets `MATTERMOST_BASE_URL` (ending in `/api/v4`), `MATTERMOST_BOT_TOKEN` and
`MATTERMOST_BOT_CHANNEL_ID`, none of them ever printed. If npm has not listed the version after
five minutes, it posts anyway with a warning. A post that fails leaves a warning on the run and
never fails the release.

`.github/workflows/announce-release-dry-run.yml` runs the same script as a dry run on every push to
a branch and every pull request, for the latest release, and on a manual run (Actions → "Langsys
Logs announcement (dry run)" → Run workflow) for the tag given. It prints the payload it would
send, with the run's own Duration, posts nothing, warns when a secret is missing and fails when it
cannot build a payload. To print a release's post locally, with the GitHub CLI signed in:

```bash
gh api repos/langsys/langsys-js-typescript/releases/tags/vX.Y.Z | jq '{release: .}' > event.json
DRY_RUN=1 _dev_/announce-release.sh event.json
```

To print what pushing the current HEAD to `main` would release, its own commit message read as the
merge's: `node _dev_/release-plan.mjs --dry-run`. It looks nothing up and reads every commit as git
holds it, saying so when a commit would have been looked up; with the GitHub CLI signed in,
`GITHUB_REPOSITORY=langsys/langsys-js-typescript node _dev_/release-plan.mjs --dry-run` reads each
merge through its pull request, as the release does. A description's markers are tried on its pull
request, whose run reads the description.

## Wiring (one-time)

- npm's package settings (https://www.npmjs.com/package/langsys-js-typescript/access) have a
  Trusted Publisher entry: GitHub Actions, organization `langsys`, repository
  `langsys-js-typescript`, workflow `publish.yml`, environment `npm-publish`.
- The `npm-publish` environment's deployment rules let `main` deploy: a rule limited to tags
  refuses the release job, which runs on a push to `main`.
- The repository merges only with a merge commit, titled and written as the pull request is
  (`merge_commit_title` `PR_TITLE`, `merge_commit_message` `PR_BODY`), with squash and rebase
  merging off.
- The repository secrets `MATTERMOST_BASE_URL`, `MATTERMOST_BOT_TOKEN` and
  `MATTERMOST_BOT_CHANNEL_ID` exist.
- `package-lock.json` is committed, for `npm ci`.

To read the settings back:

```bash
gh api repos/langsys/langsys-js-typescript --jq '{allow_merge_commit, allow_squash_merge, allow_rebase_merge, merge_commit_title, merge_commit_message}'
gh api repos/langsys/langsys-js-typescript/environments/npm-publish --jq '.deployment_branch_policy'
gh api repos/langsys/langsys-js-typescript/environments/npm-publish/deployment-branch-policies --jq '.branch_policies[] | {name, type}'
```

The environment's policy is `{"custom_branch_policies":true,"protected_branches":false}`, and its
rules list `main` as a `branch`, beside the `v*` tags; the second command lists nothing under any
other policy, so it is read only after the first.
