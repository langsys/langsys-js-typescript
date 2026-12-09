# Migrating from i18n keys, and catalog snapshots

## `legacyKeys`: keep the key files during a migration

An app on i18next or vue-i18n moves to Langsys without rewriting its call sites. Keep the **source-language** file, delete every other language's file, and hand the kept file to `init()`:

```ts
import en from './locales/en.json';

await LangsysApp.init({
    projectid, key, UserLocaleStore,
    legacyKeys: [{ name: 'locales/en.json', format: 'vue-i18n', data: en }],
});

t('checkout.submit');   // → "Pay now", registered under category "checkout"
t('Welcome back!');     // not a key: literal source text, as always
```

`t()` resolves its argument as a key **first**. On a hit, the key's value is the phrase, and **the key itself never reaches Langsys**. So a later codemod can inline the source text and delete the file without moving an id. The key's first segment is the category unless the call passes one.

Each file is a `LegacyKeyFile`:
- `name`: what errors and warnings report;
- `format`: `'i18next'`, `'vue-i18n'` or `'plain'`, the default;
- `data`: the parsed file;
- `namespace`: optional; the file then answers only keys under that prefix, with the namespace as their category.

With several files, the first that holds a key answers.

Values are converted to Langsys syntax as they are read:

- **Placeholders**, in every format: `{{name}}`, `:name`, `%{name}` and `%(name)s` become `{name}`, and `%%` is a literal `%`.
- **Plurals**, by format:
  - `vue-i18n`: `car | cars` becomes `{count, plural, =1 {car} other {cars}}`, and three forms add `=0`.
  - `i18next`: `items_one` / `items_other` become one plural under `items`, by CLDR category. The older `items` / `items_plural` pair works too.
  - `plain`: no plurals, so a `|` is text.

  A plural's argument is `count`, so pass `{ count }` in params.
- **Numbers print as plain digits on a key hit**, the way i18next and vue-i18n print them: `© {{year}}` with `{ year: 2026 }` shows `© 2026` in every locale, never `© 2,026`, and a count of 1234 shows `1234 items` while still selecting its plural branch. This holds for the key's translation too, and changes nothing that registers. A call that is not a key hit, a miss included, formats numbers for the locale, as `t()` always does. A styled argument (`{n, number, percent}`) and a date format as usual.
- **What the conversion can't express** registers exactly as written, and a warning names the file and key: a `|` in a `plain` file, `:Name`, or a formatted `%(amount).2f`.

**Other formats are refused.** `laravel`, `rails-i18n`, `gettext`, or a file named `.php`, `.yml`, `.po` or `.mo`: `init()` throws `LegacyFormatError`, naming the format and the file. Those belong to other SDKs' migration paths.

**It is a migration tool, not a permanent mode.** Leave `legacyKeys` unset once the migration is done, and `t()` does no key lookup at all.

A server or a framework bridge that reads its own files converts through the same code, so it registers the same phrase. `createLegacyKeys(files)`, `convertLegacyValue`, `convertLegacyPluralForms` and `convertLegacyCall` are exported from the main entry and from `langsys-js-typescript/pure`.

## `langsys-import`: keep the translations already done

Before the other languages' files are deleted, import them **once**, so their translations show in the Translation Manager as human translations instead of being machine-translated again. It runs in Node (a build step, a shell): it needs a key that can write, which never goes in a browser bundle.

```sh
# LANGSYS_PROJECT_ID and LANGSYS_API_KEY from the environment (a CI secret, an env file), never typed on the line.
npx -p langsys-js-typescript langsys-import \
    --source locales/en.json --target es-es=locales/es.json --format vue-i18n
```

Run it as `npx -p langsys-js-typescript langsys-import`: a bare `npx langsys-import` in a folder without the package installed would fetch whatever registry package has that name and hand it the key.

- Each source key registers as **the phrase `t()` registers for that key**, with the same key's target value, converted the same way, as its translation. So once the files are gone, `t('checkout.submit')` finds the translation the import stored.
- A source value the conversion cannot express registers as written, as `t()` registers it, and the command lists it with its file: rewrite it as Langsys source text.
- A target value that is missing, empty or not converted is **not a translation**: the phrase registers alone, that locale is left for machine translation, and the command lists it.
- Past the organization's human-translation word limit, the rest are left for machine translation, and counted.
- A locale the project does not target, **its base locale included**, stops the import before any phrase is sent.
- `--dry-run` shows what would be sent, with no key; `--namespaces` reads each file as an i18next namespace named after it.

The function behind it is `importLegacyTranslations({ projectid, key, source, targets })` from `langsys-js-typescript/import`, with `planLegacyImport(source, targets)` for the dry run. A key that may not write answers `reason: 'not_write_enabled'` and sends nothing.

## Catalog snapshots

A snapshot is a project's catalog for chosen locales and categories, exported to a file in the `langsys-catalog-snapshot` format, which every Langsys SDK's export tool writes. A mobile bundle, a first paint or an offline session renders translations from it without calling the API.

```ts
import snapshot from './langsys-snapshot.json';

LangsysApp.loadSnapshot(snapshot);   // before the first render; false if it has no catalog for the locale
t('Save', 'UI');                     // → "Guardar", on the next line
```

- **The locale** is the user's current one, else the snapshot's base locale. Or pass it as the second argument.
- **A snapshot is a cache, not the catalog of record.** `init()` still fetches the catalog, which replaces it and supplies any phrase it lacked. Registration waits for that live catalog: nothing is registered, or skipped, on a snapshot's say-so. With no network the snapshot keeps rendering, and anything it lacks shows its source text.
- **Never edit a snapshot by hand; export it again.** Its checksum covers the contents, so an edited file is refused with `SnapshotError`, as are a different format, an unsupported version and a missing member.

`buildSnapshot({ projectId, baseLocale, catalogs, categories })` writes the format for an export tool of your own, and `parseSnapshot(input)` reads and checks one. Both are on `langsys-js-typescript/pure` too, with `SnapshotError`, `SNAPSHOT_FORMAT` and `SNAPSHOT_VERSION`.
