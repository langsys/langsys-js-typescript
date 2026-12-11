# Changelog

The releases after 0.7.7 are described in their GitHub releases, at
https://github.com/langsys/langsys-js-typescript/releases. Every merge to `main` is released with
the notes it carries, so this file holds the versions up to 0.7.7 and nothing later.

## 0.7.7 - 2026-12-09

### What's new

- **`langsys-import` keeps the translations an app already has.** Before an app on i18n keys deletes its other languages' files, `npx -p langsys-js-typescript langsys-import --source locales/en.json --target es-es=locales/es.json` registers each key's phrase, the one `t()` registers for that key, together with the same key's translation in each target locale, which the API stores as human translations. It runs in Node, since it needs a key that can write. A target value that is missing, empty or not converted is listed and left for machine translation, as is anything past the organization's human-translation word limit, which the command counts; a source value the conversion cannot express registers as written and is listed with its file. A locale the project does not target, its base locale included, stops it before any phrase is sent. `--dry-run` lists what would be sent with no key. The function behind it is `importLegacyTranslations()` from the new `langsys-js-typescript/import` entry, with `planLegacyImport()` for the dry run and `LegacyImportError` for what it refuses. That entry is in neither the main entry nor the browser build.
- `createLegacyKeys()`'s resolver lists its keys with `keys()`: every key the files hold, once, in file order.

- **A legacy key prints its numbers as plain digits.** With `legacyKeys` set, whatever a key hit renders, its source or its translation, prints its number params as i18next and vue-i18n print them: `© {{year}}` with `{ year: 2026 }` shows `© 2026` in every locale, never `© 2,026`, and a plural's `#` with a count of 1234 shows `1234` while still selecting its branch. A call that is not a key hit, a miss included, formats numbers for the locale, as before. `interpolate()` takes this as the `plainNumbers` option: a plain `{n}`, an unstyled `{n, number}` and `#` print `String(n)`, and a styled number argument and a date format as without it.

- **A catalog held is revalidated instead of downloaded again.** The API answers a catalog with an `ETag`, and the core keeps it beside the catalog: in a browser it is saved in `localStorage` as `langsys:translations-etag:<projectid>:<locale>`, beside `langsys:translations:<projectid>:<locale>`. The next fetch of that catalog sends it as `If-None-Match`. While nothing has changed the API answers `304 Not Modified` with no body, the catalog held keeps serving, and the session's write decision and discovery setting are read from the `304`'s headers (`X-Langsys-Write-Enabled`, `X-Langsys-Discovery-Base-Locale-Only`); a `304` without the write header is not write-enabled. A catalog that changed is answered in full and replaces the one held, with its own `ETag`. A returning visitor whose catalog has not changed downloads none of it, and the API meters a `304` at two units, against about one per kilobyte of catalog.
  - Only a catalog held whole, as the API answered it, is named by its `ETag`. A catalog seeded, loaded from a snapshot, or set by a binding through `sTranslations.set`, has none, so its next fetch downloads it in full. The core's own changes to the catalog it holds (phrases and blocks it has just registered) keep it.
  - The `ETag` is saved only once its catalog is: a catalog that fails to save, as one can when `localStorage` is full, leaves no `ETag` behind to name an older copy.
  - A server's request scopes share a catalog for a minute, as before. After the minute the next scope names it by its `ETag`, and a `304` keeps the same catalog for another minute. A catalog with an `ETag` is held for this until no scope has asked for it in ten minutes; one without is dropped after its minute.
  - On a server, a failed catalog fetch opens a window for that key and locale, 3 seconds doubling on each failure in a row up to 5 minutes, as in a browser. Inside it scopes are answered without fetching, so an outage costs one failing request per window, not one per render. They render from the catalog held when there is one, else source text, and record no misses.
  - `LangsysAppAPI.getTranslations(locale, { etag })` sends `etag` as `If-None-Match`, and answers `notModified: true` for a `304`, with the flags its headers carry and the `ETag` it goes by. A `304` to a request that sent no `etag` leaves nothing to keep, so it answers as a failure. A full answer carries its `ETag` as `etag`. An `ETag` is kept and sent only when it is visible ASCII of at most 1024 characters. The types are exported as `CatalogFetchOptions` and `CatalogResponse`.

## 0.7.6 - 2026-12-05

### Fixed

- **The README, the skill and the `postDiscoveryHint` hover text no longer say a visitor's report registers nothing.** On an `ip_write` key, Langsys renders a reported page from addresses every such key trusts, and the page's own SDK registers what it shows, so a public site's content registers from ordinary visits. They now say when that happens (the project's website URL is set and the page is on it, the project machine-translates new phrases, it has credit, and the page needs no login), what one render reaches (one anonymous page load with a US English browser that scrolls to the bottom and clicks nothing, at most 60 an hour per project; a page that redirects, a language prefix included, is treated as behind a login), and that a `read` key's report is only recorded. Found by the langsys-skill agent.
- **A phrase rendered before `init()` and again after it is registered once, not twice.** A miss before `init()` was queued under no project and the same phrase after it under the project, so the queue held two items for one phrase, and the flush, which names the current project on everything it sends, sent both. The first project configured now takes over the misses recorded before it. Reported by the Vue binding's agent, on pages that render while `init()` is starting.

## 0.7.5 - 2026-11-25

### Fixed

- **The README and the skill say when a sentence is two phrases in the source language itself.** A sentence that differs before any translation, one that says his or her or names iOS or Android, is a phrase for each, chosen in code, as a sentence that says something different at zero is: `isIos ? t('Update the app from the App Store.', 'Settings') : t('Update the app from Google Play.', 'Settings')`. Langsys makes the forms each language needs for one sentence, never a choice the source text makes. The skill says it in its rules (rule 2), its invariants (invariant 3) and its interpolation page. The editor hover text for `isICU` and `findUnusedParamKeys` describes the ICU a translation holds and shows no phrase written as ICU. Only documentation changed; the code is the same as 0.7.4's.

## 0.7.4 - 2026-11-13

### Upgrading from 0.7.3

- **`EncodedRichText.earlier` is a list.** It held one key, the one a phrase holding an excluded element had before 0.7.0. It now lists every key an earlier version registered such a phrase under, newest first, each with its `phrase`, `slots` and `values`, and is absent when there is none. To do: if you read it, take `earlier[0]` for the newest key, or go through the list.

### What's new

- **The attribute a nested host names its own category with is exported**: `CATEGORY_MARKER_ATTR` (`data-ls-category`) and `CATEGORY_MARKER_ATTRS` (with langsys-php's `data-langsys-category`), from the main entry and `/pure`, beside the other marker attributes. A binding that builds a nested `Phrase` or block host with a category of its own writes the name the core reads.
- **Server messages can move to another category without losing their translations**. Set `messagesPreviousCategory` in `init()` beside `messagesCategory`, to the category the server registered its templates under before (`''` if they had none), the same as the server's setting. `renderServerMessage` then calls `t()` with `inCategory(messagesCategory, { previousCategory })`, so a template not yet translated under the new category renders the old category's translation, and falls back to the entry's `message` only when neither has one. Whether a template is registered is still decided under the new category alone: a template the catalog lacks there registers under it with `previous_category`, so the API moves its translations. Once the catalog has the templates' translations under the new category the option has no effect and can be removed. It belongs to the configured category: a `category` passed to `renderServerMessage` that differs from `messagesCategory` names no move, so a binding that forwards that argument renders such a message under its own category alone. Nothing changes when it is not set.

### Fixed

- **A number in a plain placeholder of an ICU translation is formatted for the locale.** Once a translation was ICU, a plural or a gender `select`, a plain `{n}` given a number rendered it as JavaScript writes it, `1234.5` where German reads `1.234,5`, and so did a count written as `{count}` inside its own plural rather than as `#`. The same `{n}` outside ICU was formatted, and the server adds ICU to a translation per language, so an app could not tell which of its sentences would lose the formatting. Every plain argument given a number (or a bigint) now formats with `Intl.NumberFormat` in the catalog's locale, as it does outside ICU and as langsys-php does from 2.2.2. A number passed as a string is still written as given, and so is a name the phrase also selects on (`{n, select, …}`), as langsys-php 2.2.2 writes it. A phrase the formatter fails on, such as one with a tag the caller passes no handler for, renders the same way. Found by the langsys-skill agent.
- **The text after a `<plaintext>` start tag is never translated**. It was read like any other element's text. A browser reads everything after `<plaintext>`, to the end of the document, as text and shows it as written, while server parsers read it as markup or as raw CDATA, so the SDKs could not agree on its id, and a translation written into it would be served as live markup. It now joins `<script>`, `<style>`, `<template>`, `<noscript>` and `<math>` in `NON_TRANSLATABLE_ELEMENTS`, on every path: a `Translate` block, `renderBlock` and `registerBlock`, and a `Phrase` or phrase host, where it is one empty markup pair, renders its own content as given and has no param filled inside it. The `custom_id` of a block that holds one changes, and so does the key of a phrase that holds one. That phrase still renders a translation stored under either key it had before, 0.7.0 to 0.7.3's or the one from before 0.7.0, the newer first, and registers only the new one; `EncodedRichText.earlier` lists those keys, newest first. The element is obsolete in HTML, so few pages have one.

## 0.7.3 - 2026-11-09

### What's new

- **Content can move to another category without being translated again** (spec MOVE-1 to MOVE-5). Category is part of a phrase's identity, so a `t()` call or block moved into a better category used to register as new content, which Langsys translated and charged for again. Name the category it was registered under before, and the API copies the old item's translations to the new one and retires the old item, which released app versions keep being served:
  - `t('Buy now', inCategory('Checkout', { previousCategory: 'Header' }))`, with `inCategory` going where the category goes. `''` means the content had no category.
  - `previousCategory` on the `Translate` and `Phrase` options and on `renderBlock`'s and `registerBlock`'s options.

  It is sent once, as `previous_category` on the registration a miss triggers, and is never part of a `custom_id`, a catalog key or deduplication. Until the catalog has a translation under the new category, the previous category's entry renders, so the first deploy after a move shows no source text. `renderBlock` marks a host it filled from the previous category with `data-ls-previous-contentblock` or `data-ls-previous-category`, and a hydrating `Translate` or `Phrase` reads the mark, so the served translation stays and follows a locale switch. A nested host naming its own category names its own previous category with `data-ls-previous-category`. With `debug` on, a call that still renders the text in the old category while another moves it is reported once. Nothing changes for code that doesn't use it, and an API from before this feature ignores the field.

### Fixed

- **A catalog is cached only under its own locale.** A catalog seeded for one locale while the user's locale store held another (`seedCatalog(catalog, 'es-es')` before `init()`, or `init({ initialTranslations, initialTranslationsLocale: 'es-es' })` with a store holding `it-it`) was saved in `localStorage` as the other locale's catalog. While catalog fetches kept failing, an outage or a device offline, every later visit served Spanish as Italian until a fetch succeeded. Seeds, snapshots and fetches now name the locale of the catalog they publish, and the cache saves a catalog only under that locale's key. A binding that seeds with `sTranslations.set(catalog)` followed by `currentlyLoadedLocale.set(locale)` is covered too: setting the loaded locale names whose catalog it is, and a plain write already saved under another locale's key is undone. The seeded catalog still renders until the user's locale loads, as before. Found by the Svelte binding's agent.

## 0.7.2 - 2026-11-06

### Fixed

- **The skill and the README say never to write ICU.** Write the sentence flat with its `{placeholders}`, `t('You have {count} new messages', 'Inbox', { count })`, and Langsys makes each language's plural and gender forms, the base language included. A sentence that says something different at zero is its own phrase, chosen in code. The skill says it in its rules (rule 2), its invariants (invariant 3) and the first section of its interpolation page, which also says when the base language gains its plural forms, and no example writes a plural by hand. Only documentation changed; the code is the same as 0.7.1's.

## 0.7.1 - 2026-10-30

### What's new

- **An agent skill ships in the package:** `skill/`, the `langsys-typescript` skill, describes this core for coding agents and is what every Langsys JavaScript binding's skill builds on. `npx langsys-skill install` gives an agent the Langsys skills, this one included.

### Fixed

- **The README's `detectPreferredLocale` example matches against the project's locales.** It built `supported` from `getLocalesFlat()`, every locale the API knows, so nearly any header matched a locale the project doesn't have and its catalog request answered 422.
- **The README says which sessions register content.** A read-only session reports the page's URL, which Langsys records, and registers nothing. Content registers only from a session that can write. For a public site with an `ip_write` key, that is a browser at an address on the key's allow-list (such as your own machine, a staging server or a crawl you run), a server rendering from an allow-listed address under `ssrTokenStrategy: 'server'`, or a signed-in user's session holding a write grant.
- **The type documentation says which sessions register content,** as the README does. The editor hover text for `postDiscoveryHint`, `WriteGrant` and `writeEnabled` says a read-only session's report gives Langsys the page's URL and registers nothing. Only documentation comments changed; the code is the same as 0.7.0's.
- **The README states `'auto'`'s threshold for each path.** A request scope's `close()` sends the render's misses when there are fewer than 5, and otherwise leaves them all to the client. A render without a scope sends the first 5 from the server and leaves the rest to the client. It said "≤5" for both.
- **The README says a failed `init()` also logs.** A wrong key, a wrong host or an unreachable server throws nothing. Besides what `init()` resolves, it shows as a `Langsys` warning or error in the console.

## 0.7.0 - 2026-10-22

### Upgrading from 0.6.x

- **Write capability is the server's decision.** 0.6.x registered content whenever the key type was `write`; 0.7.0 registers only while the server's answer says `write_enabled: true`, and an answer without it counts as `false`. To do: make sure the server makes your session write-enabled, with a `write` key, an `ip_write` key from an allow-listed address, or a write grant.
- **Read-only sessions report page URLs for discovery** where the key's `auto_discovery` policy allows it, never the page's text; 0.6.x sent nothing. Nothing to do.
- **Some content-block ids and `<Phrase>` keys move**, through the changes marked *(moves ids)* or *(moves keys)* below. A moved block or phrase re-registers and shows source text until it is translated again, except a `<Phrase>` holding an excluded element, which keeps rendering its earlier translation. To do: nothing, except that vanilla code must construct a nested block's `Translate` first.
- **Locale identifiers are lowercase:** `canonicalizeLocale` and `currentlyLoadedLocale` give `en-us` and `zh-hant-tw`, where 0.6.x gave `en-US` and `zh-Hant-TW`. To do: compare against the lowercase form.
- **`registerContentBlock` no longer reports a skip as success:** it resolves `{ status: false, skipped: true, reason }` for a skip and `{ status: false, reason, errors }` for a failure. To do: treat only `status: true` as stored.
- **The cached catalog is keyed by project and locale**, as `langsys:translations:{projectid}:{locale}`, so a page never shows another locale's or project's cached text. Nothing to do: the first load after upgrading fetches once more, and the old `translations` entry is removed.
- **`detectPreferredLocale(header, supported)` returns `false` when nothing in `supported` matches**, not the user's own first preference. To do: add a fallback, as in `… || 'en-us'`.
- **An unconfigured client rejects explicit writes:** without credentials, `LangsysAppAPI.post`, `put`, `patch`, `delete` and `createTranslatableItems` reject with `LangsysConfigurationError`, and a refused `init()` forgets the credentials an earlier one accepted. To do: write after a successful `init()`, or catch the error.
- **`TFunction` has a template-tag signature,** `(strings: TemplateStringsArray, ...values: unknown[]) => string`, so a function you type as `TFunction` yourself, such as a test double or a wrapper, no longer compiles unless it accepts that call. To do: accept it, or cast with `as TFunction`.

### What's new

#### Write capability and discovery

- **`writeEnabled` and `autoDiscovery` signals** expose the server's write decision, re-read from every catalog answer, and the key's reporting policy.
- **Write grants** (`writeGrant` in `init()`, or `setWriteGrant()` later) let the server make a signed-in user's session write-enabled.
- **A one-time warning when a `write` or `ip_write` key cannot write**, shown outside debug; a `read` key stays silent.
- **Misses and blocks recorded before the server answers wait for its decision**, even a block mounted before `init()`.
- **Missing phrases are coalesced for 400 ms**, sent within the server's batch limit, retried with back-off after a failure, and flushed with `keepalive` when the page is hidden.
- **Discovery reports a page once per browser session**, after a random 5 to 30 second delay, without tracking parameters, and never a URL that carries a credential.
- **`notifyNavigation()`** re-checks content that stays mounted across a route change, so its misses count for the new URL.
- **`discovery_base_locale_only`**, a project setting, limits registration and discovery to the base locale.
- **`data-ls-resolved`** on an element marks text a server already translated: nothing inside it is registered or reported.
- **A one-time warning when a write grant turns off server-side collection.**

#### Content blocks

- **Code and notation are no longer harvested** *(moves ids)*: the contents of `<script>`, `<style>`, `<template>`, `<noscript>` and `<math>`. `<svg>` text is still translated.
- **Attribute values collapse whitespace as text does** *(moves ids)*, and twelve attributes join the list: `data-confirm`, `data-tooltip`, `data-title`, `data-content`, `data-original-title`, `data-bs-title`, `data-bs-content`, `data-loading-text`, `data-success-message`, `data-warning-message`, `data-empty-message`, `data-placeholder`.
- **C0 control characters are removed** *(moves ids and keys)* from text, attributes, `<Phrase>` strings and `t()` keys: U+0001 to U+0008, U+000B, U+000C and U+000E to U+001F.
- **A nested content block is its own block** *(moves ids)*: an element carrying `data-ls-contentblock` gives the enclosing block none of its words and is never overwritten by it.
- **A unit whose one token sits beside excluded content is a phrase** *(moves ids)*, as `<p>Hello <script>…</script></p>` registers `Hello`.
- **`<Translate>` registers the content it settles on** *(moves ids)*: it waits until its structure has been quiet for 500 ms, so a fallback shown at mount never registers.
- **A stamped `data-ls-contentblock` id is the block's id** *(moves ids)*, adopted without registering inside a resolved scope.
- **`Translate` stamps its host with `data-ls-contentblock`**, and every marker constant is exported from both entries.
- **Unmanaged marked hosts inside a `<Translate>` become units:** a `data-ls-phrase` host registers as one phrase, a block declaration as its own block.
- **Content-block ids written by older versions and by the other Langsys SDKs keep resolving** on lookup; registration uses only the current id.
- **`generateCustomId` treats `__uncategorized__` as no category.**

#### Phrases and variables

- **A marked variable registers as a placeholder:** `<!--ls:name-->Ana<!--/ls-->` or `data-ls-param="name"` reads as `{name}`, so every user shares one phrase. See the README's "Variables in registered text".
- **`derivePlaceholderNames`** names placeholders from source expressions for binding transforms, beside `snakeCase` and `VAR_PARAM_ATTR`.
- **`register: false`** renders from the catalog and registers nothing; `warnUnregistered` notes it at debug level.
- **`t` is also a typed template tag:** ``t`Hello ${{ name }}` `` registers `Hello {name}`.
- **An excluded element in a `<Phrase>` is an empty markup pair** *(moves keys)*, so a value inside `translate="no"` no longer makes one phrase per user.
- **Debug notices** name an argument a gendered translation defaulted, and a phrase ending in an ellipsis.
- **`localeHeaders()`** gives `{ 'Accept-Language': … }` for the current locale, for your app's own API calls.

#### Reference lists

- **Locale, country, dial-code and currency lists are held per display locale**, shared between concurrent calls and read from the API's current routes; 0.6.x re-read some on every call and held others for one locale.
- **A failed list read answers empty** and waits 3 seconds, doubling to 5 minutes, before trying again; a malformed display locale is refused with a warning.

#### Server rendering

- **`langsys-js-typescript/pure`**, a side-effect-free subpath with the core's ids, tokenizing, locale, interpolation, snapshot, legacy-key and server-message functions, for servers and build tools. See the README's "The `/pure` subpath" for the list.
- **`LangsysApp.seedCatalog()`** publishes a server-rendered catalog synchronously, before `init()`, so the first paint carries translations.
- **Request scopes** (`createRequestScope`, `run`, `enter`, `close`, `setRequestScopeStorage`) keep each visitor's locale, catalog and misses apart on a server, under the scope's own credentials when given. See the README's "Rendering on a server: request scopes".
- **`scopeFromSeed`**, `currentRequestScope` and `clearSharedCatalogs` complete the scope API.
- **Content blocks without a DOM:** `renderBlock`, `registerBlock`, `tokenizeTree`, `applyRendered`, `blockNodesOf`, `serializeTree` and `warnUnrenderedBlock`.
- **A block the server translated switches locale on the client** from its source.
- **`LangsysApp.loadSnapshot()`** loads a catalog snapshot synchronously; an edited file is refused with a `SnapshotError`.
- **`resolveServerMessages` and `renderServerMessage`** translate the messages a Langsys server SDK attaches to a framework's error body.
- **`interpolate` options and `defaultedArguments`** hand its notices to a host's own logger.

#### Migration from other i18n libraries

- **`legacyKeys` in `init()`** resolves keys from your kept `i18next`, `vue-i18n` or `plain` files and registers their converted values, and a key with params typechecks. See the README's "Migrating from i18n keys".

#### Configuration and platforms

- **`LangsysApp.isConfigured()` and `requireCredentials`:** without credentials `t()` renders source text and sends nothing, or throws `LangsysConfigurationError` when credentials are required.
- **`apiUrl`** in `init()` points the SDK at another API host.
- **A `./browser` build** inlines every dependency for a page with no bundler, and `langsys-js-typescript/package.json` resolves.
- **`setPersistStorage` and `setTeardownSignal`** give hosts without `localStorage` or `document`, such as React Native, a catalog cache and a teardown flush.

### Fixed

- **`Phrase` and `Translate` no longer hang** after a refused `init()` or authorization; they show source text.
- **`Translate` re-renders on a catalog change**, and no longer overwrites the elements in single-token content, `<img alt>` and `<input placeholder>` included.
- **Translated `<Phrase>` and `<option>` text goes into the existing nodes**, and an `<option>` follows every locale switch.
- **ICU phrases render correctly:** one with no params shows its `other` branch, a Date or boolean param is written as text, a quoted element renders as itself, and one the formatter rejects still renders, with a warning.
- **`%name%` placeholders resolve when rendering, and `<name>_gender` params typecheck**; `findUnusedParamKeys` counts both as used.
- **`interpolate(template)` without params no longer throws**, and a phrase shaped like a 32-character hex id registers.
- **A failed catalog fetch is not repeated on every locale emission**, a switch mid-load shows the new locale, and a first visit waits for its catalog before registering.
- **An API outage triggers no re-registration**, and a registration answered after a locale switch keeps the new locale's translations.
- **A historical content-block id is used only when its stored block holds the same phrases.**
- **A content block has one registration request in flight per project and API key**; 0.6.5 sent one per `<Translate>` over it. An answer that arrives after a re-init under other credentials marks nothing known, so the block registers under the new project too.
- **A block's registered `content` is its host's children**, inlining only the styles that differ from a bare element; 0.6.5 stored the host itself.
- **`en-US-POSIX` canonicalises to `en-us-posix`**, the code the API holds, not `en-US-u-va-posix`.
- **A catalog answer with a non-category member no longer crashes the fetch.**
- **The flush timer runs only while something is queued**, not every 3 seconds forever.
- **React Native persists the catalog and logs readably.**
- **`getLocaleName` tells data not yet loaded from a locale not found.**

Gianluca Capra found several of these fixes (PRs #2 and #3, issue #5).

## 0.6.5 - 2026-08-16

### Added

- **Debug warning when a locale tag is not valid BCP 47.** `canonicalizeLocale` falls back to best-effort casing rather than throwing, which is the right behavior — but the return value cannot signal that it happened: a best-effort string is indistinguishable from a successfully canonicalized one. So a typo'd config locale degrades to a silent failed catalog lookup, and the app renders base language, which is exactly what a legitimately-untranslated locale looks like. Nothing downstream can tell the difference, so the warning is emitted where the information still exists. Behavior and return values are unchanged; silent in production.

  Found by applying a predictive form of a pattern this release series kept hitting, contributed by the Svelte binding: **look for any fallback whose output is drawn from the same value space as its success output.** That makes the class searchable by inspection rather than discoverable by tripping over it — null-as-zero, empty-string-as-absent, best-effort-locale-as-canonical.

## 0.6.4 - 2026-08-16

### Fixed

- **A missing ICU argument no longer dumps the message source to the page.** `intl-messageformat` throws when an argument is absent, and the fallback ran the simple interpolator — whose pattern deliberately cannot match an ICU slot, so the entire construct passed through untouched. A phrase promoted to `{name_gender, select, …}` rendered as literal ICU source in front of users.

  This is reachable with no caller mistake: langsys-ai's ICU promoter *introduces* a select argument the source phrase never had — a plain `{name}` becomes `{name_gender, select, …}` in gendered target locales. The application cannot supply `name_gender`; it doesn't exist in the phrase the developer wrote, and nothing tells them the target grew one. Every app translating into a gendered locale hits it.

  Recovery, agreed with `langsys-php` so a shared catalog cannot render two different sentences for one input:

  | slot | missing-argument behavior | outcome |
  |---|---|---|
  | `select` | take the `other` branch | a correct sentence — `other` is what an unknown gender should render |
  | `plural` | take `other`, render `#` as `{argName}` | sentence survives with a visible gap; nothing can be inferred for a count |
  | `{name}`, `{n, number}`, dates | render as `{argName}` | matches the simple path's rule that unknown keys stay visible |

  The asymmetry is deliberate: `select` is genuinely recoverable, `plural` is only made less bad. Arguments that ARE supplied are untouched and recursed into, so a missing argument nested inside a satisfied branch still recovers. `plural`/`select` without an `other` branch is malformed ICU and is left alone, falling through to the simple path as before.

  **A `null` argument counts as missing**, matching `langsys-php`. It doesn't throw — `intl-messageformat` coerces null to `0` — so `{count, plural, …}` rendered `0 items`. That is worse than it looks: a genuine `0` also renders `0 items`, so a bug and valid data became indistinguishable, in the output, in a screenshot, and in a bug report. A real `0` still renders `0 items`; only null and absent produce `{count} items`.

  Found by `langsys-php` from a report against their SDK; both implementations had it, by different mechanisms. Verified against their shipped v1.3.1 behavior, including a nested case where an *unsatisfied* branch's missing argument correctly costs nothing (`{g, select, f {Ella} other {{n, plural …}}}` with `g='f'` renders `Ella`).

## 0.6.3 - 2026-08-16

### Fixed

- **`<select>` option text was harvested twice, diverging `custom_id` from every other Langsys SDK.** A `<select>` special case pushed each `<option>`'s text, and the ordinary text-node walk then pushed it again — `<option>` cannot contain elements, so the walker already covered it. Any content block containing a `<select>` therefore produced `["S","S"]` where `langsys-php` produced `["S"]`, and had a different `custom_id` in the two SDKs since before either was audited. The fixture suite could not see it: those fixtures are synthetic token lists that never touch a DOM.

  **Migration is automatic and lookup-only**, extending the mechanism 0.6.0 introduced. Three historical id shapes are now tried before registering:

  | tokens | hash | registered by |
  |---|---|---|
  | corrected | corrected | 0.6.3+ (current) |
  | legacy (duplicated) | corrected | 0.6.0 – 0.6.2 |
  | legacy (duplicated) | legacy | before 0.6.0 |

  Registration always uses the corrected id, so the legacy-keyed population can only shrink. Content without a `<select>` is unaffected — its token list is identical either way, so nothing needlessly rebases. Without this fallback the upgrade would have been silent in the worst direction: a dropdown quietly reverting to source text, with nothing erroring to explain it.

- **`legacyTokenizeElement(element)`** — the pre-0.6.3 token list, exported for migration tooling. Lookup-only; never register under an id derived from it. Deprecated on arrival.

### Added

- **Four standard attributes are now harvested: `label`, `aria-description`, `aria-valuetext`, `aria-roledescription`.** `langsys-php` harvests a superset of our list; diffing the two showed nothing JS-only and 16 PHP-only, of which these four carry real user-visible text. `label` is what a user reads in a `<select>` picker (`<option>`, `<optgroup>`, `<track>`) and is invisible to sighted testing that only inspects option text; the three ARIA attributes are read aloud by screen readers, so leaving them untranslated degrades accessibility specifically for the users least able to work around it.

  The remaining twelve PHP-only attributes are framework conventions (Bootstrap `data-bs-*`, Rails-style `data-confirm`, loading/notification text) and are deliberately **not** mirrored — they're written by server-rendered templates, and a JS app renders those strings through its own components.

  **Note:** a content block containing one of these attributes now yields a different token list, and therefore a different `custom_id`. Such blocks re-register and their existing translations orphan. The 0.6.0 legacy-id fallback cannot help here — it re-hashes the *same* tokens, and this changes the tokens themselves. Affected population is only blocks that use these four attributes.

## 0.6.2 - 2026-08-16

### Added

- **`data-notrans` is now honored as an alias for `translate="no"`.** `langsys-php` accepts it as an author-facing opt-out, for hosts whose templating strips unknown bare attributes or where `translate` collides with another tool — and it survives into `translatePage()` output. On SSR handoff there is one DOM, so content an author marked "do not translate" was being extracted and registered by whichever SDK walked it. Presence is intent; an explicit `"false"`/`"0"` opts out of the opt-out, compared after trimming. `translate="no"` is now matched case-insensitively too, also mirroring PHP.
- **`isTranslationExcluded(element)`** — exported alongside `isPhraseMarked`, for wrappers that tokenize through their own templating rather than delegating to the DOM class.

### Fixed

- **Phrase-marker values are trimmed before comparison**, so `data-langsys-phrase=" false "` opts out like `="false"` does. This matched `langsys-php` at the time it shipped; auditing the difference showed the gap was drift — their exclusion check gained a trim their phrase check never did — and they normalized on their side, so both SDKs now trim in both places. `isPhraseMarked` is also the method name in both SDKs now, so the correspondence is checkable at a glance.

### Notes

- Asking `langsys-php` whether to mirror `data-notrans` rather than implementing against their code surfaced a bug on their side: their truthiness test was inverted at both ends — bare `data-notrans` did nothing, while `data-notrans="false"` excluded. Had this been implemented from their source as it stood, it would have faithfully reproduced that. Their fix landed first; this mirrors the corrected semantics.

## 0.6.1 - 2026-08-15

### Fixed

- **`data-langsys-phrase="false"` / `="0"` are now honored as opt-outs.** 0.6.0 taught the tokenizer to skip subtrees carrying `langsys-php`'s keep-together marker, but matched on attribute presence alone. PHP's `hasPhraseAttribute()` treats presence as intent *while letting an explicit off value opt out* — so we skipped subtrees the author had deliberately un-marked, leaving that content translated by neither SDK. Matching is now value-aware and case-insensitive, mirroring PHP exactly.

  Found by reading `HtmlParser.php` rather than trusting a summary of it — the same second-hand-documentation error this class of bug keeps producing.

## 0.6.0 - 2026-08-15

### Fixed

- **`md5` now agrees with a standard UTF-8 MD5 for all input.** It packed UTF-16 code units straight into byte lanes, so it matched a real MD5 only for ASCII. Two consequences, both confirmed against the published 0.5.0 build:
  - *Cross-SDK divergence (certain, universal).* Every non-ASCII content block received a different `custom_id` in the JS SDK than in `langsys-php`, which hashes UTF-8 bytes. Any project rendering the same block through both SDKs got two catalog entries for one block.
  - *Self-collision (real, rare).* A character's high byte was OR-ed into the neighbouring byte lane, vanishing whenever that lane already carried those bits — so `"éa"` and `"ǩa"` hashed identically, as did `"Café"`/`"Cafǩ"` and `"Don’t"`/`"Don<0x19>t"`. Distinct content blocks could share one `custom_id`, letting one block's translations serve another's content. A 20,000-phrase scan of realistic copy found no collisions, so reaching one needs a specific pairing — but the failure mode is silent and wrong when it happens.

  The message bit-length was also a code-unit count rather than a byte count, so astral characters (`😀`) mis-lengthed the message independently of the packing bug.

  **Migration is automatic and lossless.** `Translate` now resolves a content block against the corrected id first and falls back to the legacy id when that misses, so blocks registered by an older SDK keep serving their existing translations instead of orphaning. The fallback is **lookup-only** — registration always uses the corrected id, so the legacy-keyed population can only shrink. **Pure-ASCII ids are byte-identical to before**, so only non-ASCII blocks are affected at all.

  Found by the `langsys-skill` and `langsys-php` agents; the collision mechanism and the JSON-offset dependency below were established jointly with them.

### Added

- **`md5Legacy(input)`** and **`generateLegacyCustomId(category, tokens)`** — the pre-0.6.0 hash, exported for migration tooling and cross-SDK reconciliation. Lookup-only; never register new content under these. Deprecated on arrival, to be removed once catalogs have been rebased.

### Notes

- Collisions are a property of the **final hashed string**, not the phrase: `JSON.stringify` shifts every character's offset, so a pair that collides standalone may not collide once wrapped, and changing `category` moves every character into different lanes. Reason at the `generateCustomId` level, never at bare `md5()`.

## 0.5.0 - 2026-08-14

### Changed (breaking, types only)

- **`PhraseOptions.params` is now `Record<string, ParamPrimitive>`**, matching `TranslateOptions.params` and `t()`. It was `Record<string, unknown>`, which allowed values — objects, arrays, functions — that interpolation can only render as `[object Object]`. No runtime behavior changes; this is a compile-time narrowing that surfaces those calls as errors instead of silently rendering garbage. `Phrase.setParams()` now also accepts `undefined`, matching `Translate.setParams()`.

  **Impact — two distinct cases.** First, and most visible to application code: **passing an object or array as a param value no longer compiles** (`params={{ user: someObject }}`). That code was already broken at runtime — interpolation could only render it as `[object Object]` — so this converts a silent bug into a build error, but it does bite at build time. Second: code typing its params as `Record<string, unknown>` and forwarding it no longer compiles, which covered all three framework bindings; the fix there is one line per call site, declaring `Record<string, ParamPrimitive>` (exported from the package root). Usefully, that narrowed declaration compiles against 0.4.x *and* 0.5.0, so wrappers can land it independently of the version bump. Runtime is unaffected throughout — code that skips the type change still *works*, it just fails `tsc`.

### Added

- **`Phrase` is documented in the README for the first time.** It's been exported since 0.1.0 but had no section, so the only documented tool for markup-bearing content was `Translate` — which splits at tag boundaries and is the wrong choice for a sentence. The new section covers the three reasons it exists (grammatical agreement, reordering, phrase-key stability), and the `Translate` section now shows the literal per-text-node split so the trade-off is visible at the point of decision.
- Warning against building phrases with template literals (`` t(`Hello, ${name}!`) ``), which registers every runtime value as its own catalog phrase and pollutes the catalog shared across every Langsys SDK.
- Params doc comments now name the `%name%` markup spelling alongside the canonical `{name}`, including Vue's `{{ name }}` case.

## 0.4.3 - 2026-08-08

### Fixed

- **The params diagnostic no longer names the wrong framework.** 0.4.2's warning hardcoded "the framework compiler (Svelte/JSX)" and the `{key}` spelling, which misdiagnoses Vue users — Vue consumes `{{ key }}`, not single braces, so a Vue developer hitting the warning was pointed at a syntax their framework never touches. The message is now framework-neutral and names both brace spellings.

## 0.4.2 - 2026-08-08

### Added

- **Debug-mode diagnostic for the `{key}`-in-markup mistake.** Writing `{name}` instead of `%name%` inside `<Translate>`/`<Phrase>` content fails silently — the framework compiler substitutes it before the SDK sees the text, so the base locale still renders correctly and only translated locales break. The SDK can't observe the original braces, but the fingerprint is unmistakable: `params` supplied with no matching placeholder in the captured content. When `debug` is on, that now emits a warning naming the offending key and the exact fix. The check re-runs only when the params key-SET changes, so a ticking counter doesn't spam the console, and it's silent in production.
- **`findUnusedParamKeys(texts, params)`** — the underlying detector, exported for wrappers that want the same check around their own rendering. Treats both `{key}` and ICU `{key, plural, …}` as used.

## 0.4.1 - 2026-07-08

### Added

- **`%key%` — markup-safe placeholder spelling for DOM content.** Bare `{key}` written inside `<Translate>`/`<Phrase>` markup is consumed by framework compilers before the SDK ever sees it (Svelte compiles it to an expression; JSX evaluates it). Markup now also accepts `%key%`, which survives compilation as literal text. It's additive — plain `{key}` in vanilla HTML keeps working — and `%key%` is normalized to canonical `{key}` at every capture boundary (content-block tokenizer, `Translate` snapshots, `Phrase` encoding), so the Translation Manager, the wire payloads, and translators only ever see the `{key}` form. Keys are restricted to identifiers (`[A-Za-z_][A-Za-z0-9_]*`), so literal `%` in prose ("20% off", "50% to 60%") can never false-match. `t()` phrases are JS strings with no compiler collision and stay `{key}`-only.
- **`normalizeMarkupPlaceholders(text)`** — the normalizer, exported for framework wrappers that render content-block tokens through their own templating.

## 0.4.0 - 2026-07-08

Params interpolation for the `Translate` DOM class — content blocks can now carry runtime values the same way `t()` phrases do.

### Added

- **`TranslateOptions.params`** (`Record<string, ParamPrimitive>`) — single-brace `{key}` placeholders, same syntax and semantics as `t()`: unknown keys fall through untouched so missing data stays visible, and Number/Date values are formatted per the active locale's CLDR rules. Interpolation applies everywhere resolved text lands in the DOM — content-block text nodes, translatable attributes, `<select>` option text, and the single-text-run path. Untranslated fallbacks interpolate too, and the base locale gets a render pass when params are present, so placeholders never leak into the UI.
- **`Translate.setParams(params)`** — swap params after mount (e.g. a changed count) and re-render, mirroring `Phrase.setParams`. The framework bindings expose this as a reactive `params` prop on their `<Translate>` components: `langsys-js-svelte` ≥ 3.3.0, `langsys-js-react` ≥ 0.4.0.

### Fixed

- Content-block text replacement no longer treats `$`-patterns (`$&`, `` $` ``, `$1`…) in translations or interpolated values as `String.replace` directives — they now render literally.

## 0.3.0 - 2026-07-03

Full CLDR compliance, matching the backend's CLDR migration. Everything rides on the platform's native `Intl` APIs — no new dependencies, no bundled locale data.

### Changed

- **Locale identifiers are now BCP 47 canonical everywhere.** `en-us` → `en-US`, `zh-hant-tw` → `zh-Hant-TW`, `en_US` → `en-US`, legacy aliases resolved (`iw` → `he`). Canonicalization happens at every input boundary (init config, user-locale store emissions, `detectPreferredLocale`, API params), so the canonical form is what goes on the wire and what keys every internal cache. Lowercase locales in existing configs keep working — they're canonicalized on the way in.
- **`detectPreferredLocale` matching is script-aware** via CLDR likely-subtags (`Intl.Locale.maximize()`). `es-MX` matches a supported `es-ES` or `es`; `zh-TW` matches `zh-Hant` and never `zh-Hans` — cross-script fallbacks are refused instead of guessed. Previously matching truncated to the bare language code, which could hand a Traditional Chinese reader a Simplified catalog.
- **Simple `{name}` interpolation formats numbers and Dates per the target locale's CLDR rules.** Numbers go through `Intl.NumberFormat` (`1234.5` → `1.234,5` in `de-DE`); Dates through `Intl.DateTimeFormat` medium date style (previously ISO 8601). Pass values as strings to opt out — e.g. IDs that must not get grouping separators.

### Fixed

- **Style-less ICU arguments (`{n, number}`, `{d, date}`, `{t, time}`) now format correctly.** The ICU detector required a style argument, so these valid ICU forms fell through to simple interpolation and rendered as literal `{n, number}` text.
- Locale equality checks (fetch dedup, country/currency/dial-code caches) no longer miss when the same locale arrives with different casing.

### Added

- `canonicalizeLocale(locale)` — exported BCP 47 canonicalizer, useful when seeding your own `UserLocaleStore`.

## 0.2.3 - 2026-07-01

> Reconstructed retroactively (2026-08-15) from git history — this release shipped without a changelog entry.

### Fixed

- **`ready()` never settled on an SSR-seeded locale, hanging every content-block consumer.** The SSR handoff calls `markLoaded()` to prime the fetch cache so `change()` short-circuits, but `readyResolve()` lived only in `getTranslations()`. With no fetch ever firing, `Translate` and `Phrase` awaited `ready()` forever on the seeded locale and never rendered. Now resolved in `markLoaded()` — a seeded catalog counts as ready — and in the legacy `skipFetch` branch of `change()`, which had the same hole.

## 0.2.2 - 2026-06-24

> Reconstructed retroactively (2026-08-15) from git history — this release shipped without a changelog entry.

### Fixed

- **Switching back to the initial/SSR locale left the previous language on screen.** The init-time locale subscription recomputed `skipFetch` on every settle as `initialTranslationsLocale === locale && !!initialTranslations`. Since `initialTranslations` stays truthy for the whole session, every *return* to the initial locale skipped `change()`'s store updates, so the previous locale's catalog stayed active and the `t` signal never rebuilt. Replaced the persistent skip flag with `Translations.markLoaded()`, which primes the same `lastLoaded` cache `change()` consults: the first settle after the SSR handoff is still a cache hit with no redundant fetch, but switching back later flows through `change()` normally.

## 0.2.1 - 2026-06-12

### Changed

- **Migrated off the deprecated API routes onto the current endpoints.** No public API change — the same `t()`, `<Phrase>`, and `<Translate>` usage now talks to:
    - Reads: `GET /translations?project_id=…&locale=…` (was the deprecated `GET /projects/{id}/translations`).
    - Writes: `POST /translatable-items` with a unified `{ project_id, translatable_items: [{ type: 'phrase' | 'content_block', … }] }` body (was the deprecated `POST /projects/{id}/tokens` and `POST /projects/{id}/content-blocks`).
- Missing-phrase registration now chunks into batches of 200 to respect the `/translatable-items` per-request cap.
- Added `LangsysAppAPI.createTranslatableItems()` as the single write entry point for both phrases and content blocks.

## 0.2.0 - 2026-06-10

> Reconstructed retroactively (2026-08-15). This release shipped without a changelog entry, which is how the reversed `t()` signature survived in `CLAUDE.md` for four months — there was no release note to prompt the update. Details recovered from git history (`v0.1.0..v0.2.0`).

### Changed (breaking)

- **`t()` argument order flipped to `t(phrase, category?, params?)`.** 0.1.0 shipped `t(category, phrase, params?)`; the phrase now comes first and the category is optional. Implemented via overloads that discriminate on the type at position 2 (string ⇒ category, object ⇒ params). This is the single most consequential API change in the package's history and the one most likely to be miswritten from memory: with a placeholder-free phrase, the old order still type-checks, silently registering the category as the phrase. Nothing catches it until someone reads the catalog.
- Narrowed `LocaleSource`; extracted the framework-agnostic content-block helpers (`generateCustomId`, `isContentBlockKnown`, `registerContentBlock`, `tokenizeElement`) so non-DOM wrappers can reuse registration without the DOM mutator.
- Missing phrases are sent with a null category on the wire rather than the `__uncategorized__` sentinel, which is server-internal and must not be sent by clients.

### Added

- **`<Phrase>` and `<DontTranslate>`** — markup-sentinel rich-text handling, so a markup-bearing sentence stays one translatable phrase.
- **ICU MessageFormat** wired through `interpolate()`, with the SDK declaring ICU capability so the server sends raw ICU rather than pre-rendered text.

### Fixed

- Content-block dedup unified, and a `custom_id` hash collision fixed. (Note: the deeper `md5` encoding defect behind that class of collision was not found until 0.6.0.)

## 0.1.0 - 2026-05-19

Initial public release. Framework-agnostic TypeScript SDK for the Langsys Translation Manager — the foundation that `langsys-js-svelte` (and future framework-specific bindings) build on.

### Added

- **`t(category, phrase, params?)`** — the everyday translation function. Phrase is both lookup key and base-language default. Curly-brace placeholders are interpolated from `params`.
- **Compile-time-checked interpolation** via template-literal types (`ExtractParamKeys<S>`, `ParamsFor<S>`, `TArgs<P>`). Missing or extra params keys are TypeScript errors at the call site.
- **`tSignal: Signal<TFunction>`** — reactive primitive that re-emits a fresh `t` on every translations/locale change. Framework bindings subscribe to this for re-render invalidation.
- **`Signal<T>`** — minimal subscribe/set/update/get observable with Svelte-store-compatible semantics. Used internally and exposed for consumers.
- **`Translate` DOM class** — wraps an HTMLElement, walks text nodes + translatable attributes (`placeholder`, `alt`, `title`, `aria-label`, `aria-placeholder`, button/input `value`, `<option>` text, several validation `data-*` attrs), registers content blocks with the Translation Manager, re-translates on locale change. `translate="no"` opts elements out.
- **`LangsysApp` singleton** — `init`, `refresh`, `translationsLoadingPromise`, localized list helpers (`getCountries`, `getDialCodes`, `getCurrencies`, `getLocales*`, `getCountryName`, `getCurrencyName`, `getLocaleName`, `getLocaleNameWithLookup`).
- **`LangsysAppAPI`** — direct HTTP access if you want to bypass the rest.
- **SSR support** — `initialTranslations` / `initialTranslationsLocale` to seed pre-fetched data, `ssrTokenStrategy: 'client' | 'server' | 'auto'` to control when missing tokens are flushed.
- **API key permission auto-detection** — read-only keys skip token creation; write keys auto-register new phrases and content blocks.
- **`detectPreferredLocale(acceptLanguageHeader?, supportedLocales?)`** — browser (`navigator.languages`) and SSR (`Accept-Language`) detection with optional locale matching (exact → language-only → null).
- **`persist<T>(key, initial)`** — Signal seeded from localStorage with SSR-safe fallback to in-memory.
- **`interpolate(template, params)`** — exposed for advanced use cases; handles `{name}` placeholders, Date → ISO 8601 serialization.
- **`Logger` / `logger`** — debug-gated console output with styled grouping in browsers, plain output in Node.
- **`md5`**, **`isEmpty`** — utilities used internally, exported for reuse.
- **Vanilla example** in `example/index.html` — single-file demo showing `LangsysApp.init` and `new Translate(...)` with no framework dependencies.

### Notes

- Zero runtime dependencies. Bundled with [tsup](https://tsup.egoel.dev/) as ESM + CJS + `.d.ts`.
- Targets ES2021. Works in modern browsers, Node ≥18, any bundler.
- Build sizes: ~44 KB ESM, ~44 KB CJS, ~16 KB d.ts.

### Provenance

This package replaces the unfinished port of `langsys-js-svelte` that previously occupied this directory. The architecture is new: the proxy-based `_['Cat']['Token']` access pattern from the Svelte SDK was deliberately replaced with the function-call `t('Cat', 'Phrase', params?)` form so interpolation and (future) ICU MessageFormat plurals fit naturally.
