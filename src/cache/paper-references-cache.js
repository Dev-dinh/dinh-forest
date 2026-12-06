import { sha256Hex } from '../core/sha256.js';

const CACHE_SCHEMA_VERSION = 1;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;
const HASH_KEY_PATTERN = /^[0-9a-f]{64}$/;

export async function createPaperReferencesCacheKey(descriptor, {
    crypto = globalThis.crypto,
} = {}) {
    const raw = `paper-refs-v${CACHE_SCHEMA_VERSION}:${String(descriptor || '').trim()}`;
    return sha256Hex(new TextEncoder().encode(raw), { crypto });
}

export function createZoteroPaperReferencesCache({
    zotero,
    ioUtils,
    pathUtils,
}) {
    const profilePath = zotero?.Profile?.dir;
    if (!profilePath) {
        throw new Error('The Zotero profile directory is unavailable');
    }
    return new PaperReferencesCache({
        rootPath: pathUtils.join(profilePath, 'dinhtree-references', 'v1'),
        ioUtils,
        pathUtils,
    });
}

export class PaperReferencesCache {
    constructor({
        rootPath,
        ioUtils,
        pathUtils,
        now = Date.now,
        crypto = globalThis.crypto,
        maxBytes = DEFAULT_MAX_BYTES,
        maxEntries = DEFAULT_MAX_ENTRIES,
        maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
        maxAgeMs = DEFAULT_MAX_AGE_MS,
    }) {
        if (!rootPath) throw new TypeError('A paper references cache root is required');
        if (!ioUtils
            || typeof ioUtils.stat !== 'function'
            || typeof ioUtils.getChildren !== 'function') {
            throw new TypeError('Bounded paper references cache adapters are required');
        }
        if (!pathUtils) throw new TypeError('A PathUtils adapter is required');
        this.rootPath = rootPath;
        this.io = ioUtils;
        this.path = pathUtils;
        this.now = now;
        this.crypto = crypto;
        this.maxBytes = maxBytes;
        this.maxEntries = maxEntries;
        this.maxEntryBytes = maxEntryBytes;
        this.maxAgeMs = maxAgeMs;
        this.operationTail = Promise.resolve();
    }

    async read(descriptorKey) {
        const hashKey = await this.#resolveHashKey(descriptorKey);
        return this.#withOperation(() => this.#readByHash(hashKey));
    }

    async write(descriptorKey, payload) {
        const hashKey = await this.#resolveHashKey(descriptorKey);
        return this.#withOperation(() => this.#writeByHash(hashKey, payload));
    }

    async delete(descriptorKey) {
        const hashKey = await this.#resolveHashKey(descriptorKey);
        return this.#withOperation(() => this.#remove(this.#filePath(hashKey)));
    }

    clear() {
        return this.#withOperation(async () => {
            if (!(await this.io.exists(this.rootPath))) return;
            await this.io.remove(this.rootPath, {
                recursive: true,
                ignoreAbsent: true,
            });
        });
    }

    usage() {
        return this.#withOperation(() => this.#scan({
            removeInvalid: false,
            enforceLimits: false,
        }));
    }

    getStats() {
        return this.usage();
    }

    async #resolveHashKey(descriptorKey) {
        const raw = String(descriptorKey || '').trim();
        if (HASH_KEY_PATTERN.test(raw)) return raw;
        return createPaperReferencesCacheKey(raw, { crypto: this.crypto });
    }

    async #readByHash(hashKey) {
        const filePath = this.#filePath(hashKey);
        if (!(await this.io.exists(filePath))) return null;
        try {
            const info = await this.io.stat(filePath);
            if (!Number.isSafeInteger(info?.size) || info.size <= 0 || info.size > this.maxEntryBytes) {
                throw new Error('Cached reference size is invalid');
            }
            const serialized = await this.io.readUTF8(filePath);
            if (byteLength(serialized) !== info.size) {
                throw new Error('Cached reference size mismatch');
            }
            const entry = JSON.parse(serialized);
            if (entry?.schemaVersion !== CACHE_SCHEMA_VERSION
                || entry.hashKey !== hashKey
                || !entry.payload
                || !Number.isFinite(entry.fetchedAt)) {
                throw new Error('Cached reference entry is invalid');
            }
            if (this.now() - entry.fetchedAt > this.maxAgeMs) {
                await this.#remove(filePath);
                return null;
            }
            entry.lastAccessedAt = this.now();
            await this.#writeFile(filePath, entry).catch(() => {});
            return entry.payload;
        }
        catch {
            await this.#remove(filePath);
            return null;
        }
    }

    async #writeByHash(hashKey, payload) {
        if (!payload || typeof payload !== 'object') return;
        await this.#ensureRoot();
        const filePath = this.#filePath(hashKey);
        const nowTs = this.now();
        const entry = {
            schemaVersion: CACHE_SCHEMA_VERSION,
            hashKey,
            fetchedAt: Number.isFinite(payload.fetchedAt) ? payload.fetchedAt : nowTs,
            lastAccessedAt: nowTs,
            payload,
        };
        await this.#writeFile(filePath, entry);
        await this.#scan({ removeInvalid: true, enforceLimits: true });
    }

    async #scan({ removeInvalid, enforceLimits }) {
        if (!(await this.io.exists(this.rootPath))) {
            return { entries: 0, sizeBytes: 0 };
        }
        const entries = [];
        for (const filePath of await this.io.getChildren(this.rootPath)) {
            try {
                const fileName = this.path.filename(filePath);
                const match = /^([0-9a-f]{64})\.json$/.exec(fileName);
                if (!match) {
                    if (removeInvalid && /\.tmp$/u.test(fileName)) {
                        await this.#remove(filePath);
                    }
                    continue;
                }
                const info = await this.io.stat(filePath);
                if (!Number.isSafeInteger(info?.size) || info.size <= 0 || info.size > this.maxEntryBytes) {
                    throw new Error('Cached reference size is invalid');
                }
                const serialized = await this.io.readUTF8(filePath);
                const entry = JSON.parse(serialized);
                if (entry?.schemaVersion !== CACHE_SCHEMA_VERSION || entry.hashKey !== match[1]) {
                    throw new Error('Invalid entry');
                }
                if (this.now() - (entry.fetchedAt || 0) > this.maxAgeMs) {
                    if (removeInvalid) await this.#remove(filePath);
                    continue;
                }
                entries.push({
                    filePath,
                    sizeBytes: info.size,
                    lastAccessedAt: entry.lastAccessedAt || entry.fetchedAt || 0,
                });
            }
            catch {
                if (removeInvalid) await this.#remove(filePath);
            }
        }
        entries.sort((left, right) => (
            left.lastAccessedAt - right.lastAccessedAt
            || left.filePath.localeCompare(right.filePath)
        ));
        let sizeBytes = entries.reduce((sum, item) => sum + item.sizeBytes, 0);
        let count = entries.length;
        if (enforceLimits) {
            for (const entry of entries) {
                if (count <= this.maxEntries && sizeBytes <= this.maxBytes) break;
                await this.#remove(entry.filePath);
                count--;
                sizeBytes -= entry.sizeBytes;
            }
        }
        return { entries: count, sizeBytes };
    }

    async #writeFile(filePath, entry) {
        const serialized = JSON.stringify(entry);
        if (byteLength(serialized) > this.maxEntryBytes) {
            throw new Error('Paper references cache entry exceeds size limit');
        }
        const temporaryPath = `${filePath}.tmp`;
        try {
            await this.io.writeUTF8(filePath, serialized, {
                tmpPath: temporaryPath,
            });
        }
        catch (error) {
            await this.#remove(temporaryPath);
            throw error;
        }
    }

    async #ensureRoot() {
        const parentPath = this.path.parent?.(this.rootPath);
        if (parentPath) {
            await this.io.makeDirectory(parentPath, { ignoreExisting: true });
        }
        await this.io.makeDirectory(this.rootPath, { ignoreExisting: true });
    }

    #filePath(hashKey) {
        return this.path.join(this.rootPath, `${hashKey}.json`);
    }

    #remove(filePath) {
        return this.io.remove(filePath, { ignoreAbsent: true }).catch(() => {});
    }

    async #withOperation(operation) {
        const previous = this.operationTail;
        const pending = previous.catch(() => {}).then(operation);
        this.operationTail = pending;
        try {
            return await pending;
        }
        finally {
            if (this.operationTail === pending) {
                this.operationTail = Promise.resolve();
            }
        }
    }
}

function byteLength(text) {
    return new TextEncoder().encode(text).length;
}
