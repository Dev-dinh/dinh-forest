import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile(
    new URL('../manifest.json', import.meta.url),
    'utf8'
));
const packageMetadata = JSON.parse(await readFile(
    new URL('../package.json', import.meta.url),
    'utf8'
));
const packageLock = JSON.parse(await readFile(
    new URL('../package-lock.json', import.meta.url),
    'utf8'
));

test('allows installation on the tested Zotero 10 minor version', () => {
    assert.equal(manifest.applications.zotero.strict_max_version, '10.0.*');
});

test('provides the update URL required by Zotero 9', () => {
    const updateURL = manifest.applications.zotero.update_url;
    assert.doesNotThrow(() => new URL(updateURL));
    assert.equal(
        updateURL,
        'https://github.com/Dev-dinh/dinh-forest/releases/latest/download/updates.json'
    );
});

test('declares the scalable dinhtree logo for extension surfaces', () => {
    assert.deepEqual(manifest.icons, {
        48: 'ui/icons/dinhtree-48.png',
        96: 'ui/icons/dinhtree-96.png',
    });
});

test('keeps the installable package version metadata valid and consistent', () => {
    assert.match(
        manifest.version,
        /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
    );
    assert.equal(packageMetadata.version, manifest.version);
    assert.equal(packageLock.version, manifest.version);
    assert.equal(packageLock.packages[''].version, manifest.version);
});
