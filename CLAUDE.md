# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

`langsys-js-typescript` is the framework-agnostic TypeScript SDK for the Langsys Translation Manager. It's the **foundation** that framework-specific bindings depend on:

- `langsys-js-svelte` — Svelte 5 binding (lives in a sibling repo)
- Future: React, Vue, Solid, etc. bindings would follow the same pattern

The base SDK owns all the load-bearing concerns: HTTP client, translation catalog, missing-token discovery + flush lifecycle, persistence, SSR strategies, DOM tokenizer, and the reactive `Signal<T>` primitive. Framework wrappers stay thin — ideally <100 lines — because `Signal<T>` was deliberately designed to be Svelte-store-compatible (subscribe-fires-immediately, identical method names) so wrappers are mostly type-relabeling.

## Layout

```
src/
    index.ts                # Public exports — keep this curated; everything consumers touch flows through here
    langsys-app.ts          # LangsysApp singleton — init, refresh, locale switching, country/currency/locale helpers, detectPreferredLocale
    translations.ts         # Translations class — t() implementation, tSignal, missing-token flush lifecycle, content-block lookups
    translate.ts            # Translate DOM class — element wrapper, text/attr tokenization, content-block registration, re-translation on locale change
    api.ts                  # LangsysAppAPI — singleton HTTP client (validate, getTranslations, post/get/delete/patch/put with [projectid] path substitution)
    signal.ts               # Signal<T> + createSignal + getValue
    category-ref.ts         # inCategory(): a category naming the one its content moved from (MOVE-1..5); never identity
    persist.ts              # persist<T>(key, initial) — Signal backed by localStorage with SSR-safe fallback
    legacy-value.ts         # Legacy i18n values to Langsys/ICU text (MIG-4): placeholders, plurals by format, literal-miss conversion by entry point
    legacy-keys.ts          # createLegacyKeys: resolve legacy keys against parsed source files, refuse other ecosystems' formats (MIG-2/5/7)
    snapshot.ts             # Catalog snapshots (SNAP): canonical serialisation, sync sha256, parse/refuse, build; loading is LangsysApp.loadSnapshot
    import.ts               # The `./import` entry, Node only (MIG-9): planLegacyImport, importLegacyTranslations: key files' phrases with their translations, in the API's batches
    import-cli.ts           # runImportCli: the `langsys-import` command's arguments, files and report
    bin/langsys-import.ts   # The command's Node script, built to dist/langsys-import.js (package.json `bin`)
    catalog-etag.ts         # The catalog request's capability header value, and which ETags can be sent back as If-None-Match (CACHE-3)
    request-scope.ts        # createRequestScope: per-request locale, catalog view, misses and seed for server rendering (SRV-7); scopeFromSeed rebuilds it on the client
    scope-context.ts        # Which request scope is current (AsyncLocalStorage when supplied); activeCatalog() for every catalog read
    server-messages.ts      # Server message entries (MSG): resolveServerMessages, templateMarkers, fillTemplate; rendering is LangsysApp.renderServerMessage
    block-tree.ts           # Content blocks without a DOM: tokenizeTree, renderBlock, registerBlock, applyRendered, blockNodesOf (SRV-1, MARK-1, TOK-6)
    hosts.ts                # Which marked hosts an instance manages; an enclosing walk takes over the rest (MARK-2/3)
    var-markers.ts          # Value markers (VAR-3): <!--ls:NAME-->, data-ls-param, tree pairs grouped into runs; one token, rendered around the value
    var-names.ts            # derivePlaceholderNames: placeholder names from source expressions (VAR-2)
    notices.ts              # Debug notices once per reason, held until init() knows debug; warnUnregistered (VAR-7)
    served-source.ts        # The source behind a served translation: seeded blocks, catalog recovery for Translate and Phrase (SRV-4)
    teardown.ts             # setTeardownSignal — a host-supplied "app is going away" signal for hosts with no document (React Native)
    stores.ts               # Module-scoped state: sTranslations (persist), currentlyLoadedLocale, writeEnabled, autoDiscovery, batchLimit, shared config
    interpolate.ts          # {name}-style + ICU MessageFormat placeholder substitution (CLDR number/date formatting in both paths)
    locale.ts               # canonicalizeLocale (lowercase xx-yy form) + maximizedLangScript (CLDR likely-subtags matching)
    logger.ts               # Logger + logger singleton — debug-gated, styled grouping in browser / plain in Node
    utils.ts                # md5, isEmpty, structuredCloneShim
    types/
        api.ts              # HttpResponse, ResponseObject
        config.ts           # iLangsysInitConfig, iLangsysConfig (uses Signal<string> for UserLocaleStore)
        content-block.ts    # iContentBlock
        countries.ts        # iCountry, iCountryList, iCountryDialCode
        currencies.ts       # iCurrency, iCurrencyList
        locales.ts          # iLocaleFlat, iLocaleData, iLanguageName, iLocaleDefault
        project.ts          # iProject
        translation-fn.ts   # ParamPrimitive, ExtractParamKeys, ParamsFor, TArgs, TFunction, TranslationParams
        translations.ts     # iTranslations (with __category__, __symbol__, __DirectToken__?), iCategories

example/
    index.html              # Single-file vanilla demo — LangsysApp.init + new Translate(...) with no framework

skill/                      # The `langsys-typescript` agent skill, shipped in the package (see "The agent skill")
    SKILL.md                # Entry: the shared preamble, the model, the rules, where to read; frontmatter names the version
    preamble.md             # This package's copy of the Langsys skill preamble template (source: langsys-skill)
    *.md                    # One topic each: primitives, invariants, writing, init-config, interpolation, …

contract-fixture/           # The fleet's contract fixture (spec CONF-2): the forwarder to an SDK test clone — not shipped
    forwarder.mjs           # The API of an SDK test clone seeded before the run, with each case's caller address, faults and crafted lists; what every contract test reaches
    reference-lists.mjs     # A case's crafted reference lists, named as the backend's controllers name its own tables
    setup.schema.json       # A test case's setup, for POST /__fixture/setup
    symfony-intl.json       # symfony/intl's currency bundles and locale aliases, as the backend locks them
    README.md               # The clone and its seed files, the forwarder, test cases, faults and crafted lists
```

## Public API

```typescript
// Singletons + classes
LangsysApp                              // The main entry point
LangsysAppAPI                           // Direct HTTP if you want it
new Translate(element, options)         // DOM wrapper for HTML content blocks
new Translations(config)                // Rarely instantiated directly — LangsysApp owns one

// The translation API
t(phrase, category?, params?)           // Top-level convenience function
inCategory(category, { previousCategory }) // Category argument for content moved from another category (MOVE-1)
LangsysApp.t                            // Same thing, on the singleton
tSignal                                 // Signal<TFunction> — subscribe for reactivity
notifyNavigation()                      // Route changed: re-look-up mounted content for the new URL

// Reactive primitive
createSignal<T>(initial): Signal<T>
getValue<T>(signal): T
persist<T>(key, initial): Signal<T>     // localStorage-backed Signal
setTeardownSignal(subscribe)            // Host teardown signal where there is no document (React Native)

// Reactive stores (also exported for direct subscription)
sTranslations                           // Signal<iCategories>
currentlyLoadedLocale                   // Signal<string>
writeEnabled                            // Signal<boolean | undefined> — server-computed write capability
autoDiscovery                           // Signal<boolean | undefined> — per-key reporting policy

// Credentials (WIRE-4)
LangsysApp.isConfigured()               // false before init() and after one refused for missing credentials
LangsysConfigurationError               // thrown by explicit writes, and by t() under requireCredentials

// Logger
Logger, logger

// Utilities
md5, isEmpty, interpolate

// Node only, from `langsys-js-typescript/import` (MIG-9), and the `langsys-import` command over it
importLegacyTranslations, planLegacyImport, LegacyImportError

// Types (all the i* + the template-literal type machinery)
```

The full keep-it-curated export list lives in `src/index.ts`.

## How reactivity flows

This is the most subtle part of the architecture — important to understand before touching `translations.ts` or `stores.ts`.

1. The user's locale lives in a `Signal<string>` (`UserLocaleStore`, supplied by the caller).
2. `LangsysApp.init` subscribes to `UserLocaleStore.subscribe()`. Locale changes trigger `Translations.change(locale)`, which fetches the new catalog and sets `sTranslations` + `currentlyLoadedLocale`.
3. `Translations` subscribes to both `sTranslations` and `currentlyLoadedLocale`. On every change, it rebuilds a fresh `TFunction` closure and pushes it through `tSignal.set(newClosure)`.
4. Framework bindings subscribe to `tSignal` (Svelte: `$t`; React: `useT` via `useSyncExternalStore`). The fresh closure reference makes `Object.is` dedup pass — subscribers fire.
5. The closure itself reads `sTranslations.get()` at *call time*, not capture time, so even between rebuilds it returns up-to-date translations.

If templates aren't re-rendering after a locale change, the issue is almost always in step 3 or 4 — not in the consumer code.

## Essential commands

- `npm run build` — tsup builds ESM + CJS + .d.ts to `dist/`. Run after any source change before testing the vanilla example or the Svelte SDK.
- `npm run dev` — tsup in watch mode.
- `npm run typecheck` — `tsc --noEmit`. Should always be clean.
- `npm run prepublishOnly` — runs build (called automatically by `npm publish`).
- `npm run verify:spec` — checks that CONFORMANCE.md's **Spec revision read** row names the blob the commit it cites actually carries, by `git ls-tree` against a sibling `langsys2` checkout, and that `tests/fixtures/canonicalization-reference.json` cites the same blob in `spec_blob`. It reads the canonical header (`langsys2 <commit>…, docs/sdk-spec.mdx blob <40-hex>`). Run it **before** writing that row: spec 8.0.1 requires the revision to be re-derived on every write rather than carried. Not in CI and not a vitest case, because it needs the sibling repo and could only skip there. Exits 2 rather than 0 when it cannot verify.
- `npm run tally:conformance` — checks CONFORMANCE.md against the canonical conformance format and the spec blob it cites: one status table, one rule id per row, every id the cited spec defines (139 at 8.10.0), any spec blob or spec version a row names equal to the header's, the header's specVersion equal to the one the cited blob declares, a canonical status and tier on each, status checked against tier, and a named test that exists for every implemented or provisional row. Exits 0 green, 1 structural error, 2 cannot check, 3 valid but not green. `--structure-only` needs no spec, and `conformance-structure` runs it that way in CI with planted defects that must each fail.
- `node _dev_/release-plan.mjs --dry-run` — prints the version and release notes that pushing the current HEAD to `main` would release, from the tags and HEAD's own markers, its commit message read as the merge's (a pull request's run reads its description instead). Without `GITHUB_REPOSITORY` it looks no merge up on GitHub and reads every commit as git holds it, and says so; with it set and the GitHub CLI signed in it reads each merge through its pull request, as the release does. Changes nothing. See "Releasing" below.

The vanilla `example/index.html` can be opened directly in a browser after a build — it imports from `../dist/index.mjs`. Edit the placeholder `projectid` / `key` to hit the live API.

## Releasing

Every merge to `main` is released by `.github/workflows/publish.yml` once the tests pass on it (SDK spec REL-2), and each release, and each release run that fails, is posted in the Langsys Logs channel in Mattermost (REL-1). Nothing on a lane's machine bumps a version, tags or publishes. `_dev_/PUBLISHING.md` is the guide for whoever merges.

**Marking a merge.** The markers are the Langsys API's, on the last line of the pull request's description, on a line of nothing but markers of at most 72 characters: `[bump:major|minor|patch|none]`, `[version:X.Y.Z]`, `[deploy_summary]` (the description is the release notes), `[skip notification]` (`[notify]` overrides it), and `[skip changelog]` on a branch commit to leave its subject out of the notes. A patch when none names a version. The merge's own markers decide; only when they hold no version marker do those of the commits since the last version, with `[bump:none]` taken out, since only the merge withholds a release. A misspelt version marker (one in another letter case or with spaces inside its brackets included), a `[version:…]` with a pre-release or a leading zero, or two different `[version:…]` among the lines read, fails the run before anything is published, and so do release notes over the 125,000 characters GitHub allows a release. Merge with a merge commit, which the repository's settings write as the pull request's title, then ` (#N)`, and its description. Every pull request runs **What a merge would release**, the dry run that prints the version and notes and fails on a marker that would fail the release, and on a marker line over 72 characters. While the last version tag is on a commit without `_dev_/release-plan.mjs`, a version released by hand, every push's HEAD carries `[version:X.Y.Z]` or `[bump:none]`, since `main` may hold changes past it that a computed version would misname; v0.7.8 and every version after it were released on a merge.

**A merge is read through its pull request** (spec 8.10.1). GitHub writes the description into the merge commit wrapped at 72 columns, breaking long lines (notes would lose their bullets) and able to leave a marker named in a sentence alone on a line. A commit is read as its subject, read as written, and its text: for a commit whose body holds a directive line, `release-plan.mjs` asks `gh api repos/<repo>/commits/<sha>/pulls`, and when a merged pull request's `merge_commit_sha` is the commit and its description equals the body once spaces, tabs, CRs and LFs are removed, the text is the description, a line of which is a directive line only when the body holds the same line, trimmed. Any other commit is read as its body; one with no directive line in its body is never looked up. A description changed after the merge fails the run on HEAD and leaves an earlier merge read as its body. A lookup that fails fails the run before anything is published. One reader serves the version, the notes, `[skip changelog]`, the notification and `--withheld`, which says nothing when the lookup fails, so the failure is posted. The pull request's dry run reads the event's title, then ` (#N)`, as the subject, as GitHub writes the merge's.

**The version lives in its tag alone.** `package.json`, its lockfile and the skill's frontmatter hold `0.0.0` on `main`; the release run writes the version into what it builds and commits nothing. The last version is the highest `vX.Y.Z` tag, and a new one must be higher than it and than every version npm lists. Never commit a version and never tag by hand, except to recover a run that published and failed before its tag (`_dev_/PUBLISHING.md`).

**One run, in this order:** the tests (`ci.yml`, called with `workflow_call`, so a merge runs them once), then the release job (`contents: write`, `id-token: write`, `pull-requests: read` for the lookups and `actions: read` for the post's Duration; the token reaches only the steps that call `gh`): `_dev_/release-plan.mjs` writes the version, the notes file and whether to announce; `npm ci`; the version written into `package.json` and the skill; typecheck and build; the skill check (no `{{SLOT}}` left, then `tests/skill-gate.test.ts` against the build); `npm publish --provenance` through npm's trusted publishing (OIDC, environment `npm-publish`, npm 11 from 11.5.1, never a newer major unreviewed); the tag and the GitHub release (`gh release create vX.Y.Z --target <HEAD> --notes-file …`); then the announcement. The tag comes after the publish, so a publish that fails leaves the version free. The job's token can write and its steps run the packages' install scripts, so its checkout keeps no git credentials; nothing in it pushes with git. The workflow carries the concurrency group, `${{ github.event_name == 'push' && 'release' || github.run_id }}` with `queue: max`, so pushes to `main` run whole, their tests included, one at a time in the order they reached `main`, and a merge with quicker tests never releases before an earlier one; every other run has a group of its own. A HEAD that already carries its tag is released as that version again, publishing only if npm lacks it and making the release only if it is missing, so a failed run is re-run from the Actions tab; when npm lacks it and lists a higher version, which only a tag pushed by hand can call for, it fails before its publish. A run whose changes a later release already holds releases nothing and finishes green, whatever its markers say. The `failure-notice` job posts a failed run, from its tests to its GitHub release, except on a merge carrying `[bump:none]`.

**The GitHub releases are the changelog.** `CHANGELOG.md` holds the versions up to 0.7.7, points to the releases page and is not added to. What a consumer must know about a change goes in the pull request's description, released with `[deploy_summary]`.

**Wiring (one-time):**

- `package-lock.json` is committed, for `npm ci`.
- npm's package settings (https://www.npmjs.com/package/langsys-js-typescript/access) have a Trusted Publisher entry: GitHub Actions, org `langsys`, repo `langsys-js-typescript`, workflow `publish.yml`, environment `npm-publish`.
- The `npm-publish` environment's deployment rules let `main` deploy; a rule limited to `v*` tags refuses the release job, which runs on a push to `main`.
- The repository merges only with a merge commit titled and written as the pull request (`merge_commit_title` `PR_TITLE`, `merge_commit_message` `PR_BODY`), with squash and rebase merging off.
- The repository secrets `MATTERMOST_BASE_URL` (the Mattermost API root, ending in `/api/v4`), `MATTERMOST_BOT_TOKEN` (the `langsys` bot's token) and `MATTERMOST_BOT_CHANNEL_ID` (Langsys Logs) exist.

**CI workflow (`ci.yml`):**

Runs on every pull request, and on every push to `main` as the release workflow's first job. `npm ci` → `npm run typecheck` → `npm run build` → `npm run test:no-clone`. Failures here block merges and releases. `test:no-clone` is vitest's `no-clone` project: every test file except the ones `vitest.config.ts` lists as needing an SDK test clone, which GitHub does not have. `npm test` runs both projects, so locally a missing clone still fails the run.

**The Langsys Logs posts (spec REL-1):**

Once npm lists a new version, the release run posts it to the Langsys Logs channel in Mattermost as the `langsys` bot, as the Langsys API posts its own notices: `_dev_/announce-release.sh --release "$TAG"`, the release job's last step, which reads the release back with `gh api repos/<owner>/<repo>/releases/tags/<tag>` into a file and runs only when the publish, the tag and the release succeeded and HEAD does not carry `[skip notification]`. The post takes the API's deploy notice layout: `##### langsys-js-typescript - :rocket: Release vX.Y.Z successful`, then `` `Version` ``, `` `Registry` `` (a link to the version on npm), `` `Release notes` `` (a link to the release) and `` `Duration` `` lines, then a blank line, `**Changes:**` and the release notes cut at 3,000 code points; empty notes leave out the blank line and the Changes line. The Duration is the whole seconds from the run's `run_started_at` (`gh api …/actions/runs/$GITHUB_RUN_ID`, read once npm lists the version, bounded like each npm read) to the post, and a read that fails leaves the line out. The notes come last so that a code block or list the cut leaves open runs to the end of the post and never reaches the links; nothing is appended to close it. `@all`, `@channel` and `@here` in the notes get a zero-width space after the `@`, in any letter case, and so do they written with character references, which Mattermost decodes before it looks for mentions: the `@` as `&#64;`, `&#x40;` (any leading zeros) or `&commat;`, and any letter as its numeric reference (`@&#99;hannel`). A reference without its `;` is plain text to Mattermost and is left as written. The script waits up to five minutes for npm to list the version, then posts with a warning. The step has `continue-on-error` and an 8-minute limit, so a post that fails or hangs is a warning and never fails the release, which also means a missing announcement shows only as that warning on the run. A failed run is posted by the `failure-notice` job, `_dev_/announce-release.sh --failed <job>`: `##### langsys-js-typescript - :rotating_light: Release vX.Y.Z failed`, then `` `Version` ``, `` `Failed at` `` (the job), `` `Run` `` (the run's id linked to its page) and `` `Duration` ``; before the run had a version the heading reads `Release failed` and there is no Version line.

- **The notes never pass through an environment variable or an argument.** Linux refuses either over 128 KiB and a release body can hold 125,000 characters, so no step's `env:` or `run:` holds an expression of a commit message, a description or a release, no output carries them, and jq reads the release from its file and builds the payload itself. Its regular expressions see only the 3,000 code points the cut keeps. `release-plan.mjs` writes the notes to a file that `gh release create --notes-file` reads.
- **No secret is printed or passed as an argument.** The three reach the step only through `env`; jq reads the channel from its environment, and curl reads the URL and the token from a config file `printf` writes, with its own error output silenced, since it names the host.
- **The dry run** (`.github/workflows/announce-release-dry-run.yml`) runs the same script with `DRY_RUN=1` on every push to a branch and every pull request, against the latest release as `gh api` returns it, and on a manual run for the tag given (a tag with no release reads as empty notes). It prints the payload between `::stop-commands::` markers, so a notes line starting `::` runs no workflow command, with the channel shown as `<MATTERMOST_BOT_CHANNEL_ID>` and its own run's Duration (`actions: read`). It is handed only whether each secret is set and warns about any that is missing, and it fails when it cannot build a payload. To print a release's post locally: `gh api repos/langsys/langsys-js-typescript/releases/tags/vX.Y.Z | jq '{release: .}' > event.json && DRY_RUN=1 _dev_/announce-release.sh event.json`.
- **`tests/announce-release.test.ts`** runs the script with bash, jq and curl against a stand-in Mattermost that accepts only a correctly formed post, a stand-in `npm` that lists the version late or never answers, a stand-in `gh` that answers a release and a run's start (or never answers the run), and recorders in front of curl and jq. It renders the cut notes with Mattermost's two renderers, its fork of marked (web and desktop, vendored byte for byte in `tests/fixtures/mattermost-marked.cjs` from mattermost/marked at 467bc9e; never edit it) and CommonMark (commonmark.js, which the mobile apps' fork extends with tables and a stricter reading of a list item's continuation lines; the two give the same HTML for every cut it tests). It also reads both workflows and runs their steps as a runner does. Its 128 KiB case can fail only on Linux, which is where CI runs it.
- **`tests/release-plan.test.ts`** builds a git history for each REL-2 vector and runs `release-plan.mjs` on it as the release job does, against a stand-in `npm` listing the vector's versions and a stand-in `gh` that answers the pull-request lookup of every commit of the vector's history (the pull requests the vector names, or none), refuses every other request, and logs each lookup; it reads `publish.yml` and runs its steps. A merge is made as GitHub merges a pull request, its body the description wrapped by a model of GitHub's wrap held to a merge GitHub made, `tests/fixtures/github-merge-wrap.json` (pull request #7's description and ef6649e's message). Its controls: a reader that takes every line takes a marker in a sentence for a bump, the merge commit's body read as it is breaks the notes and counts the wrap's markers, and the description read without comparing it with the body releases an edit.

## The agent skill

`skill/` is the `langsys-typescript` skill, the core skill of the Langsys skill set: the entry skill `langsys` (langsys-skill) comes first, then this one, then a binding's child skill (`langsys-svelte`, …), which reads this one and adds only what its framework changes. It ships in the package (`files` in package.json), and `npx langsys-skill install` copies it into an agent's skill folder. Its examples are plain TypeScript, never a framework.

- **Change it in the same commit as the behaviour it describes.** It states what this version does; nothing in it narrates earlier versions.
- **The topic files' names are fixed.** langsys-svelte's skill links into ten of them by path (`init-config`, `server-rendering`, `writing`, `migration`, `locales`, `catalog`, `interpolation`, `primitives`, `invariants`, `value-markers`), and its gate fails when one is renamed. Add files freely; rename none.
- **`tests/skill-gate.test.ts` holds it to the build**, and the release run runs it after the release build:
  - every name it imports exists in `dist/`, from the entry it imports it from;
  - every `LangsysApp.x` and `LangsysAppAPI.x` is a public member of its class's declaration, and every `scope.x`, `seed.x` and `tSignal.x` is a member of that receiver's declared type, in examples and inline code alike;
  - every SDK-shaped name in its inline code is an export or a member some other declaration has. A name only a singleton has is written `LangsysApp.x` at least once in its file;
  - its init options table lists exactly `iLangsysInitConfig`;
  - every subpath it names is exported and built, and its links are `./` links to files that exist.

  Each check carries a planted defect it must report. A new example word that only looks like an SDK name goes in the test's `EXAMPLE_CODE` or `NOT_THE_PACKAGES`, with its reason; a new receiver of the package's own goes in `SDK_RECEIVERS` with its declared type. The gate doesn't check option keys in example objects, the init table's types and defaults, which entry an inline name comes from, anchors, or outside URLs.
- **Phrases are written flat wherever the package teaches** (spec ICU-7). `tests/docs-icu7.test.ts` reads every file `npm pack` lists that a reader can read (the README, the skill, the type declarations with their doc comments, and the built bundles), and every other file in the repository but `src/`, `tests/` and the root files it names (the guides, the example, the scripts, any demo added later), and fails on a `plural`, `select` or `selectordinal` written into a phrase. ICU appears only in a passage its `EXEMPT` list names with its role: catalog output, MIG-4's conversion, or a counter-example marked wrong beside its flat phrase. A prose passage is its whole sentence. A new ICU example is decided there, never by loosening the pattern, and a new kind of file, shipped or in the repository, is either read or named outside the rule with its reason. After the keyword the pattern needs what only ICU writes there, a comma and then a branch's key and its `{`, or an ellipsis, so code that destructures a `select` or a `plural` passes. The shipped files come from `dist/`, so it needs the build, like `no-private-fields`.
- **The preamble** is the span between the `langsys-skill-preamble` markers in `SKILL.md`. It equals `skill/preamble.md`, this package's copy of the template langsys-skill owns, word for word. Change the template there, then copy it here.
- **The version** in `SKILL.md`'s frontmatter (`metadata.version`) equals package.json's: `0.0.0` on `main`, and the release run writes the version into both before it builds. The release run also refuses a skill that still holds a `{{SLOT}}` marker from the template; a branch may hold one.

## Commit conventions

**Check the message against the diff before pushing.** Run `git show --stat` (or
`git diff --cached --name-only`) and confirm every file the message claims is present, and
that no file present is unexplained. This has been got wrong twice on one branch, the same
way both times: edits made across several files before anything was committed, then staged
whole-file, so the first commit to touch a file swept up every unrelated change in it. Stage
by hunk (`git add -p`) when a file carries work belonging to more than one commit. The end
state was correct both times and the history was not, which is the expensive kind of wrong —
it only surfaces when somebody trusts a commit message.

Commit messages carry **no trailers** — no `Co-Authored-By`, no `Claude-Session`, no agent
attribution of any kind. Fleet convention across every Langsys SDK repo, and the operator's
standing instruction here. Credit humans in the message body where they found something
(see the ticket-838 fold commits); that is different from a machine trailer.

## Design invariants

Things to preserve when making changes:

1. **One runtime dependency: `intl-messageformat`.** The whole point of being framework-agnostic is to drop in anywhere without dragging in baggage — any additional dep needs a strong justification. Locale plumbing (canonicalization, likely-subtags matching, number/date formatting) rides on the platform's native `Intl` APIs, never bundled CLDR data.

1a. **Locale identifiers are lowercase `xx-yy` everywhere.** `canonicalizeLocale` runs at every input boundary (init config, user-locale store emissions, `detectPreferredLocale`, API params); cache keys, equality checks, and wire values all use the lowercase form (`en-us`, `zh-hant-tw`). Don't add locale-string comparisons that bypass it.

    `canonicalizeLocale` resolves legacy aliases in a locale's language, script and region (`iw` → `he`, `sh-BA` → `sr-latn-ba`) and keeps its variants and extensions as written, lowercased. The API's codes are ICU locale ids, which keep a variant as a variant, and BCP 47 canonicalisation turns a variant into an extension the API does not hold: `en-US-POSIX` is `en-us-posix`, never `en-us-u-va-posix`. `locale` pins that, and pins the API's own table: every code in `tests/fixtures/api-locale-codes.json` canonicalises to itself.

    The codes the reference lists (REF-1) answer are the one place that stops short of `canonicalizeLocale`: they are the API's own identifiers, so they take WIRE-3's form, `_` read as `-` and lowercased, with no alias resolved, and the API's codes come back as it holds them. Their display locale, given or current, is canonical, as the core normalises the locale `t()` serves, on both profiles: a given `iw-IL` and a store holding `iw-IL` both name their lists in `he-il`.

    This was BCP 47 canonical casing until spec v8, and it deliberately supersedes that. Lowercase is what every locale in the backend's database already is — script subtags included, stored `az-cyrl`/`bs-latn` — and what its request middleware produces, so it is the only form guaranteed to behave identically on a route that doesn't mount that middleware; the routes most likely to miss it are the legacy ones carrying the oldest clients. CLDR handling is unaffected: `Intl` canonicalises its own input, so `new Intl.Locale('zh-tw').maximize()` still yields `zh-Hant-TW`.

2. **`Signal<T>` stays Svelte-store-compatible.** `subscribe(run)` must fire immediately with the current value; `set/update/get` keep their current shapes. The Svelte binding relies on this structural compatibility.

3. **`t()` closures read fresh state.** Don't capture `sTranslations.get()` at closure-build time — read it on every call. Otherwise the closure goes stale between rebuilds.

4. **Missing-token registration is `t()`'s responsibility.** Lookup misses in `t()` (and the `Translate` DOM class for content-block tokens) feed `Translations.missingToken`. Don't add separate paths that bypass this.

4a. **No ECMAScript `#private` fields, anywhere in the core.** Use TypeScript's `private` — it is erased at build time and carries no runtime restriction. `#private` is keyed to the real instance, so reading one through a `Proxy` throws `TypeError: Cannot read private member`, and Vue and Solid forward core methods through a Proxy **unbound** to preserve identity: `proxy.method()` runs with `this` set to the proxy. One `#private` field therefore breaks those bindings at runtime, in whichever method touches it, with nothing in the types or the build to warn you. Pinned by `tests/no-private-fields.test.ts`, which scans `src/**/*.{ts,mts,cts,tsx}` and the package build, and carries its own positive control — a blinded scanner fails that control rather than silently reporting "none found". The dist half matches esbuild's **lowering helpers** (`__privateAdd`/`__privateGet`/…) as well as a literal `#`, because at our `es2021` target a private field is downlevelled over a WeakMap: `dist` contains no `#` at all, while the lowered form still throws through a Proxy. A missing `dist` fails the check rather than skipping it, so **`npm run build` must precede `npm test`** — `ci.yml` is ordered that way deliberately.

5. **`Translate` is the only DOM-touching code.** Everything else must work in Node. Keep the platform fork narrow.

6. **SSR strategies are config-driven.** Don't bake assumptions about server vs. client into the lifecycle code beyond the `typeof window === 'undefined'` checks and `ssrTokenStrategy` switches.

7. **Template-literal types stay opt-in via generics.** `<P extends string>(phrase: P, category?: string, ...args: TArgs<P>)` — phrase FIRST, category optional and second. Don't widen the signature to `string` in a way that defeats compile-time placeholder checking, and don't reverse the argument order: with a placeholder-free phrase, `t(category, phrase)` type-checks cleanly and silently registers the category as the phrase.

## Build / output

`tsup` produces:
- `dist/index.js` (CJS)
- `dist/index.mjs` (ESM)
- `dist/index.d.ts` + `dist/index.d.mts` (types)
- `.map` files for both

Target: ES2021. Module resolution: bundler. Strict TypeScript with `verbatimModuleSyntax: true`.

## Testing approach

`npm test` runs vitest over `tests/` — 96 files, 2583 tests (`announce-release`, `api`, `api-reachability`, `base-locale-gate`, `block-tree`, `c0-strip`, `cache-scope`, `canonicalization-agreement`, `catalog-block-shape`, `catalog-envelope`, `catalog-failure`, `catalog-failure-window`, `catalog-in-flight`, `catalog-revalidation`, `catalog-supersede`, `category-move`, `conformance-structure`, `content-block-identity`, `contract-api`, `contract-block-content`, `contract-catalog-revalidation`, `contract-forwarder`, `contract-hint-lane`, `contract-icu`, `contract-import`, `contract-phrase-exclusion`, `contract-reference-lists`, `contract-reference-reads`, `contract-seeds`, `contract-served-block`, `contract-write-lane`, `custom-id`, `custom-id-cross-impl`, `discovery`, `docs-icu7`, `ellipsis-warning`, `grant-documentation`, `grant-lane`, `icu-formatter-failure`, `icu-no-params`, `import`, `import-build`, `in-place-render`, `init-settle`, `interpolate`, `interpolation-cross-impl`, `langsys-app`, `legacy-id-tolerance`, `legacy-keys`, `locale`, `locale-headers`, `logger`, `marked-hosts`, `marker-exports`, `navigation`, `nested-host-excision`, `never-attempt`, `no-private-fields`, `no-raw-invisibles`, `obs-notice`, `persist`, `plaintext-exclusion`, `pure-subpath`, `readme-completeness`, `release-plan`, `request-scope`, `request-scope-credentials`, `resolved-marker`, `rich-phrase-identity`, `richtext`, `scope-from-seed`, `seed-catalog`, `served-source`, `server-messages`, `server-register-block`, `settle-window`, `skill-gate`, `snapshot`, `ssr-precondition-doc`, `ssr-strategy-isolation`, `structural-block-detection`, `teardown-signal`, `tfunction-identity`, `tokenizer-convergence`, `tokenizer-cross-impl`, `translate`, `translations`, `type-level`, `unconfigured-core`, `unit-shape`, `var-markers`, `var-naming`, `write-decision-absent`, `write-decision-cache`, `write-decision-persistence`, `write-lane`).

`content-block-identity` pins `custom_id` **identity** rather than output: text-node arity, comment skipping, and attribute emission order. Those are wire values shared with every other SDK. It is mutation-checked — adding `clone.normalize()` to `tokenizeElement` turns three of its tests red. It also pins the **opposite** rule on the `<Phrase>` path: `encodeRichText` coalesces adjacent text nodes by design, because the phrase string is the key and a sentence must survive whole. The two paths are not meant to agree — the realistic bug is someone applying the content-block contract to `richtext.ts`. A failure there is a breaking change, not a stale expectation; never repin a literal to make it green. `npm run test:watch` for watch mode.

**Cross-SDK behaviour is verified against langsys-php's fixtures, not re-derived here.** `langsys-php/tests/fixtures/` holds the shared contract — `custom-id-reference.json` (13 cases), `tokenizer-reference.json` (17, re-vendored at blob `5689f3c1` after PHP corrected its script/style row), `interpolation-reference.json` (25, vendored at blob `017bffdd` from `c11a711`, with its no-params rows, which `interpolation-cross-impl` also runs through `t()`, and ICU-6's two rows). **All three are vendored into `tests/fixtures/` and asserted every run** — `custom-id-cross-impl`, `tokenizer-cross-impl`, `interpolation-cross-impl` (see CONFORMANCE CID-1/ICU-1..6). Re-vendor on a deliberate bump, citing the source SHA — never edit the vendored copy. Execute the *published tarball* against all three after a release; re-deriving expected values in TypeScript proves nothing, since both sides would share the same mistake. Adding cases is safe; changing an existing expectation is a breaking change to content-block identity in every SDK and goes to the PHP agent first. This repo authors two shared fixtures the other lanes vendor byte-exact: `canonicalization-reference.json`, whose `cases` are blocks (tokens and id, and on the VAR-3 rows the stored `expected_content`) and whose `phrase_cases` are rich-phrase keys (TOK-1, with `earlier_phrase` where a key moved), where a new row may carry `awaiting` for each lane that has not measured it yet (that lane's `measured` entry stays null until it has), and `var-naming-vectors.json`, the placeholder-naming vectors (VAR-2), written from the spec's table rather than from `derivePlaceholderNames`. One shared fixture comes from langsys-python instead: `legacy-custom-id-reference.json` (20 rows, blob `dc555646`), asserted by `legacy-id-tolerance` for the historical-id lookup (CID-3/CID-4). Edit `canonicalization-reference.json` only through a serialiser that keeps its one-space indent and writes the code points it already escapes as `\u` escapes: a plain `JSON.stringify` writes them raw, which fails `no-raw-invisibles` and rewrites every row in the diff. The legacy fixture's blob is also its exemption key in `no-raw-invisibles`, so a local edit loses the exemption. One fixture comes from the backend: `api-locale-codes.json`, the API's Locale table as langsys2's `LocalesTableSeeder` inserts it (712 codes: the locales it offers, then the languages it keeps without offering them; cited by commit and blob in its `source`); re-vendor it from the seeder on a deliberate bump, never by hand.

**`contract-fixture/` is the contract fixture every SDK in the fleet grades itself against** (spec CONF-2): an SDK test clone, a real Langsys API seeded before the run, reached through `forwarder.mjs`. It is owned here and vendored by other lanes at its git tree id, so a change to it is a contract change for all of them. The clone is built from seed files kept beside each SDK's tests. This core's are `tests/contract-seeds/`, one JSON file per contract test file, each rendered from the worlds its TypeScript module declares (`worlds.ts`): fixed ids, raw keys and user tokens in the core's ranges, and projects of its own for every test case, which takes its world with `seeds.take(name)`. `fx.use(world)` confirms through the API, as each project's owner, that the world holds exactly its seed before the case acts (its keys, settings, catalog, block markup and no stored hints), and fails the case as `seed not landed` otherwise, so a missing seed or a world a run has already written to never passes an absence. `contract-seeds` fails when a JSON file differs from its worlds, and `npx vitest run tests/contract-seeds.test.ts -u` writes them again. The clone's seeder reads every JSON file in that folder, and one refused file stops the reseed for every SDK sharing the clone, so a changed file goes to the SDK API lane for a dry run before it is written. The clone is reseeded before every run (`contract-fixture/README.md`). The forwarder sends each case's requests from the case's own caller address and adds only what an API cannot produce on demand: faults, a dropped connection, and crafted reference lists (`reference-lists.mjs`), since a clone's shared tables cannot hold a list per test. `tests/helpers/contract-fixture.ts` starts it for a test file and throws when `LANGSYS_CONTRACT_TARGET` or `LANGSYS_CONTRACT_CLONE_ROOT` is missing, so `npm test` needs a freshly reseeded clone: `LANGSYS_CONTRACT_TARGET=https://api.langsys5.test LANGSYS_CONTRACT_CLONE_ROOT=~/Documents/dev/langsys5 NODE_EXTRA_CA_CERTS=~/.config/valet/CA/LaravelValetCASelfSigned.pem npm test`. It has no request log by design: a test observes a write only as what the API serves afterwards, through the catalog (`held`) or a block's stored content as the project's seeded user reads it (`storedBlocks`), which is what CONF-1 and CONF-2 require; `hints` covers only the hints the clone stored, which no route returns. `contract-api` pins the answers the contract rows rely on, from the API itself, each "says no" case paired with the condition that permits the same request. `contract-forwarder` is the forwarder's self-test and `contract-reference-lists` the crafted lists', both against a stand-in clone (`tests/helpers/stand-in-clone.ts`), and both are mutation-checked. After changing the directory, run its battery in the isolated copy, then announce the new tree id through the Reviewer.

**Contract-tier tests drive the real SDK against the API.** `contract-write-lane` and `contract-hint-lane` run `LangsysApp.init` with real `fetch` against it, through `tests/helpers/sdk-session.ts`, and assert only on what the API serves afterwards or on what `t()` renders. An absence is evidence only where the API would have accepted the action: it refuses a read-only session's write and declines a writer's hint on its own, so "the SDK did not send" and "the SDK sent and was refused" look identical. Those cases use capability drift — the SDK learns it must not act, then its case moves to another address of its own, where the key's allow-list makes the API accept — and each carries a control showing the API stores the same action from a session that may act. A "never attempt" clause the API cannot see at all is proven at the transport seam instead, in `never-attempt`, and so is one the API offers no drift for: a key's permission to report cannot change mid-session, so HINT-9's "nothing sent" is counted at `fetch` on a key of the same type, beside its permitted case on the clone, and a project that already holds an earlier key shows nothing, so TOK-1's "only the current key registers" is counted there too. `contract-reference-reads` grades the reference lists (REF-1) the same way, over a case's crafted lists, which name each list in the display locale through ICU, so every case asserts which list came back; a list held is shown by giving the case new lists and getting the old list back, and only a refused display locale and an unconfigured core, which the fixture never sees, are counted at `fetch`. `contract-icu` reads a promoted plural through `t()`, which the API serves as ICU only to a client that sends the capability header (ICU-5). `contract-served-block`, `contract-block-content` and `contract-phrase-exclusion` need a DOM, so they run under happy-dom with its same-origin policy off (a file-level `@vitest-environment-options`); `contract-served-block` drives `LangsysApp.init` itself to keep the locale store a switch goes through. happy-dom computes no inherited or positioned style, so the computed-style capture in a block's `content` is pinned against a stand-in for the cascade; when it changes, measure it in a real browser too (headless Chrome over an esbuild IIFE bundle of `tokenizeElement`). The session helper resets the singleton's state between sessions, `ready()` included, since a session is a fresh page whose first catalog has not settled; a new piece of per-session state in `Translations` belongs in its reset. Its `until()` polls the API once a second, inside the `api` throttle of 120 requests a minute per address.

**Mutation batteries run in an isolated copy, never in this working tree.** The bindings and JS Server load this repo through a symlink, so a battery that rewrites `src/` or rebuilds `dist` in place voids every consumer's run for as long as it lasts, even when each restore is byte-exact. Copy the tree (`rsync -a --exclude node_modules --exclude .git --exclude dist`), symlink `node_modules` into the copy, then build and mutate there. Fleet norm. **Guard the copy path**: if the sync fails, abort — do not let `cd` fall through. A battery once ran in the working tree because the scratchpad script had been cleaned away and the failure was not checked. A mutant measured over the whole suite in a copy with no `dist` also fails the files that read the build (`grant-documentation`, `ssr-strategy-isolation`, `marker-exports`, `pure-subpath`, `import-build`, and `no-private-fields` outright), so build in the copy, or count the mutant against an unmutated control run of the same copy. A battery that reads vitest's summary must strip its colour escapes: in a terminal, a maiTerm stack service included, vitest colours its output even when captured, so a `Tests` line read raw never matches. A mutant run with no tally is broken, never a survivor, and a control that is not green aborts the battery.

Integration testing still happens by hand via `example/index.html` or by exercising the file:..-linked Svelte SDK.
