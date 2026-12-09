import { seedFile } from './worlds.js';

/**
 * CACHE-3: one phrase translated into es-es, read with a write key, so a case sees both what a
 * `304` keeps and what a write key registers after one. Every case takes a world of its own, and
 * some change the translation through the API.
 */
export default seedFile('revalidation', 12, {
    hello: {
        projects: {
            p1: {
                base_locale: 'en',
                target_locales: ['es-es'],
                website_url: 'https://site.local',
                phrases: [{ category: 'UI', phrase: 'Hello', translations: { 'es-es': 'Hola' } }],
            },
        },
        keys: { 'k-write': { project: 'p1', type: 'write' } },
        count: 8,
    },
});
