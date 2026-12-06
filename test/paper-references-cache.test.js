import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import {
    createPaperReferencesCacheKey,
    PaperReferencesCache,
} from '../src/cache/paper-references-cache.js';

function createMemoryIO() {
    const files = new Map();
    const dirs = new Set();
    return {
        files,
        async exists(p) {
            return files.has(p) || dirs.has(p);
        },
        async makeDirectory(p) {
            dirs.add(p);
        },
        async writeUTF8(p, text) {
            files.set(p, String(text));
        },
        async readUTF8(p) {
            if (!files.has(p)) throw new Error('missing');
            return files.get(p);
        },
        async stat(p) {
            if (!files.has(p)) throw new Error('missing');
            return { size: Buffer.byteLength(files.get(p), 'utf8') };
        },
        async getChildren(dir) {
            const prefix = dir.endsWith('/') ? dir : `${dir}/`;
            return [...files.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'));
        },
        async remove(p, { recursive = false } = {}) {
            if (files.delete(p)) return;
            if (dirs.delete(p) && recursive) {
                const prefix = p.endsWith('/') ? p : `${p}/`;
                for (const key of [...files.keys()]) {
                    if (key.startsWith(prefix)) files.delete(key);
                }
            }
        },
    };
}

test('PaperReferencesCache writes, reads, counts usage, deletes invalid entries, and clears', async () => {
    const ioUtils = createMemoryIO();
    const pathUtils = { join: path.posix.join, filename: path.posix.basename };
    let clock = 1000;
    const cache = new PaperReferencesCache({
        rootPath: '/profile/dinhtree-references/v1',
        ioUtils,
        pathUtils,
        now: () => clock,
        crypto: webcrypto,
    });

    const key = await createPaperReferencesCacheKey('item:KBCJMDJN', { crypto: webcrypto });
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(await cache.read(key), null);

    await cache.write(key, {
        references: [{ id: 'r1', title: 'Kalecki (1971)', identifiers: { doi: '10.1000/kalecki' } }],
        citedBy: [],
        fetchedAt: 1000,
    });
    const loaded = await cache.read(key);
    assert.equal(loaded.references.length, 1);
    assert.equal(loaded.references[0].identifiers.doi, '10.1000/kalecki');

    const stats = await cache.getStats();
    assert.equal(stats.entries, 1);
    assert.ok(stats.sizeBytes > 0);

    // Corrupt entry -> rejected & pruned on read
    const filePath = `/profile/dinhtree-references/v1/${key}.json`;
    ioUtils.files.set(filePath, JSON.stringify({ schemaVersion: 99, hashKey: key, payload: {} }));
    assert.equal(await cache.read(key), null);
    assert.equal(ioUtils.files.has(filePath), false);

    // Clear removes entire directory tree
    await cache.write('item:SECOND', { references: [], citedBy: [] });
    await cache.clear();
    assert.equal((await cache.usage()).entries, 0);
});
