import assert from 'node:assert/strict';
import test from 'node:test';

import {
    createObsidianCitationMapNote,
    createObsidianCollectionsIndex,
    createObsidianDinhtreeBase,
    enrichMarkdownForObsidian,
} from '../src/markdown/obsidian-markdown-enricher.js';
import { createObsidianNote, createObsidianTablesFiguresNote } from '../src/markdown/obsidian-note.js';

test('enrichMarkdownForObsidian adds De Loecker-style anchors, cross-links, DOI/Wikilinks and Highlights', () => {
    const md = [
        '## Abstract',
        'Short summary.',
        '',
        '## 1. Introduction',
        'Building on Hall (1988) and equation (1), we test markups.[^1]',
        '',
        '$$\\mu = \\frac{P}{c}$$ (1)',
        '',
        '1. First endnote detail. [^1]: footnote text',
        '',
        '[^1]: Methodological footnote.',
        '',
        '## References',
        '1. Hall, R. E. (1988). The Relation between Price and Marginal Cost. Journal of Political Economy.',
    ].join('\n');

    const localMatches = new Map([
        ['ref-hall', { itemKey: 'HALL1988', zoteroUri: 'zotero://select/library/items/HALL1988' }],
    ]);
    const vaultFolders = new Map([
        ['the relation between price and marginal cost', 'Hall(1988)_The Relation between Price and Marginal Cost'],
    ]);
    const enriched = enrichMarkdownForObsidian({
        markdown: md,
        references: [{
            id: 'ref-hall',
            title: 'The Relation between Price and Marginal Cost',
            inTextCount: 3,
            doi: '10.1086/261570',
        }],
        annotations: [{
            text: 'Key empirical finding on p. 4.',
            comment: 'Cite in Ch. 2',
            pageLabel: '4',
            pdfUri: 'zotero://open-pdf/library/items/PDF12345?page=4',
        }],
        localMatches,
        vaultPaperFolders: vaultFolders,
    });

    assert.match(enriched, /## 1\. Introduction \^sec1/);
    assert.match(enriched, /\$\$\\mu = \\frac\{P\}\{c\}\$\$ \(1\) \^eq1/);
    assert.match(enriched, /\[\[#\^eq1\|equation \(1\)\]\]/);
    assert.match(enriched, /\[\[#\^fn1\|1\]\]/);
    assert.match(enriched, /\[\[#\^bib1\|Hall \(1988\)\]\]/);
    assert.match(enriched, /Cited 3x/);
    assert.match(enriched, /10\.1086\/261570/);
    assert.match(enriched, /zotero:\/\/select\/library\/items\/HALL1988/);
    assert.match(enriched, /\[\[Hall\(1988\)_The Relation between Price and Marginal Cost\/Hall\(1988\)_The Relation between Price and Marginal Cost\|Obsidian Note\]\]/);
    assert.match(enriched, /> \[!quote\] Page 4 — \[Open in PDF\]\(zotero:\/\/open-pdf\/library\/items\/PDF12345\?page=4\)/);
});

test('creates enriched Citation Map, Tables & Figures, Collections Index, and .base view', () => {
    const metadata = {
        title: 'Markups and Inflation',
        authors: ['Michalis Nikiforos'],
        year: 2024,
        journal: 'Industrial and Corporate Change',
        doi: '10.1093/icc/dtae003',
        collections: ['anchor/lit', 'datatez'],
        tags: ['inflation'],
        zotero: 'zotero://select/library/items/NIK2024A',
        pdfUri: 'zotero://open-pdf/library/items/PDF2024A',
        library: '1',
        item: 'NIK2024A',
        attachment: 'PDF2024A',
        provider: 'mineru',
        view: 'original',
        exportedAt: '2026-11-27T00:00:00.000Z',
        referenceCount: 2,
        readingStatus: 'unread',
    };
    const note = createObsidianNote(metadata, 'Body');
    assert.match(note, /collections:\n {2}- "anchor\/lit"\n {2}- "datatez"/);
    assert.match(note, /reading_status: "unread"/);

    const tf = createObsidianTablesFiguresNote(metadata, '![Fig](img.png)\n\n$$x = y$$ (1)', 'Nikiforos(2024)_Markups and Inflation');
    assert.match(tf, /> \[!abstract\]\+ Main Article/);
    assert.match(tf, /## Key Equations/);

    const cmap = createObsidianCitationMapNote({
        metadata,
        references: [{ id: 'r1', title: 'Foundational Paper', authors: ['Hall, R.'], year: 1988, inTextCount: 4, doi: '10.1000/hall' }],
        citedBy: [{ id: 'c1', title: 'Followup Study', authors: ['Davis, L.'], year: 2025 }],
        mainFileStem: 'Nikiforos(2024)_Markups and Inflation',
    });
    assert.match(cmap, /```mermaid/);
    assert.match(cmap, /## Core In-Text References \(1\)/);
    assert.match(cmap, /## Cited By \(1\)/);

    const colIdx = createObsidianCollectionsIndex({
        entries: [{
            folderName: 'Nikiforos(2024)_Markups and Inflation',
            label: 'Nikiforos (2024) — Markups and Inflation',
            year: 2024,
            collections: ['anchor/lit'],
        }],
    });
    assert.match(colIdx, /## anchor\/lit/);
    assert.match(colIdx, /\[\[Nikiforos\(2024\)_Markups and Inflation\/Nikiforos\(2024\)_Markups and Inflation\|Nikiforos \(2024\) — Markups and Inflation\]\]/);

    const base = createObsidianDinhtreeBase();
    assert.match(base, /name: "Dinhtree Library"/);
    assert.match(base, /- collections/);
});
