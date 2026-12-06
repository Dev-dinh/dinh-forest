import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMarkdownTableReferences } from '../src/markdown/markdown-table-references.js';

test('maps a prose table reference to its uniquely captioned table', () => {
    const markdown = [
        '# Results',
        '',
        'Model performance is reported in Table 5.',
        '',
        'Table 5. Open-source model performance',
        '',
        '| Model | Accuracy |',
        '| --- | ---: |',
        '| LLaMA | 0.72 |',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets.map(target => ({
        id: target.id,
        label: target.label,
        caption: target.caption,
        kind: target.table.kind,
        source: target.table.source,
    })), [{
        id: 'table:5',
        label: 'Table 5.',
        caption: 'Table 5. Open-source model performance',
        kind: 'gfm',
        source: [
            '| Model | Accuracy |',
            '| --- | ---: |',
            '| LLaMA | 0.72 |',
        ].join('\n'),
    }]);
    assert.deepEqual(result.references.map(reference => ({
        text: markdown.slice(reference.from, reference.to),
        targetId: reference.targetId,
    })), [{
        text: 'Table 5',
        targetId: 'table:5',
    }]);
});

test('maps a MinerU split table heading and description to its HTML table', () => {
    const markdown = [
        'The criteria are described in Table 2.',
        '',
        '## Table 2',
        '',
        'PICO criteria for inclusion and exclusion in systematic review.',
        '',
        '<table><tr><td>Parameters</td><td>Inclusion Criteria</td>',
        '<td>Exclusion Criteria</td></tr></table>',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets.map(target => ({
        id: target.id,
        label: target.label,
        caption: target.caption,
        kind: target.table.kind,
    })), [{
        id: 'table:2',
        label: 'Table 2',
        caption: 'Table 2 PICO criteria for inclusion and exclusion in systematic review.',
        kind: 'html',
    }]);
    assert.deepEqual(result.references.map(reference => ({
        text: markdown.slice(reference.from, reference.to),
        targetId: reference.targetId,
    })), [{
        text: 'Table 2',
        targetId: 'table:2',
    }]);
});

test('maps a trailing MinerU caption to its preceding HTML table', () => {
    const markdown = [
        'Model selection is summarized in Table 1.',
        '',
        '<table><tr><td>Model</td><td>BIC</td></tr></table>',
        '',
        'Table 1. Model selection criteria for stages I and II.',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets.map(target => ({
        id: target.id,
        label: target.label,
        caption: target.caption,
        kind: target.table.kind,
    })), [{
        id: 'table:1',
        label: 'Table 1.',
        caption: 'Table 1. Model selection criteria for stages I and II.',
        kind: 'html',
    }]);
    assert.deepEqual(result.references.map(reference => ({
        text: markdown.slice(reference.from, reference.to),
        targetId: reference.targetId,
    })), [{
        text: 'Table 1',
        targetId: 'table:1',
    }]);
});

test('recovers a table target from a caption misassigned to the next image', () => {
    const markdown = [
        'BMI classes are listed in Table 2.',
        '',
        '<table><tr><td>Category</td><td>BMI</td></tr></table>',
        '',
        '![Table 2. BMI classification.](images/histogram.jpg)',
        'Figure 1. BMI histogram.',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets.map(target => ({
        id: target.id,
        caption: target.caption,
        labelText: markdown.slice(target.labelFrom, target.labelTo),
        kind: target.table.kind,
    })), [{
        id: 'table:2',
        caption: 'Table 2. BMI classification.',
        labelText: 'Table 2.',
        kind: 'html',
    }]);
    assert.deepEqual(result.references.map(reference => ({
        text: markdown.slice(reference.from, reference.to),
        targetId: reference.targetId,
    })), [{
        text: 'Table 2',
        targetId: 'table:2',
    }]);
});

test('maps a split plain-text Roman table label to its HTML table', () => {
    const markdown = [
        'The downstream tasks are summarized in Table I.',
        '',
        'TABLE I  ',
        'OVERVIEW OF DOWNSTREAM BCI TASKS AND DATASETS.',
        '',
        '<table><tr><td>BCI Tasks</td><td>Datasets</td></tr></table>',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets.map(target => ({
        id: target.id,
        label: target.label,
        caption: target.caption,
        kind: target.table.kind,
    })), [{
        id: 'table:i',
        label: 'TABLE I',
        caption: 'TABLE I OVERVIEW OF DOWNSTREAM BCI TASKS AND DATASETS.',
        kind: 'html',
    }]);
    assert.deepEqual(result.references.map(reference => ({
        text: markdown.slice(reference.from, reference.to),
        targetId: reference.targetId,
    })), [{
        text: 'Table I',
        targetId: 'table:i',
    }]);
});

test('does not attach a split table heading across an intervening paragraph', () => {
    const markdown = [
        'See Table 2.',
        '',
        '## Table 2',
        '',
        'PICO criteria for the review.',
        '',
        'This separate paragraph discusses the selection process.',
        '',
        '<table><tr><td>Parameters</td></tr></table>',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets, []);
    assert.deepEqual(result.references, []);
});

test('does not attach a split plain-text table label across extra prose', () => {
    const markdown = [
        'See Table I.',
        '',
        'TABLE I',
        '',
        'Overview of downstream tasks.',
        '',
        'This separate paragraph discusses the datasets.',
        '',
        '<table><tr><td>Task</td></tr></table>',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets, []);
    assert.deepEqual(result.references, []);
});

test('ignores a split plain-text table label inside fenced code', () => {
    const markdown = [
        'See Table I.',
        '',
        '```text',
        'TABLE I',
        'Overview of downstream tasks.',
        '```',
        '',
        '<table><tr><td>Task</td></tr></table>',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets, []);
    assert.deepEqual(result.references, []);
});

test('ignores table references inside code and existing links', () => {
    const markdown = [
        '# Results',
        '',
        '`Table 5` is an example token.',
        '',
        '```text',
        'Table 5',
        '```',
        '',
        '[Table 5](https://example.com) is already linked.',
        '',
        'The actual result is in Table 5.',
        '',
        'Table 5. Model performance',
        '',
        '| Model | Score |',
        '| --- | ---: |',
        '| LLaMA | 0.72 |',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(
        result.references.map(reference => (
            markdown.slice(reference.from, reference.to)
        )),
        ['Table 5']
    );
    assert.equal(
        result.references[0].from,
        markdown.indexOf('Table 5', markdown.indexOf('actual result'))
    );
});

test('does not resolve a table reference when captions reuse its identifier', () => {
    const markdown = [
        'See Table 5 for the result.',
        '',
        'Table 5. First result',
        '',
        '| A |',
        '| --- |',
        '| 1 |',
        '',
        'Table 5. Reused identifier',
        '',
        '| B |',
        '| --- |',
        '| 2 |',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets, []);
    assert.deepEqual(result.references, []);
});

test('matches internal #sdt- table links, bold captions with unit subtitles, and image-based tables', () => {
    const markdown = [
        'See [Table 3](#sdt-100) and [Table 4](#sdt-140), but ignore [Table 3](https://example.com).',
        '',
        '**Table 3: Size and Composition of Surplus Wealth**',
        '',
        '(Billion of 2015 Dollars)',
        '',
        '<table><tr><td>1980</td><td>100</td></tr></table>',
        '',
        'Table 4. Estimation results by size for manufacturing sector',
        '',
        '<!-- zotero-page: 12 -->',
        '',
        '![Table](images/sdt-140.png)',
    ].join('\n');

    const result = analyzeMarkdownTableReferences(markdown);

    assert.deepEqual(result.targets.map(target => ({
        id: target.id,
        kind: target.table.kind,
        caption: target.caption,
    })), [{
        id: 'table:3',
        kind: 'html',
        caption: 'Table 3: Size and Composition of Surplus Wealth (Billion of 2015 Dollars)',
    }, {
        id: 'table:4',
        kind: 'image',
        caption: 'Table 4. Estimation results by size for manufacturing sector',
    }]);
    assert.deepEqual(
        result.references.map(ref => ({
            text: markdown.slice(ref.from, ref.to),
            targetId: ref.targetId,
        })),
        [
            { text: 'Table 3', targetId: 'table:3' },
            { text: 'Table 4', targetId: 'table:4' },
        ]
    );
});
