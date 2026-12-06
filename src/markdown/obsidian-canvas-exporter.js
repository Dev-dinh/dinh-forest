import {
    formatAPACitationLabel,
    formatFullAPACitation,
} from '../citations/citation-graph-layout.js';
import { normalizeForFolderMatch } from './obsidian-lit-map.js';

const MAX_CANVAS_FILENAME_LENGTH = 140;
const CARD_WIDTH = 280;
const CARD_HEIGHT = 128;

/**
 * Generates a sanitized `.canvas` filename for the active citation graph.
 */
export function createObsidianCanvasFileName(seeds = []) {
    const labels = (Array.isArray(seeds) ? seeds : [])
        .map(seed => formatAPACitationLabel(seed, { focus: false }) || String(seed?.title || '').trim())
        .filter(Boolean);
    const joined = labels.length
        ? labels.slice(0, 3).join(' + ') + (labels.length > 3 ? ` +${labels.length - 3}` : '')
        : 'Citation Network';
    const sanitized = joined
        .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, MAX_CANVAS_FILENAME_LENGTH - 16);
    return `${sanitized || 'Lit-Map'} — Lit-Map.canvas`;
}

/**
 * Converts active graph nodes and edges into Obsidian JSON Canvas v1.0 format.
 * Vault-exported papers become `"type": "file"` cards; others become rich text cards.
 */
export function createObsidianCanvasJSON({
    seeds = [],
    nodes = [],
    edges = [],
    exportedPaperFolders = new Map(),
    subdirectory = 'Dinhtree',
    includeUnconnected = false,
} = {}) {
    const nodeList = (Array.isArray(nodes) ? nodes : []).filter(n => (
        n && (includeUnconnected || n.isSeed || Number(n.degree) > 0)
    ));
    const seedSet = new Set((Array.isArray(seeds) ? seeds : []).map(s => s?.id).filter(Boolean));
    const coords = computeNormalizedCanvasCoords(nodeList);
    const includedIDs = new Set();

    const canvasNodes = nodeList.map((node, index) => {
        const pos = coords[index] || { x: (index % 5) * 340, y: Math.floor(index / 5) * 180 };
        const cid = safeCanvasID(node.id, index);
        includedIDs.add(node.id);
        const folderMatch = findFolder(node, exportedPaperFolders);
        const color = canvasColorForNode(node, seedSet);
        if (folderMatch) {
            const prefix = subdirectory ? `${subdirectory}/` : '';
            return {
                id: cid,
                type: 'file',
                file: `${prefix}${folderMatch}/${folderMatch}.md`,
                x: Math.round(pos.x),
                y: Math.round(pos.y),
                width: CARD_WIDTH,
                height: CARD_HEIGHT,
                ...(color ? { color } : {}),
            };
        }
        const shortLabel = formatAPACitationLabel(node, { focus: false }) || node.title || 'Untitled';
        const apa = formatFullAPACitation(node);
        const badges = [];
        if (node.isSeed || seedSet.has(node.id)) badges.push('Seed');
        else if (node.overlapKind === 'bridge') badges.push('Bridge');
        else if (node.overlapKind === 'shared-reference') badges.push('Shared Ref');
        else if (node.overlapKind === 'shared-cited-by') badges.push('Shared Cited-By');
        if (Number(node.inTextCount) > 0) badges.push(`Cited ${node.inTextCount}x`);
        if (node.doi) badges.push(`https://doi.org/${node.doi}`);
        else if (node.isbn) badges.push(`ISBN:${node.isbn}`);
        const textLines = [
            `### ${shortLabel}`,
            apa || node.title || '',
            badges.length ? `\n*${badges.join(' · ')}*` : '',
        ].filter(Boolean);
        return {
            id: cid,
            type: 'text',
            text: textLines.join('\n'),
            x: Math.round(pos.x),
            y: Math.round(pos.y),
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            ...(color ? { color } : {}),
        };
    });

    const nodeIDToCanvasID = new Map();
    nodeList.forEach((n, idx) => nodeIDToCanvasID.set(n.id, safeCanvasID(n.id, idx)));

    const canvasEdges = [];
    const seenEdges = new Set();
    for (const edge of Array.isArray(edges) ? edges : []) {
        const sid = typeof edge?.source === 'object' ? edge.source.id : edge?.source;
        const tid = typeof edge?.target === 'object' ? edge.target.id : edge?.target;
        if (!includedIDs.has(sid) || !includedIDs.has(tid) || sid === tid) continue;
        const key = `${sid}->${tid}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        const fromSeed = seedSet.has(sid);
        const toSeed = seedSet.has(tid);
        const isCite = !edge?.crossEdge && toSeed && !fromSeed;
        const label = edge?.crossEdge ? 'cites' : (isCite ? 'cited by' : 'references');
        const color = edge?.crossEdge ? undefined : (isCite ? '2' : '5');
        canvasEdges.push({
            id: `edge-${canvasEdges.length + 1}`,
            fromNode: nodeIDToCanvasID.get(sid),
            toNode: nodeIDToCanvasID.get(tid),
            fromSide: 'right',
            toSide: 'left',
            toEnd: 'arrow',
            label,
            ...(color ? { color } : {}),
        });
    }

    return {
        nodes: canvasNodes,
        edges: canvasEdges,
    };
}

function computeNormalizedCanvasCoords(nodeList) {
    if (!nodeList.length) return [];
    const hasCoords = nodeList.every(n => Number.isFinite(Number(n?.x)) && Number.isFinite(Number(n?.y)));
    if (!hasCoords) {
        const cols = Math.max(1, Math.ceil(Math.sqrt(nodeList.length)));
        return nodeList.map((_, i) => ({
            x: (i % cols) * (CARD_WIDTH + 90),
            y: Math.floor(i / cols) * (CARD_HEIGHT + 70),
        }));
    }
    const xs = nodeList.map(n => Number(n.x));
    const ys = nodeList.map(n => Number(n.y));
    const cx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const cy = ys.reduce((a, b) => a + b, 0) / ys.length;
    const scale = 3.2;
    return nodeList.map(n => ({
        x: (Number(n.x) - cx) * scale,
        y: (Number(n.y) - cy) * scale,
    }));
}

function canvasColorForNode(node, seedSet) {
    if (node?.isSeed || seedSet.has(node?.id)) return '4'; // Green
    if (node?.overlapKind === 'bridge') return '6'; // Purple/Rose
    if (node?.overlapKind === 'shared-reference') return '3'; // Yellow/Gold
    if (node?.overlapKind === 'shared-cited-by') return '5'; // Cyan
    return '';
}

function findFolder(node, exportedPaperFolders) {
    if (!(exportedPaperFolders instanceof Map) || !exportedPaperFolders.size) return '';
    const norm = normalizeForFolderMatch(node?.title);
    if (norm.length >= 4 && exportedPaperFolders.has(norm)) {
        return exportedPaperFolders.get(norm);
    }
    return '';
}

function safeCanvasID(rawID, index) {
    const cleaned = String(rawID || `node-${index}`).replace(/[^A-Za-z0-9_-]/gu, '-');
    return `${cleaned}-${index}`;
}
