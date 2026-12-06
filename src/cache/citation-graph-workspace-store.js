const SCHEMA_VERSION = 1;
const WORKSPACE_FOLDER_SEGMENTS = ['dinhtree-graph-workspaces', 'v1'];

function cleanText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function stableID(input) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    const text = String(input || '');
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= ch + i;
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `ws_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function createSeedsKey(seedItemIDs = [], seedPapers = []) {
    const items = [...new Set((Array.isArray(seedItemIDs) ? seedItemIDs : [])
        .filter(id => id !== null && id !== undefined && id !== '')
        .map(id => String(id).trim()))].sort();
    const ext = [...new Set((Array.isArray(seedPapers) ? seedPapers : [])
        .map(p => cleanText(typeof p === 'string' ? p : p?.id))
        .filter(Boolean))].sort();
    return `items:${items.join(',')}|ext:${ext.join(',')}`;
}

function compactSnapshotForDisk(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const nodes = (Array.isArray(snapshot.nodes) ? snapshot.nodes : []).map(n => ({
        ...n,
        // Drop internal force simulation references to avoid circular JSON
        index: undefined,
        vx: undefined,
        vy: undefined,
        fx: n.pinned ? n.x : undefined,
        fy: n.pinned ? n.y : undefined,
    }));
    const edges = (Array.isArray(snapshot.edges) ? snapshot.edges : []).map(e => ({
        ...e,
        source: typeof e?.source === 'object' ? e.source.id : e?.source,
        target: typeof e?.target === 'object' ? e.target.id : e?.target,
    }));
    return {
        ...snapshot,
        nodes,
        edges,
        status: 'complete',
    };
}

export function serializeWorkspaceJSON(workspace) {
    const payload = {
        schemaVersion: SCHEMA_VERSION,
        id: cleanText(workspace?.id) || stableID(workspace?.seedsKey || workspace?.name || Date.now()),
        name: cleanText(workspace?.name) || 'Citation Graph Workspace',
        seedsKey: cleanText(workspace?.seedsKey) || createSeedsKey(workspace?.seedItemIDs, workspace?.seedPapers),
        libraryID: workspace?.libraryID ?? null,
        seedItemIDs: Array.isArray(workspace?.seedItemIDs) ? [...workspace.seedItemIDs] : [],
        seedPapers: Array.isArray(workspace?.seedPapers) ? [...workspace.seedPapers] : [],
        seedTitles: Array.isArray(workspace?.seedTitles) ? [...workspace.seedTitles] : [],
        uiState: workspace?.uiState && typeof workspace.uiState === 'object' ? { ...workspace.uiState } : {},
        pinnedPositions: workspace?.pinnedPositions && typeof workspace.pinnedPositions === 'object'
            ? { ...workspace.pinnedPositions }
            : {},
        snapshot: compactSnapshotForDisk(workspace?.snapshot),
        obsidianPath: cleanText(workspace?.obsidianPath),
        savedAt: Number.isFinite(workspace?.savedAt) ? workspace.savedAt : Date.now(),
    };
    return JSON.stringify(payload, null, 2);
}

export function parseWorkspaceJSON(text) {
    if (typeof text !== 'string' || !text.trim()) {
        throw new Error('Workspace JSON is empty');
    }
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || !data.snapshot || !Array.isArray(data.snapshot.nodes)) {
        throw new Error('Invalid Dinhtree Graph workspace file');
    }
    return {
        schemaVersion: Number(data.schemaVersion) || SCHEMA_VERSION,
        id: cleanText(data.id) || stableID(data.seedsKey || data.name || 'workspace'),
        name: cleanText(data.name) || 'Citation Graph Workspace',
        seedsKey: cleanText(data.seedsKey) || createSeedsKey(data.seedItemIDs, data.seedPapers),
        libraryID: data.libraryID ?? null,
        seedItemIDs: Array.isArray(data.seedItemIDs) ? data.seedItemIDs : [],
        seedPapers: Array.isArray(data.seedPapers) ? data.seedPapers : [],
        seedTitles: Array.isArray(data.seedTitles) ? data.seedTitles : [],
        uiState: data.uiState && typeof data.uiState === 'object' ? data.uiState : {},
        pinnedPositions: data.pinnedPositions && typeof data.pinnedPositions === 'object' ? data.pinnedPositions : {},
        snapshot: compactSnapshotForDisk(data.snapshot),
        obsidianPath: cleanText(data.obsidianPath),
        savedAt: Number.isFinite(data.savedAt) ? data.savedAt : Date.now(),
    };
}

export function createWorkspaceMarkdownSummary(workspace, { jsonFileName = '' } = {}) {
    const snap = workspace?.snapshot || {};
    const nodes = Array.isArray(snap.nodes) ? snap.nodes : [];
    const edges = Array.isArray(snap.edges) ? snap.edges : [];
    const seeds = nodes.filter(n => n.isSeed);
    const inLib = nodes.filter(n => !n.external && n.local !== false);
    const sharedRefs = nodes.filter(n => n.overlapKind === 'shared-reference');
    const sharedCites = nodes.filter(n => n.overlapKind === 'shared-cited-by');
    const bridges = nodes.filter(n => n.overlapKind === 'bridge');
    const pdfNodes = nodes.filter(n => !n.isSeed && Array.isArray(n.sources) && n.sources.includes('pdf'));
    const pdfVerified = pdfNodes.filter(n => n.doi || n.isbn || n.arxivID || n.openAlexID).length;
    const savedISO = new Date(Number.isFinite(workspace?.savedAt) ? workspace.savedAt : Date.now()).toISOString();

    const lines = [
        '---',
        `title: "${(cleanText(workspace?.name) || 'Citation Graph Workspace').replace(/"/g, '\\"')}"`,
        `type: dinhtree-graph-workspace`,
        `saved_at: "${savedISO}"`,
        `nodes: ${nodes.length}`,
        `edges: ${edges.length}`,
        `in_library: ${inLib.length}`,
        `seeds: ${seeds.length}`,
        '---',
        '',
        `# ${cleanText(workspace?.name) || 'Citation Graph Workspace'}`,
        '',
    ];
    if (jsonFileName) {
        lines.push(`> [!tip]- Workspace Snapshot`, `> Interactive snapshot saved in \`${jsonFileName}\` (${savedISO}).`, '');
    }
    lines.push(
        '## Summary',
        '',
        `- **Total Papers:** ${nodes.length} (${edges.length} citation links)`,
        `- **In Zotero Library:** ${inLib.length} / ${nodes.length}`,
        `- **Multi-Seed Overlaps:** ${sharedRefs.length} shared references · ${sharedCites.length} shared cited-by · ${bridges.length} bridges`,
        pdfNodes.length ? `- **PDF Verification:** ${pdfVerified} / ${pdfNodes.length} verified` : '- **PDF Verification:** No cached PDF bibliography parsed yet',
        '',
        '## Active Seeds',
        '',
        ...(seeds.length
            ? seeds.map(s => `- **${cleanText(s.title) || s.id}** (${s.year || 'n.d.'})${s.doi ? ` · DOI: \`${s.doi}\`` : ''}`)
            : ['- None']),
        ''
    );

    const highlightList = [...bridges, ...sharedRefs, ...sharedCites].slice(0, 30);
    if (highlightList.length) {
        lines.push('## Key Shared & Bridge Papers', '');
        for (const n of highlightList) {
            const tag = n.overlapKind === 'bridge' ? 'Bridge' : (n.overlapKind === 'shared-cited-by' ? 'Shared Cited-By' : 'Shared Ref');
            const status = !n.external && n.local !== false ? 'In Library' : 'External';
            lines.push(`- [${tag} · ${status}] **${cleanText(n.title) || n.id}** (${n.year || 'n.d.'})${n.doi ? ` — \`${n.doi}\`` : ''}`);
        }
        lines.push('');
    }
    return lines.join('\n');
}

export class CitationGraphWorkspaceStore {
    constructor({
        baseDir = '',
        ioutils = globalThis.IOUtils,
        pathUtils = globalThis.PathUtils,
    } = {}) {
        this.baseDir = String(baseDir || '');
        this.ioutils = ioutils;
        this.pathUtils = pathUtils;
        this.memoryWorkspaces = new Map();
    }

    joinPath(...parts) {
        if (this.pathUtils?.join) return this.pathUtils.join(...parts);
        return parts.filter(Boolean).join('/').replace(/\/+/g, '/');
    }

    async ensureDir() {
        if (!this.baseDir || !this.ioutils?.makeDirectory) return;
        await this.ioutils.makeDirectory(this.baseDir, { createAncestors: true, ignoreExisting: true });
    }

    async readIndex() {
        if (!this.baseDir || !this.ioutils?.readUTF8) {
            return [...this.memoryWorkspaces.values()].map(({ snapshot: _s, ...meta }) => meta);
        }
        try {
            const raw = await this.ioutils.readUTF8(this.joinPath(this.baseDir, 'index.json'));
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed?.workspaces) ? parsed.workspaces : [];
        }
        catch {
            return [];
        }
    }

    async writeIndex(entries) {
        if (!this.baseDir || !this.ioutils?.writeUTF8) return;
        await this.ensureDir();
        await this.ioutils.writeUTF8(
            this.joinPath(this.baseDir, 'index.json'),
            JSON.stringify({ schemaVersion: SCHEMA_VERSION, workspaces: entries }, null, 2)
        );
    }

    async saveWorkspace({
        id = '',
        name = '',
        libraryID = null,
        seedItemIDs = [],
        seedPapers = [],
        snapshot = null,
        uiState = null,
        pinnedPositions = null,
        obsidianPath = '',
        auto = false,
    } = {}) {
        if (!snapshot || !Array.isArray(snapshot.nodes)) return null;
        const seedsKey = createSeedsKey(seedItemIDs, seedPapers);
        const wsID = cleanText(id) || (auto ? stableID(`auto:${seedsKey}`) : stableID(`${seedsKey}:${Date.now()}`));
        const seedNodes = snapshot.nodes.filter(n => n.isSeed);
        const seedTitles = seedNodes.map(n => cleanText(n.title)).filter(Boolean);
        const computedName = cleanText(name)
            || (seedTitles.length ? seedTitles.slice(0, 2).map(t => t.slice(0, 40)).join(' + ') : 'Citation Graph');
        const full = {
            schemaVersion: SCHEMA_VERSION,
            id: wsID,
            name: computedName,
            seedsKey,
            libraryID,
            seedItemIDs: [...(Array.isArray(seedItemIDs) ? seedItemIDs : [])],
            seedPapers: [...(Array.isArray(seedPapers) ? seedPapers : [])],
            seedTitles,
            uiState: uiState || {},
            pinnedPositions: pinnedPositions || {},
            snapshot: compactSnapshotForDisk(snapshot),
            obsidianPath: cleanText(obsidianPath),
            auto: Boolean(auto),
            savedAt: Date.now(),
        };

        if (this.baseDir && this.ioutils?.writeUTF8) {
            await this.ensureDir();
            await this.ioutils.writeUTF8(
                this.joinPath(this.baseDir, `${wsID}.json`),
                serializeWorkspaceJSON(full)
            );
            const entries = (await this.readIndex()).filter(e => e.id !== wsID);
            entries.unshift({
                id: full.id,
                name: full.name,
                seedsKey: full.seedsKey,
                libraryID: full.libraryID,
                seedItemIDs: full.seedItemIDs,
                seedTitles: full.seedTitles,
                nodeCount: full.snapshot.nodes.length,
                edgeCount: full.snapshot.edges.length,
                obsidianPath: full.obsidianPath,
                auto: full.auto,
                savedAt: full.savedAt,
            });
            await this.writeIndex(entries.slice(0, 80));
        }
        else {
            this.memoryWorkspaces.set(wsID, full);
        }
        return full;
    }

    async findBySeedsKey(seedsKey) {
        if (!seedsKey) return null;
        const entries = await this.readIndex();
        // Prefer explicitly named saved workspace over auto cache if both exist
        const match = entries.find(e => e.seedsKey === seedsKey && !e.auto)
            || entries.find(e => e.seedsKey === seedsKey);
        return match ? this.loadWorkspace(match.id) : null;
    }

    async listWorkspaces({ includeAuto = true } = {}) {
        const entries = await this.readIndex();
        return entries
            .filter(e => includeAuto || !e.auto)
            .sort((a, b) => Number(a.auto) - Number(b.auto) || (b.savedAt || 0) - (a.savedAt || 0));
    }

    async loadWorkspace(id) {
        if (!id) return null;
        if (!this.baseDir || !this.ioutils?.readUTF8) {
            return this.memoryWorkspaces.get(id) || null;
        }
        try {
            const raw = await this.ioutils.readUTF8(this.joinPath(this.baseDir, `${id}.json`));
            return parseWorkspaceJSON(raw);
        }
        catch {
            return null;
        }
    }

    async deleteWorkspace(id) {
        if (!id) return false;
        if (!this.baseDir || !this.ioutils?.remove) {
            return this.memoryWorkspaces.delete(id);
        }
        try {
            await this.ioutils.remove(this.joinPath(this.baseDir, `${id}.json`), { ignoreAbsent: true });
            const entries = (await this.readIndex()).filter(e => e.id !== id);
            await this.writeIndex(entries);
            return true;
        }
        catch {
            return false;
        }
    }
}

export function createZoteroWorkspaceStore({ zotero, ioutils = globalThis.IOUtils, pathUtils = globalThis.PathUtils } = {}) {
    const profileDir = String(zotero?.Profile?.dir || '');
    const baseDir = profileDir && pathUtils?.join
        ? pathUtils.join(profileDir, ...WORKSPACE_FOLDER_SEGMENTS)
        : (profileDir ? `${profileDir}/${WORKSPACE_FOLDER_SEGMENTS.join('/')}` : '');
    return new CitationGraphWorkspaceStore({ baseDir, ioutils, pathUtils });
}
