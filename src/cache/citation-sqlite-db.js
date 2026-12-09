import {
    normalizeArxivID,
    normalizeDOI,
    normalizeOpenAlexID,
} from '../citations/citation-identifiers.js';

const SCHEMA_VERSION = 1;
const DB_FILENAME = 'dinhtree-citations.sqlite';
const JSON_FALLBACK_DIR = ['dinhtree-citations-db', 'v1'];
const JSON_FALLBACK_FILE = 'db.json';
const MAX_STORED_REFS = 1_000;

export async function defaultOpenZoteroSqlite(dbPath) {
    if (!dbPath || typeof globalThis.ChromeUtils?.importESModule !== 'function') {
        return null;
    }
    try {
        const mod = globalThis.ChromeUtils.importESModule('resource://gre/modules/Sqlite.sys.mjs');
        const Sqlite = mod?.Sqlite;
        if (!Sqlite?.openConnection) return null;
        const conn = await Sqlite.openConnection({ path: dbPath });
        await conn.execute('PRAGMA journal_mode = WAL');
        await conn.execute('PRAGMA synchronous = NORMAL');
        return conn;
    }
    catch {
        return null;
    }
}

export function canonicalPaperID(paper) {
    if (!paper || typeof paper !== 'object') return '';
    const doi = normalizeDOI(paper.doi || paper.identifiers?.doi);
    if (doi) return `doi:${doi}`;
    const oa = normalizeOpenAlexID(paper.openAlexID || paper.paperID);
    if (oa) return `oa:${oa}`;
    const arxiv = normalizeArxivID(paper.arxivID || paper.identifiers?.arxivID);
    if (arxiv) return `arxiv:${arxiv}`;
    const isbn = normalizedISBN(paper.isbn || paper.identifiers?.isbn);
    if (isbn) return `isbn:${isbn}`;
    if (paper.libraryID !== undefined && paper.libraryID !== null && paper.key) {
        return `zotero:${paper.libraryID}:${paper.key}`;
    }
    const normTitle = String(paper.title || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '')
        .slice(0, 64);
    const year = Number.isSafeInteger(Number(paper.year)) ? Number(paper.year) : 0;
    return normTitle ? `title:${normTitle}:${year}` : '';
}

export function createZoteroCitationDatabase({
    zotero,
    ioUtils,
    pathUtils,
    legacyCache = null,
    openSqlite = defaultOpenZoteroSqlite,
    onAfterWrite = null,
    now = Date.now,
} = {}) {
    const profilePath = zotero?.Profile?.dir;
    if (!profilePath) {
        throw new Error('The Zotero profile directory is unavailable');
    }
    return new CitationDatabase({
        dbPath: pathUtils.join(profilePath, DB_FILENAME),
        jsonRootPath: pathUtils.join(profilePath, ...JSON_FALLBACK_DIR),
        ioUtils,
        pathUtils,
        legacyCache,
        openSqlite,
        onAfterWrite,
        now,
    });
}

export class CitationDatabase {
    constructor({
        dbPath = '',
        jsonRootPath = '',
        ioUtils,
        pathUtils,
        legacyCache = null,
        openSqlite = defaultOpenZoteroSqlite,
        onAfterWrite = null,
        now = Date.now,
    } = {}) {
        if (!ioUtils || !pathUtils) {
            throw new TypeError('CitationDatabase requires IOUtils and PathUtils adapters');
        }
        if (!dbPath && !jsonRootPath) {
            throw new TypeError('CitationDatabase requires dbPath or jsonRootPath');
        }
        this.dbPath = String(dbPath || '');
        this.jsonRootPath = String(jsonRootPath || '');
        this.io = ioUtils;
        this.path = pathUtils;
        this.legacyCache = legacyCache;
        this.openSqlite = openSqlite;
        this.onAfterWrite = typeof onAfterWrite === 'function' ? onAfterWrite : null;
        this.now = now;
        this.conn = null;
        this.backend = 'pending';
        this.initialized = false;
        this.closed = false;
        this.operationTail = Promise.resolve();
        this.state = emptyMemoryState();
    }

    get(cacheKey) {
        const key = normalizeKey(cacheKey);
        return this.#withOperation(() => this.#get(key));
    }

    put(cacheKey, record, meta = {}) {
        const key = normalizeKey(cacheKey);
        const cleaned = sanitizeStoredRecord(record);
        return this.#withOperation(async () => {
            await this.#put(key, cleaned, meta);
            this.#notifyWrite();
        });
    }

    upsertPapersAndEdges({
        focus,
        references = [],
        citations = [],
        providerID = '',
    } = {}) {
        return this.#withOperation(async () => {
            await this.#ensureReady();
            const timestamp = this.now();
            const focusID = canonicalPaperID(focus);
            if (focus && focusID) {
                await this.#upsertPaperRow(focus, timestamp);
            }
            for (const ref of (Array.isArray(references) ? references : []).slice(0, MAX_STORED_REFS)) {
                const targetID = canonicalPaperID(ref);
                if (!targetID) continue;
                await this.#upsertPaperRow(ref, timestamp);
                if (focusID && focusID !== targetID) {
                    await this.#upsertEdgeRow(
                        focusID,
                        targetID,
                        providerID,
                        Number(ref?.inTextCount) || 0,
                        timestamp
                    );
                }
            }
            for (const cite of (Array.isArray(citations) ? citations : []).slice(0, MAX_STORED_REFS)) {
                const sourceID = canonicalPaperID(cite);
                if (!sourceID) continue;
                await this.#upsertPaperRow(cite, timestamp);
                if (focusID && focusID !== sourceID) {
                    await this.#upsertEdgeRow(
                        sourceID,
                        focusID,
                        providerID,
                        Number(cite?.inTextCount) || 0,
                        timestamp
                    );
                }
            }
            await this.#flushJSONIfNeeded();
            this.#notifyWrite();
        });
    }

    upsertPapers(papers = []) {
        const list = Array.isArray(papers) ? papers : [];
        if (!list.length) return Promise.resolve();
        return this.#withOperation(async () => {
            await this.#ensureReady();
            const timestamp = this.now();
            for (const paper of list) {
                if (canonicalPaperID(paper)) {
                    await this.#upsertPaperRow(paper, timestamp);
                }
            }
            await this.#flushJSONIfNeeded();
            this.#notifyWrite();
        });
    }

    getPapersByIdentifiers(nodes = []) {
        const list = Array.isArray(nodes) ? nodes : [];
        if (!list.length) return Promise.resolve(new Map());
        return this.#withOperation(() => this.#getPapersByIdentifiers(list));
    }

    getCitationAnalysis(sourcePaper, targetPaper) {
        const sourceID = typeof sourcePaper === 'string' ? sourcePaper : canonicalPaperID(sourcePaper);
        const targetID = typeof targetPaper === 'string' ? targetPaper : canonicalPaperID(targetPaper);
        if (!sourceID || !targetID) return Promise.resolve(null);
        return this.#withOperation(() => this.#getCitationAnalysis(sourceID, targetID));
    }

    saveCitationAnalysis(sourcePaper, targetPaper, analysis) {
        const sourceID = typeof sourcePaper === 'string' ? sourcePaper : canonicalPaperID(sourcePaper);
        const targetID = typeof targetPaper === 'string' ? targetPaper : canonicalPaperID(targetPaper);
        if (!sourceID || !targetID || !analysis) return Promise.resolve(null);
        return this.#withOperation(() => this.#saveCitationAnalysis(sourceID, targetID, analysis));
    }

    getStats() {
        return this.#withOperation(() => this.#getStats());
    }

    buildVaultSnapshot() {
        return this.#withOperation(() => this.#buildVaultSnapshot());
    }

    // Permanent local DB never auto-evicts cached citations.
    prune() {
        return this.#getStatsPromise();
    }

    clear() {
        return this.#withOperation(async () => {
            await this.#ensureReady();
            if (this.conn) {
                await this.conn.execute('DELETE FROM provider_fetches');
                await this.conn.execute('DELETE FROM papers');
                await this.conn.execute('DELETE FROM citation_edges');
            }
            else {
                this.state = emptyMemoryState();
                await this.#flushJSONIfNeeded();
            }
        });
    }

    async close() {
        if (this.closed) return;
        this.closed = true;
        try {
            await this.operationTail;
        }
        catch {}
        if (this.conn?.close) {
            try {
                await this.conn.close();
            }
            catch {}
        }
        this.conn = null;
    }

    #getStatsPromise() {
        return this.#withOperation(() => this.#getStats());
    }

    async #ensureReady() {
        if (this.initialized) return;
        this.initialized = true;
        if (this.dbPath && typeof this.openSqlite === 'function') {
            try {
                const parent = this.path.parent?.(this.dbPath);
                if (parent) {
                    await this.io.makeDirectory(parent, { createAncestors: true, ignoreExisting: true });
                }
                const conn = await this.openSqlite(this.dbPath);
                if (conn) {
                    this.conn = conn;
                    this.backend = 'sqlite';
                    await this.#createTables(conn);
                    return;
                }
            }
            catch {
                this.conn = null;
            }
        }
        this.backend = 'json';
        await this.#loadJSON();
    }

    async #createTables(conn) {
        await conn.execute(`
            CREATE TABLE IF NOT EXISTS provider_fetches (
                cache_key TEXT PRIMARY KEY,
                paper_id TEXT NOT NULL DEFAULT '',
                provider_id TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'fetched',
                fetched_at INTEGER NOT NULL DEFAULT 0,
                record_json TEXT NOT NULL
            )
        `);
        await conn.execute(`
            CREATE TABLE IF NOT EXISTS papers (
                canonical_id TEXT PRIMARY KEY,
                doi TEXT NOT NULL DEFAULT '',
                arxiv_id TEXT NOT NULL DEFAULT '',
                openalex_id TEXT NOT NULL DEFAULT '',
                isbn TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                authors_json TEXT NOT NULL DEFAULT '[]',
                year INTEGER NOT NULL DEFAULT 0,
                venue TEXT NOT NULL DEFAULT '',
                abstract TEXT NOT NULL DEFAULT '',
                citation_count INTEGER,
                oa_pdf_url TEXT NOT NULL DEFAULT '',
                referenced_works_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL DEFAULT 0
            )
        `);
        await conn.execute('CREATE INDEX IF NOT EXISTS idx_papers_doi ON papers(doi)');
        await conn.execute('CREATE INDEX IF NOT EXISTS idx_papers_oa ON papers(openalex_id)');
        await conn.execute('CREATE INDEX IF NOT EXISTS idx_papers_arxiv ON papers(arxiv_id)');
        await conn.execute('CREATE INDEX IF NOT EXISTS idx_papers_isbn ON papers(isbn)');
        await conn.execute(`
            CREATE TABLE IF NOT EXISTS citation_edges (
                source_id TEXT NOT NULL,
                target_id TEXT NOT NULL,
                providers_json TEXT NOT NULL DEFAULT '[]',
                in_text_count INTEGER NOT NULL DEFAULT 0,
                llm_analysis_json TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (source_id, target_id)
            )
        `);
        try {
            await conn.execute('ALTER TABLE citation_edges ADD COLUMN llm_analysis_json TEXT NOT NULL DEFAULT ""');
        }
        catch {}
    }

    async #get(cacheKey) {
        await this.#ensureReady();
        if (this.conn) {
            const rows = await this.conn.execute(
                'SELECT record_json FROM provider_fetches WHERE cache_key = :cacheKey LIMIT 1',
                { cacheKey }
            );
            const raw = rows?.length ? readCol(rows[0], 'record_json') : '';
            if (raw) {
                try {
                    return {
                        record: sanitizeStoredRecord(JSON.parse(raw)),
                        stale: false,
                    };
                }
                catch {}
            }
        }
        else if (this.state.fetches[cacheKey]) {
            return {
                record: sanitizeStoredRecord(this.state.fetches[cacheKey].record),
                stale: false,
            };
        }

        // Promote any legacy mktero-citations/v2 record permanently into the SQLite DB.
        if (this.legacyCache && typeof this.legacyCache.get === 'function') {
            try {
                const legacy = await this.legacyCache.get(cacheKey);
                if (legacy?.record && legacy.record.status !== 'rate-limited' && legacy.record.status !== 'error') {
                    const cleaned = sanitizeStoredRecord(legacy.record);
                    await this.#put(cacheKey, cleaned, {});
                    return {
                        record: cleaned,
                        stale: false,
                    };
                }
            }
            catch {}
        }
        return null;
    }

    async #put(cacheKey, record, meta = {}) {
        await this.#ensureReady();
        const row = {
            cacheKey,
            paperID: String(meta?.paperID || record.paperID || ''),
            providerID: String(meta?.providerID || record.provider || ''),
            status: String(record.status || 'fetched'),
            fetchedAt: Number(record.fetchedAt) || this.now(),
            record,
        };
        if (this.conn) {
            await this.conn.execute(
                `INSERT OR REPLACE INTO provider_fetches
                 (cache_key, paper_id, provider_id, status, fetched_at, record_json)
                 VALUES (:cacheKey, :paperID, :providerID, :status, :fetchedAt, :recordJSON)`,
                {
                    cacheKey: row.cacheKey,
                    paperID: row.paperID,
                    providerID: row.providerID,
                    status: row.status,
                    fetchedAt: row.fetchedAt,
                    recordJSON: JSON.stringify(row.record),
                }
            );
            return;
        }
        this.state.fetches[cacheKey] = row;
        await this.#flushJSONIfNeeded();
    }

    async #upsertPaperRow(rawPaper, timestamp) {
        const id = canonicalPaperID(rawPaper);
        if (!id) return;
        const incoming = normalizePaperPayload(rawPaper, id, timestamp);
        const existing = await this.#readPaperRow(id);
        const merged = mergePaperRows(existing, incoming);
        if (this.conn) {
            await this.conn.execute(
                `INSERT OR REPLACE INTO papers
                 (canonical_id, doi, arxiv_id, openalex_id, isbn, title, authors_json, year, venue, abstract, citation_count, oa_pdf_url, referenced_works_json, updated_at)
                 VALUES (:canonicalID, :doi, :arxivID, :openAlexID, :isbn, :title, :authorsJSON, :year, :venue, :abstract, :citationCount, :oaPdfUrl, :referencedWorksJSON, :updatedAt)`,
                {
                    canonicalID: merged.canonicalID,
                    doi: merged.doi,
                    arxivID: merged.arxivID,
                    openAlexID: merged.openAlexID,
                    isbn: merged.isbn,
                    title: merged.title,
                    authorsJSON: JSON.stringify(merged.authors),
                    year: merged.year,
                    venue: merged.venue,
                    abstract: merged.abstract,
                    citationCount: merged.citationCount,
                    oaPdfUrl: merged.pdfURL,
                    referencedWorksJSON: JSON.stringify(merged.referencedWorks),
                    updatedAt: merged.updatedAt,
                }
            );
            return;
        }
        this.state.papers[id] = merged;
    }

    async #readPaperRow(canonicalID) {
        if (this.conn) {
            const rows = await this.conn.execute(
                'SELECT * FROM papers WHERE canonical_id = :canonicalID LIMIT 1',
                { canonicalID }
            );
            return rows?.length ? rowToPaper(rows[0]) : null;
        }
        return this.state.papers[canonicalID] || null;
    }

    async #upsertEdgeRow(sourceID, targetID, providerID, inTextCount, timestamp) {
        const key = `${sourceID}\u0000${targetID}`;
        let providers = [];
        let bestInText = Math.max(0, Number(inTextCount) || 0);
        if (this.conn) {
            const rows = await this.conn.execute(
                'SELECT providers_json, in_text_count FROM citation_edges WHERE source_id = :sourceID AND target_id = :targetID LIMIT 1',
                { sourceID, targetID }
            );
            if (rows?.length) {
                try {
                    const prev = JSON.parse(readCol(rows[0], 'providers_json') || '[]');
                    if (Array.isArray(prev)) providers = [...prev];
                }
                catch {}
                bestInText = Math.max(bestInText, Number(readCol(rows[0], 'in_text_count')) || 0);
            }
            if (providerID && !providers.includes(providerID)) providers.push(providerID);
            await this.conn.execute(
                `INSERT OR REPLACE INTO citation_edges
                 (source_id, target_id, providers_json, in_text_count, updated_at)
                 VALUES (:sourceID, :targetID, :providersJSON, :inTextCount, :updatedAt)`,
                {
                    sourceID,
                    targetID,
                    providersJSON: JSON.stringify(providers),
                    inTextCount: bestInText,
                    updatedAt: timestamp,
                }
            );
            return;
        }
        const prev = this.state.edges[key];
        providers = Array.isArray(prev?.providers) ? [...prev.providers] : [];
        if (providerID && !providers.includes(providerID)) providers.push(providerID);
        bestInText = Math.max(bestInText, Number(prev?.inTextCount) || 0);
        this.state.edges[key] = {
            sourceID,
            targetID,
            providers,
            inTextCount: bestInText,
            updatedAt: timestamp,
        };
    }

    async #getPapersByIdentifiers(nodes) {
        await this.#ensureReady();
        const result = new Map();
        const dois = new Set();
        const oaIDs = new Set();
        const arxivIDs = new Set();
        const isbns = new Set();

        for (const node of nodes) {
            const doi = normalizeDOI(node?.doi);
            const oa = normalizeOpenAlexID(node?.openAlexID || node?.paperID);
            const arxiv = normalizeArxivID(node?.arxivID);
            const isbn = normalizedISBN(node?.isbn);
            if (doi) dois.add(doi);
            if (oa) oaIDs.add(oa);
            if (arxiv) arxivIDs.add(arxiv);
            if (isbn) isbns.add(isbn);
        }

        const matchedRows = [];
        if (this.conn) {
            const queryColumn = async (col, values) => {
                const list = [...values];
                for (let offset = 0; offset < list.length; offset += 50) {
                    const chunk = list.slice(offset, offset + 50);
                    const placeholders = chunk.map((_, idx) => `:v${idx}`).join(', ');
                    const params = {};
                    chunk.forEach((val, idx) => { params[`v${idx}`] = val; });
                    const rows = await this.conn.execute(
                        `SELECT * FROM papers WHERE ${col} IN (${placeholders})`,
                        params
                    );
                    for (const row of rows || []) matchedRows.push(rowToPaper(row));
                }
            };
            if (dois.size) await queryColumn('doi', dois);
            if (oaIDs.size) await queryColumn('openalex_id', oaIDs);
            if (arxivIDs.size) await queryColumn('arxiv_id', arxivIDs);
            if (isbns.size) await queryColumn('isbn', isbns);
        }
        else {
            for (const row of Object.values(this.state.papers)) {
                if ((row.doi && dois.has(row.doi))
                    || (row.openAlexID && oaIDs.has(row.openAlexID))
                    || (row.arxivID && arxivIDs.has(row.arxivID))
                    || (row.isbn && isbns.has(row.isbn))) {
                    matchedRows.push(row);
                }
            }
        }

        const byDOI = new Map();
        const byOA = new Map();
        const byArxiv = new Map();
        const byISBN = new Map();
        for (const row of matchedRows) {
            if (!row) continue;
            if (row.doi) byDOI.set(row.doi, row);
            if (row.openAlexID) byOA.set(row.openAlexID, row);
            if (row.arxivID) byArxiv.set(row.arxivID, row);
            if (row.isbn) byISBN.set(row.isbn, row);
        }

        for (const node of nodes) {
            if (!node?.id) continue;
            const hit = (node.doi && byDOI.get(normalizeDOI(node.doi)))
                || (byOA.get(normalizeOpenAlexID(node.openAlexID || node.paperID)))
                || (node.arxivID && byArxiv.get(normalizeArxivID(node.arxivID)))
                || (node.isbn && byISBN.get(normalizedISBN(node.isbn)));
            if (hit) result.set(node.id, hit);
        }
        return result;
    }

    async #getCitationAnalysis(sourceID, targetID) {
        await this.#ensureReady();
        if (this.conn) {
            try {
                const rows = await this.conn.execute(
                    'SELECT llm_analysis_json FROM citation_edges WHERE source_id = :sourceID AND target_id = :targetID LIMIT 1',
                    { sourceID, targetID }
                );
                const raw = rows?.length ? readCol(rows[0], 'llm_analysis_json') : '';
                return raw ? JSON.parse(raw) : null;
            }
            catch {
                return null;
            }
        }
        const key = `${sourceID}\u0000${targetID}`;
        return this.state.edges[key]?.llmAnalysis || null;
    }

    async #saveCitationAnalysis(sourceID, targetID, analysis) {
        await this.#ensureReady();
        const timestamp = this.now();
        const payload = { ...analysis, savedAt: timestamp };
        if (this.conn) {
            const rows = await this.conn.execute(
                'SELECT providers_json, in_text_count FROM citation_edges WHERE source_id = :sourceID AND target_id = :targetID LIMIT 1',
                { sourceID, targetID }
            );
            const providersJSON = rows?.length ? (readCol(rows[0], 'providers_json') || '[]') : '[]';
            const inTextCount = rows?.length ? (Number(readCol(rows[0], 'in_text_count')) || 0) : 0;
            await this.conn.execute(
                `INSERT OR REPLACE INTO citation_edges
                 (source_id, target_id, providers_json, in_text_count, llm_analysis_json, updated_at)
                 VALUES (:sourceID, :targetID, :providersJSON, :inTextCount, :llmAnalysisJSON, :updatedAt)`,
                {
                    sourceID,
                    targetID,
                    providersJSON,
                    inTextCount,
                    llmAnalysisJSON: JSON.stringify(payload),
                    updatedAt: timestamp,
                }
            );
            this.#notifyWrite();
            return payload;
        }
        const key = `${sourceID}\u0000${targetID}`;
        const prev = this.state.edges[key] || { sourceID, targetID, providers: [], inTextCount: 0 };
        this.state.edges[key] = {
            ...prev,
            llmAnalysis: payload,
            updatedAt: timestamp,
        };
        await this.#flushJSONIfNeeded();
        this.#notifyWrite();
        return payload;
    }

    async #getStats() {
        await this.#ensureReady();
        if (this.conn) {
            const countOf = async table => {
                const rows = await this.conn.execute(`SELECT COUNT(*) AS c FROM ${table}`);
                return Number(rows?.[0] ? readCol(rows[0], 'c') : 0) || 0;
            };
            return {
                entries: await countOf('provider_fetches'),
                papers: await countOf('papers'),
                edges: await countOf('citation_edges'),
                backend: 'sqlite',
            };
        }
        return {
            entries: Object.keys(this.state.fetches).length,
            papers: Object.keys(this.state.papers).length,
            edges: Object.keys(this.state.edges).length,
            backend: 'json',
        };
    }

    async #buildVaultSnapshot() {
        await this.#ensureReady();
        const stats = await this.#getStats();
        let papersList = [];
        let edgesList = [];
        if (this.conn) {
            const paperRows = await this.conn.execute('SELECT * FROM papers ORDER BY updated_at DESC LIMIT 5000');
            papersList = (paperRows || []).map(rowToPaper).filter(Boolean);
            const edgeRows = await this.conn.execute('SELECT * FROM citation_edges ORDER BY updated_at DESC LIMIT 20000');
            edgesList = (edgeRows || []).map(row => ({
                source: readCol(row, 'source_id'),
                target: readCol(row, 'target_id'),
                providers: safeJSONParse(readCol(row, 'providers_json'), []),
                inTextCount: Number(readCol(row, 'in_text_count')) || 0,
            }));
        }
        else {
            papersList = Object.values(this.state.papers);
            edgesList = Object.values(this.state.edges).map(e => ({
                source: e.sourceID,
                target: e.targetID,
                providers: e.providers || [],
                inTextCount: e.inTextCount || 0,
            }));
        }
        return {
            schemaVersion: SCHEMA_VERSION,
            updatedAt: new Date(this.now()).toISOString(),
            stats,
            papers: papersList,
            edges: edgesList,
        };
    }

    async #loadJSON() {
        if (!this.jsonRootPath) return;
        const filePath = this.path.join(this.jsonRootPath, JSON_FALLBACK_FILE);
        try {
            if (!await this.io.exists(filePath)) return;
            const parsed = JSON.parse(await this.io.readUTF8(filePath));
            if (parsed?.schemaVersion === SCHEMA_VERSION) {
                this.state = {
                    fetches: parsed.fetches && typeof parsed.fetches === 'object' ? parsed.fetches : {},
                    papers: parsed.papers && typeof parsed.papers === 'object' ? parsed.papers : {},
                    edges: parsed.edges && typeof parsed.edges === 'object' ? parsed.edges : {},
                };
            }
        }
        catch {
            this.state = emptyMemoryState();
        }
    }

    async #flushJSONIfNeeded() {
        if (this.conn || !this.jsonRootPath) return;
        await this.io.makeDirectory(this.jsonRootPath, { createAncestors: true, ignoreExisting: true });
        const filePath = this.path.join(this.jsonRootPath, JSON_FALLBACK_FILE);
        await this.io.writeUTF8(
            filePath,
            JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...this.state }),
            { tmpPath: filePath + '.tmp' }
        );
    }

    #notifyWrite() {
        if (!this.onAfterWrite) return;
        try {
            this.onAfterWrite();
        }
        catch {}
    }

    #withOperation(operation) {
        const next = this.operationTail.then(operation, operation);
        this.operationTail = next.catch(() => {});
        return next;
    }
}

function emptyMemoryState() {
    return {
        fetches: Object.create(null),
        papers: Object.create(null),
        edges: Object.create(null),
    };
}

function normalizeKey(cacheKey) {
    const key = String(cacheKey || '').trim();
    if (!key) {
        throw new TypeError('A citation database cache key is required');
    }
    return key;
}

function normalizePaperPayload(raw, canonicalID, timestamp) {
    return {
        canonicalID,
        doi: normalizeDOI(raw?.doi || raw?.identifiers?.doi),
        arxivID: normalizeArxivID(raw?.arxivID || raw?.identifiers?.arxivID),
        openAlexID: normalizeOpenAlexID(raw?.openAlexID || raw?.paperID),
        isbn: normalizedISBN(raw?.isbn || raw?.identifiers?.isbn),
        title: String(raw?.title || '').trim().slice(0, 1000),
        authors: Array.isArray(raw?.authors) ? raw.authors.slice(0, 32) : [],
        year: Number.isSafeInteger(Number(raw?.year)) ? Number(raw.year) : 0,
        venue: String(raw?.venue || raw?.journal || '').trim().slice(0, 256),
        abstract: String(raw?.abstract || '').trim().slice(0, 4000),
        citationCount: Number.isSafeInteger(Number(raw?.citationCount)) ? Number(raw.citationCount) : null,
        pdfURL: String(raw?.pdfURL || '').trim().slice(0, 2048),
        referencedWorks: Array.isArray(raw?.referencedWorks) ? raw.referencedWorks.slice(0, 200) : [],
        updatedAt: timestamp,
    };
}

function mergePaperRows(existing, incoming) {
    if (!existing) return incoming;
    return {
        canonicalID: existing.canonicalID || incoming.canonicalID,
        doi: existing.doi || incoming.doi,
        arxivID: existing.arxivID || incoming.arxivID,
        openAlexID: existing.openAlexID || incoming.openAlexID,
        isbn: existing.isbn || incoming.isbn,
        title: incoming.title.length > existing.title.length ? incoming.title : (existing.title || incoming.title),
        authors: incoming.authors.length >= existing.authors.length ? incoming.authors : existing.authors,
        year: existing.year || incoming.year,
        venue: existing.venue || incoming.venue,
        abstract: incoming.abstract.length > existing.abstract.length ? incoming.abstract : (existing.abstract || incoming.abstract),
        citationCount: pickBestCount(existing.citationCount, incoming.citationCount),
        pdfURL: existing.pdfURL || incoming.pdfURL,
        referencedWorks: incoming.referencedWorks.length > (existing.referencedWorks?.length || 0)
            ? incoming.referencedWorks
            : (existing.referencedWorks || []),
        updatedAt: Math.max(Number(existing.updatedAt) || 0, Number(incoming.updatedAt) || 0),
    };
}

function rowToPaper(row) {
    if (!row) return null;
    const rawCount = readCol(row, 'citation_count');
    return {
        canonicalID: String(readCol(row, 'canonical_id') || ''),
        doi: String(readCol(row, 'doi') || ''),
        arxivID: String(readCol(row, 'arxiv_id') || ''),
        openAlexID: String(readCol(row, 'openalex_id') || ''),
        isbn: String(readCol(row, 'isbn') || ''),
        title: String(readCol(row, 'title') || ''),
        authors: safeJSONParse(readCol(row, 'authors_json'), []),
        year: Number(readCol(row, 'year')) || 0,
        venue: String(readCol(row, 'venue') || ''),
        abstract: String(readCol(row, 'abstract') || ''),
        citationCount: rawCount === null || rawCount === undefined || rawCount === '' ? null : Number(rawCount),
        pdfURL: String(readCol(row, 'oa_pdf_url') || ''),
        referencedWorks: safeJSONParse(readCol(row, 'referenced_works_json'), []),
        updatedAt: Number(readCol(row, 'updated_at')) || 0,
    };
}

function readCol(row, name) {
    if (!row) return undefined;
    if (typeof row.getResultByName === 'function') {
        try {
            return row.getResultByName(name);
        }
        catch {
            return undefined;
        }
    }
    return row[name];
}

function sanitizeStoredRecord(record) {
    const references = Array.isArray(record?.references) ? record.references.slice(0, MAX_STORED_REFS) : [];
    const citations = Array.isArray(record?.citations) ? record.citations.slice(0, MAX_STORED_REFS) : [];
    return {
        status: record?.status === 'unindexed' || record?.status === 'auth-required' ? record.status : 'fetched',
        provider: String(record?.provider || ''),
        paperID: String(record?.paperID || ''),
        references,
        citations,
        focusAbstract: String(record?.focusAbstract || '').slice(0, 4000),
        focusVenue: String(record?.focusVenue || '').slice(0, 256),
        focusCitationCount: Number.isSafeInteger(record?.focusCitationCount) ? record.focusCitationCount : null,
        focusReferencedWorks: Array.isArray(record?.focusReferencedWorks) ? record.focusReferencedWorks.slice(0, 200) : [],
        truncated: Boolean(record?.truncated),
        fetchedAt: Number(record?.fetchedAt) || 0,
    };
}

function normalizedISBN(value) {
    return String(value || '').replace(/[^0-9Xx]/gu, '').toUpperCase();
}

function pickBestCount(a, b) {
    const validA = Number.isSafeInteger(Number(a)) && Number(a) >= 0 ? Number(a) : null;
    const validB = Number.isSafeInteger(Number(b)) && Number(b) >= 0 ? Number(b) : null;
    if (validA === null) return validB;
    if (validB === null) return validA;
    return Math.max(validA, validB);
}

function safeJSONParse(raw, fallback) {
    try {
        const parsed = JSON.parse(raw || 'null');
        return Array.isArray(parsed) ? parsed : fallback;
    }
    catch {
        return fallback;
    }
}
