import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMarkdownEquationReferences } from '../src/markdown/markdown-equation-references.js';

test('indexes display equations with \\tag and trailing numbers and resolves Eq. mentions', () => {
    const markdown = [
        '# Model',
        '',
        'As shown in Eq. (15) and Equation (2), the markup responds to demand.',
        '',
        '$$p_i = \\mu_i c_i \\tag{15}$$',
        '',
        '$$\\pi_t = \\alpha + \\beta y_t \\quad (2)$$',
    ].join('\n');

    const result = analyzeMarkdownEquationReferences(markdown);
    assert.equal(Array.isArray(result.targets), true);
    assert.equal(result.targets.length, 2);
    assert.deepEqual(result.targets.map(t => t.number), ['15', '2']);
    assert.equal(result.references.length, 2);
    assert.equal(markdown.slice(result.references[0].from, result.references[0].to), 'Eq. (15)');
    assert.equal(result.references[0].targetId, 'eq:15');
    assert.equal(markdown.slice(result.references[1].from, result.references[1].to), 'Equation (2)');
    assert.equal(result.references[1].targetId, 'eq:2');
});

test('indexes SDT equation images and resolves linked [(N)](#sdt-...) citations', () => {
    const markdown = [
        'Substitute [(7)](#sdt-12-4) into the baseline equation.',
        '',
        '<!-- sdt: sdt-12-4 -->',
        '![Equation|display-math](images/sdt-12-4.png)',
    ].join('\n');

    const result = analyzeMarkdownEquationReferences(markdown);
    assert.equal(result.targets.length, 1);
    assert.equal(result.targets[0].sdtAnchorID, 'sdt-12-4');
    assert.equal(result.references.length, 1);
    assert.equal(result.references[0].targetId, result.targets[0].id);
});
