import { seedFile } from './worlds.js';

/**
 * MIG-9: projects the one-time import writes into, each holding nothing yet, so everything a
 * case finds afterwards is what its import sent. `import` targets two locales and has a write key
 * and a read key; `quota` caps the organization's human-translated words, so an import runs past
 * the limit; `many` takes an import larger than the API's batch limit. None machine-translates new
 * phrases, so a locale left without a translation stays empty.
 */
export default seedFile('import', 13, {
    import: {
        projects: { p1: { base_locale: 'en', target_locales: ['es-es', 'fr-fr'] } },
        keys: { 'k-write': { project: 'p1', type: 'write' }, 'k-read': { project: 'p1', type: 'read' } },
        count: 8,
    },
    quota: {
        projects: { p1: { base_locale: 'en', target_locales: ['es-es'], human_translation_word_limit: 3 } },
        keys: { 'k-write': { project: 'p1', type: 'write' } },
        count: 2,
    },
    many: {
        projects: { p1: { base_locale: 'en', target_locales: ['es-es'] } },
        keys: { 'k-write': { project: 'p1', type: 'write' } },
        count: 2,
    },
});
