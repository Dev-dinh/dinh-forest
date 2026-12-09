import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
    createObsidianCollectionsIndex,
    enrichMarkdownForObsidian,
    normalizeReaderMarkdownForObsidian,
} from '../src/markdown/obsidian-markdown-enricher.js';
import { createObsidianLitMapMarkdown } from '../src/markdown/obsidian-lit-map.js';
import { createObsidianReaderCSS, OBSIDIAN_READER_SNIPPET_NAME } from '../src/markdown/obsidian-reader-css.js';
import { createZoteroObsidianExporter } from '../src/platform/zotero-obsidian-exporter.js';

test('normalizeReaderMarkdownForObsidian converts all #sdt links, multi-anchors, page markers, and simple tables cleanly', () => {
    const raw = [
        '<!-- sdt: sdt-4 -->',
        '<!-- sdt: sdt-5 -->',
        '## 1. Introduction',
        '',
        'See ([Lagarde, 2023](#sdt-177-25); [Figure 1](#sdt-20)), equation [(1)](#sdt-37), and [Orphan](#sdt-999).',
        '',
        '- [**(1)**](#sdt-37) First assumption note. <!-- sdt: sdt-37 -->',
        '',
        '<!-- zotero-page: 343 -->',
        '',
        '<!-- sdt: sdt-20 -->',
        '![](_attachments/images/fig1.png)',
        '',
        '<table><thead><tr><th>Sector</th><th>2020</th></tr></thead><tbody><tr><td>22</td><td>1.86</td></tr></tbody></table>',
        '',
        '## References',
        '',
        '<!-- sdt: sdt-177-25 -->',
        '1. Lagarde, C. (2023). Monetary Policy and Inflation. ECB.',
    ].join('\n');

    const enriched = enrichMarkdownForObsidian({
        markdown: raw,
        pdfUri: 'zotero://open-pdf/library/items/KBCJMDJN',
        references: [{
            id: 'r1',
            title: 'Monetary Policy and Inflation',
            doi: '10.2866/lagarde2023',
            inTextCount: 2,
        }],
    });

    assert.doesNotMatch(enriched, /<!--\s*sdt:/);
    assert.doesNotMatch(enriched, /<!--\s*zotero-page:/);
    assert.doesNotMatch(enriched, /\]\(#sdt-/);
    assert.doesNotMatch(enriched, /<table\b/);

    // Multi-anchors above Introduction collapse to single ^sdt-4 and preserve no duplicate ^sec1
    assert.match(enriched, /^## 1\. Introduction \^sdt-4$/m);
    assert.doesNotMatch(enriched, /^## 1\. Introduction.*\^sec/m);
    assert.match(enriched, /^## References \^sec1$/m);

    // Internal links resolve to valid Obsidian block wikilinks
    assert.match(enriched, /\[\[#\^sdt-177-25\|Lagarde, 2023\]\]/);
    assert.match(enriched, /\[\[#\^sdt-20\|Figure 1\]\]/);
    assert.match(enriched, /\[\[#\^sdt-37\|\(1\)\]\]/);

    // Orphan #sdt-999 degrades cleanly to text
    assert.match(enriched, /and Orphan\./);

    // Inline list SDT comment becomes trailing block ID
    assert.match(enriched, /- \[\[#\^sdt-37\|\*\*\(1\)\*\*\]\] First assumption note\. \^sdt-37$/m);

    // Page marker becomes clickable zotero://open-pdf link
    assert.match(enriched, /\*\[p\. 343\]\(zotero:\/\/open-pdf\/library\/items\/KBCJMDJN\?page=343\)\*/);

    // Standalone image block gets ^sdt-20 on following line
    assert.match(enriched, /!\[\]\(_attachments\/images\/fig1\.png\)\n\^sdt-20/);

    // Simple HTML table converts to GFM pipe table
    assert.match(enriched, /\| Sector \| 2020 \|\n\| --- \| --- \|\n\| 22 \| 1\.86 \|/);

    // Enriched bibliography line keeps ^sdt-177-25 at the very end (after enrichment suffix)
    assert.match(enriched, /1\. Lagarde, C\. \(2023\)\. Monetary Policy and Inflation\. ECB\. — Cited 2x · \[DOI\]\(https:\/\/doi\.org\/10\.2866\/lagarde2023\) \^sdt-177-25$/m);
});

test('normalizeReaderMarkdownForObsidian preserves complex colspan/rowspan tables and ignores code fences', () => {
    const raw = [
        '```markdown',
        '[Keep](#sdt-1)',
        '<!-- sdt: sdt-1 -->',
        '```',
        '',
        '<table><tr><th colspan="2">Span Header</th></tr><tr><td>A</td><td>B</td></tr></table>',
    ].join('\n');

    const normalized = normalizeReaderMarkdownForObsidian(raw);
    assert.match(normalized, /\[Keep\]\(#sdt-1\)/);
    assert.match(normalized, /<table\b[^>]*>.*colspan="2"/);
});

test('createObsidianLitMapMarkdown renders Mermaid diagram and omits empty overlap sections for single seed', () => {
    const seed = { id: '1:A', title: 'Markups and Inflation', authors: ['Nikiforos'], year: 2024, isSeed: true };
    const ref1 = { id: '1:B', title: 'Post Keynesian Price Theory', authors: ['Fred Lee'], year: 1999, inTextCount: 3 };
    const md = createObsidianLitMapMarkdown({
        seeds: [seed],
        nodes: [seed, ref1],
        edges: [{ source: seed.id, target: ref1.id }],
    });
    assert.match(md, /```mermaid/);
    assert.match(md, /N0\["Nikiforos 2024"\]/);
    assert.match(md, /N0 --> N1/);
    assert.doesNotMatch(md, /Shared References \(0\)/);
    assert.doesNotMatch(md, /Shared Cited-By \(0\)/);
});

test('zotero-obsidian-exporter auto-installs dinhtree-reader.css snippet, adds cssclasses, and syncs DB snapshot', async () => {
    const files = new Map([
        ['/vault/.obsidian/appearance.json', JSON.stringify({ showRibbon: true, enabledCssSnippets: ['custom'] }, null, 2)],
    ]);
    const existing = new Set(['/vault/.obsidian', '/vault/.obsidian/appearance.json']);
    const ioUtils = {
        exists: async p => existing.has(p) || files.has(p),
        makeDirectory: async p => { existing.add(p); },
        readUTF8: async p => {
            if (!files.has(p)) throw new Error('missing');
            return files.get(p);
        },
        writeUTF8: async (p, data) => {
            files.set(p, data);
            existing.add(p);
        },
        write: async () => {},
        remove: async () => {},
        getChildren: async () => [],
    };
    const exporter = createZoteroObsidianExporter({
        createFilePicker: () => { throw new Error('unexpected picker'); },
        ioUtils,
        pathUtils: { join: path.posix.join, filename: path.posix.basename },
        createID: () => 'export-1',
        getVaultPath: () => '/vault',
        setVaultPath: () => {},
        getSubdirectory: () => 'Dinhtree',
        profilePath: '/profile',
        confirmOverwrite: async () => true,
    });

    const exported = await exporter.export({
        title: 'Test Paper',
        markdown: '<!-- sdt: sdt-1 -->\n## Intro\n\nSee [Intro](#sdt-1).',
        assets: [],
        assetBasePath: '',
        metadata: {
            libraryID: 1,
            itemKey: 'ABCD1234',
            attachmentKey: 'PDFK1234',
            title: 'Test Paper',
            creators: [{ firstName: 'Jane', lastName: 'Doe', creatorType: 'author' }],
            date: '2024',
            provider: 'mineru',
            view: 'original',
        },
        enrichBundle: true,
    });

    assert.equal(exported.status, 'exported');
    assert.match(files.get(exported.path), /cssclasses:\n {2}- "dinhtree-paper"/);
    assert.match(files.get(exported.path), /\[\[#\^sdt-1\|Intro\]\]/);
    assert.equal(
        files.get(`/vault/.obsidian/snippets/${OBSIDIAN_READER_SNIPPET_NAME}.css`),
        createObsidianReaderCSS()
    );
    const appearance = JSON.parse(files.get('/vault/.obsidian/appearance.json'));
    assert.equal(appearance.showRibbon, true);
    assert.deepEqual(appearance.enabledCssSnippets, ['custom', OBSIDIAN_READER_SNIPPET_NAME]);

    const lit = await exporter.exportLitMap({
        seeds: [{ id: '1:A', title: 'Test Paper', authors: ['Jane Doe'], year: 2024, isSeed: true }],
        nodes: [{ id: '1:A', title: 'Test Paper', authors: ['Jane Doe'], year: 2024, isSeed: true }],
        edges: [],
    });
    assert.equal(lit.vaultPath, '/vault');
    assert.match(lit.relativePath, /^Dinhtree\/_LitMaps\/.+ — Lit-Map\.md$/);

    const dbOut = await exporter.syncCitationDBSnapshot({
        snapshot: { schemaVersion: 1, papers: [], edges: [] },
    });
    assert.equal(dbOut.path, '/vault/Dinhtree/_db/citations-snapshot.json');
    assert.ok(files.has('/vault/Dinhtree/_db/citations-snapshot.json'));

    // Silence unused import lint check cleanly
    assert.equal(typeof createObsidianCollectionsIndex, 'function');
});
