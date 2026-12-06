import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createBookISBNResolver,
    isBookLikeReference,
} from '../src/citations/book-isbn-resolver.js';

test('isBookLikeReference identifies books by publisher/type cues without DOIs', () => {
    assert.equal(isBookLikeReference({
        title: 'Capital in the Twenty-First Century',
        venue: 'Harvard University Press',
    }), true);
    assert.equal(isBookLikeReference({
        title: 'Some Book',
        identifiers: { isbn: '9780674430006' },
    }), true);
    assert.equal(isBookLikeReference({
        title: 'Markups and Inflation',
        venue: 'Journal of Macroeconomics, 14(2): 10-40',
    }), false);
});

test('createBookISBNResolver extracts ISBN via Crossref book filter and falls back to OpenLibrary', async () => {
    const resolver = createBookISBNResolver({
        fetch: async url => {
            if (url.includes('api.crossref.org')) {
                return {
                    ok: true,
                    async json() {
                        return {
                            message: {
                                items: [{
                                    title: ['Capital in the Twenty-First Century'],
                                    author: [{ given: 'Thomas', family: 'Piketty' }],
                                    published: { 'date-parts': [[2014]] },
                                    ISBN: ['978-0-674-43000-6'],
                                    publisher: 'Harvard University Press',
                                    DOI: '10.4159/9780674369542',
                                }],
                            },
                        };
                    },
                };
            }
            return { ok: true, async json() { return { docs: [] }; } };
        },
    });
    const resolved = await resolver.resolveBook({
        title: 'Capital in the Twenty-First Century',
        authors: ['Thomas Piketty'],
        year: 2014,
    });
    assert.equal(resolved.isbn, '9780674430006');
    assert.equal(resolved.doi, '10.4159/9780674369542');
    assert.equal(resolved.itemType, 'book');

    const olResolver = createBookISBNResolver({
        fetch: async url => {
            if (url.includes('api.crossref.org')) {
                return { ok: true, async json() { return { message: { items: [] } }; } };
            }
            return {
                ok: true,
                async json() {
                    return {
                        docs: [{
                            title: 'The General Theory of Employment, Interest and Money',
                            author_name: ['John Maynard Keynes'],
                            first_publish_year: 1936,
                            isbn: ['9780333961452'],
                            publisher: ['Palgrave Macmillan'],
                        }],
                    };
                },
            };
        },
    });
    const ol = await olResolver.resolveBook({
        title: 'The General Theory of Employment, Interest and Money',
        authors: ['Keynes, J. M.'],
        year: 1936,
    });
    assert.equal(ol.isbn, '9780333961452');
    assert.equal(ol.source, 'OpenLibrary');
});
