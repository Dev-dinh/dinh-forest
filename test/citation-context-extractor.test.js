import assert from 'node:assert/strict';
import test from 'node:test';

import { extractCitationContexts } from '../src/citations/citation-context-extractor.js';

test('extracts exact citation sentences and active section headings from seed markdown', () => {
    const md = [
        '## 1. Introduction',
        'Recent inflation dynamics puzzle standard models.',
        '',
        '## 2. Empirical Framework ^sec2',
        'Building on Hall (1988), firm-level markups can be estimated via cost minimization. Later work by [[#^bib31|De Loecker and Warzynski (2012)]] extended this approach.',
        '',
        '## References',
        '1. Hall, R. E. (1988). The relation between price and marginal cost.',
    ].join('\n');

    const snippets = extractCitationContexts(md, {
        authors: [{ lastName: 'Hall', firstName: 'Robert' }],
        year: 1988,
        doi: '10.1086/261570',
    });

    assert.equal(snippets.length, 1);
    assert.equal(snippets[0].section, '2. Empirical Framework');
    assert.match(snippets[0].sentence, /Building on Hall \(1988\), firm-level markups/);
});
