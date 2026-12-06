import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const icon48 = await readFile(new URL(
    '../ui/icons/dinhtree-48.png',
    import.meta.url
));
const icon96 = await readFile(new URL(
    '../ui/icons/dinhtree-96.png',
    import.meta.url
));

test('packages valid dinhtree PNG icons at Zotero manifest sizes', () => {
    assert.deepEqual(pngSize(icon48), [48, 48]);
    assert.deepEqual(pngSize(icon96), [96, 96]);
});

function pngSize(buffer) {
    assert.deepEqual(
        [...buffer.subarray(0, 8)],
        [137, 80, 78, 71, 13, 10, 26, 10]
    );
    return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}
