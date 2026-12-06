export function seedCitationGraphPositions(nodes, {
    width = 800,
    height = 600,
} = {}) {
    const centerX = finiteDimension(width, 800) / 2;
    const centerY = finiteDimension(height, 600) / 2;
    const radius = Math.max(40, Math.min(centerX, centerY) * 0.72);
    for (const node of Array.isArray(nodes) ? nodes : []) {
        if (Number.isFinite(node?.x) && Number.isFinite(node?.y)) continue;
        const first = stableHash(String(node?.id || ''));
        const second = stableHash(`${String(node?.id || '')}\u0000radius`);
        const angle = (first / 0x1_0000_0000) * Math.PI * 2;
        const distance = radius * (0.28 + (second / 0x1_0000_0000) * 0.72);
        node.x = centerX + Math.cos(angle) * distance;
        node.y = centerY + Math.sin(angle) * distance;
        node.vx = Number.isFinite(node.vx) ? node.vx : 0;
        node.vy = Number.isFinite(node.vy) ? node.vy : 0;
    }
    return nodes;
}

export function createCitationGraphRandom(nodes) {
    const seed = (Array.isArray(nodes) ? nodes : [])
        .map(node => String(node?.id || ''))
        .sort()
        .reduce((value, id) => stableHash(`${value}:${id}`), 0x811c9dc5);
    let state = seed || 0x6d2b79f5;
    return () => {
        state += 0x6d2b79f5;
        let value = state;
        value = Math.imul(value ^ value >>> 15, value | 1);
        value ^= value + Math.imul(value ^ value >>> 7, value | 61);
        return ((value ^ value >>> 14) >>> 0) / 0x1_0000_0000;
    };
}

export function filterCitationGraph({
    nodes,
    edges,
    focusNodeID = '',
    focusNodeIDs = [],
    filters = {},
}) {
    const allNodes = Array.isArray(nodes) ? nodes : [];
    const nodeByID = new Map(allNodes.map(node => [String(node?.id || ''), node]));
    const seedSet = new Set(
        (Array.isArray(focusNodeIDs) ? focusNodeIDs : [])
            .map(id => String(id || '').trim())
            .filter(Boolean)
    );
    if (focusNodeID) seedSet.add(String(focusNodeID));
    for (const node of allNodes) {
        if (node?.isSeed && node?.id) seedSet.add(String(node.id));
    }

    const legacyDirection = normalizeDirection(filters.direction);
    const showReferences = typeof filters.showReferences === 'boolean'
        ? filters.showReferences
        : legacyDirection !== 'cited-by';
    const showCitedBy = typeof filters.showCitedBy === 'boolean'
        ? filters.showCitedBy
        : legacyDirection !== 'references';
    const showCrossEdges = filters.showCrossEdges !== false;
    const soloSeedID = filters.soloSeedID && seedSet.has(String(filters.soloSeedID))
        ? String(filters.soloSeedID)
        : '';
    const overlapKindFilter = String(filters.overlapKind || '').trim();

    const normalizedEdges = (Array.isArray(edges) ? edges : [])
        .map(normalizeEdge)
        .filter(edge => edge && nodeByID.has(edge.source)
            && nodeByID.has(edge.target));

    const activeEdges = normalizedEdges.filter(edge => {
        if (edge.crossEdge) return showCrossEdges;
        const fromSeed = seedSet.has(edge.source);
        const toSeed = seedSet.has(edge.target);
        if (fromSeed && !toSeed) return showReferences;
        if (toSeed && !fromSeed) return showCitedBy;
        if (!fromSeed && !toSeed) {
            const targetNode = nodeByID.get(edge.target);
            const sourceNode = nodeByID.get(edge.source);
            if (targetNode?.role === 'reference') return showReferences;
            if (sourceNode?.role === 'citation') return showCitedBy;
        }
        return true;
    });

    const startSeeds = soloSeedID ? [soloSeedID] : [...seedSet];
    const reachable = reachableNodeIDs(
        startSeeds,
        activeEdges,
        { showReferences, showCitedBy, showCrossEdges },
        boundedHopDepth(filters.hopDepth)
    );
    const visibleIDs = new Set();
    for (const node of allNodes) {
        const id = String(node?.id || '');
        if (soloSeedID && seedSet.has(id) && id !== soloSeedID) {
            // Keep inactive seeds out unless solo seed links to them directly
            if (!reachable || !reachable.has(id)) continue;
        }
        if (reachable && !reachable.has(id)) continue;
        if (filters.sharedOnly && seedSet.size > 1 && !seedSet.has(id) && !(Number(node?.seedOverlapCount) >= 2)) {
            continue;
        }
        if (overlapKindFilter && !seedSet.has(id) && !nodeMatchesOverlapKind(node, overlapKindFilter)) {
            continue;
        }
        if (!matchesNodeFilters(node, filters)) continue;
        visibleIDs.add(id);
    }
    return {
        nodes: allNodes.filter(node => visibleIDs.has(String(node?.id || ''))),
        edges: activeEdges.filter(edge => (
            visibleIDs.has(edge.source) && visibleIDs.has(edge.target)
        )),
    };
}

function nodeMatchesOverlapKind(node, kind) {
    if (!node || !kind) return false;
    if (Array.isArray(node.overlapKinds) && node.overlapKinds.length) {
        return node.overlapKinds.includes(kind);
    }
    return node.overlapKind === kind;
}

function reachableNodeIDs(seedIDs, edges, directionSpec, hopDepth) {
    const starts = (Array.isArray(seedIDs) ? seedIDs : [seedIDs]).filter(Boolean);
    if (!starts.length || hopDepth === null) return null;
    const opts = typeof directionSpec === 'object' && directionSpec !== null
        ? directionSpec
        : {
            showReferences: directionSpec !== 'cited-by',
            showCitedBy: directionSpec !== 'references',
            showCrossEdges: true,
        };
    const seen = new Set(starts);
    let frontier = new Set(starts);
    for (let depth = 0; depth < hopDepth && frontier.size; depth += 1) {
        const next = new Set();
        for (const edge of edges) {
            if (edge.crossEdge) {
                if (!opts.showCrossEdges) continue;
                if (frontier.has(edge.source) && !seen.has(edge.target)) {
                    seen.add(edge.target);
                    next.add(edge.target);
                }
                if (frontier.has(edge.target) && !seen.has(edge.source)) {
                    seen.add(edge.source);
                    next.add(edge.source);
                }
                continue;
            }
            if (opts.showReferences && frontier.has(edge.source) && !seen.has(edge.target)) {
                seen.add(edge.target);
                next.add(edge.target);
            }
            if (opts.showCitedBy && frontier.has(edge.target) && !seen.has(edge.source)) {
                seen.add(edge.source);
                next.add(edge.source);
            }
        }
        frontier = next;
    }
    return seen;
}

function matchesNodeFilters(node, filters) {
    const year = Number(node?.year);
    const yearFrom = normalizedOptionalInteger(filters.yearFrom);
    const yearTo = normalizedOptionalInteger(filters.yearTo);
    if (yearFrom !== null && (!Number.isSafeInteger(year) || year < yearFrom)) {
        return false;
    }
    if (yearTo !== null && (!Number.isSafeInteger(year) || year > yearTo)) {
        return false;
    }
    const citationMin = normalizedOptionalInteger(filters.citationMin);
    const citations = Number(node?.citationCount ?? node?.inDegree ?? 0);
    if (citationMin !== null && citations < citationMin) return false;
    if (filters.locality === 'local' && node?.local === false) return false;
    if (filters.locality === 'external' && node?.local !== false) return false;
    return matchesOne(node?.type, filters.types)
        && matchesMany(node?.authors, filters.authors)
        && matchesOne(node?.source ?? node?.journal, filters.sources)
        && matchesMany(node?.subjects, filters.subjects);
}

function matchesOne(value, selected) {
    const choices = normalizedChoices(selected);
    return !choices.size || choices.has(normalizedChoice(value));
}

function matchesMany(values, selected) {
    const choices = normalizedChoices(selected);
    if (!choices.size) return true;
    return (Array.isArray(values) ? values : []).some(value => (
        choices.has(normalizedChoice(
            typeof value === 'string' ? value : value?.name
        ))
    ));
}

function normalizedChoices(values) {
    return new Set((Array.isArray(values) ? values : [])
        .map(normalizedChoice)
        .filter(Boolean));
}

function normalizedChoice(value) {
    return String(value ?? '').trim().toLocaleLowerCase();
}

function normalizeEdge(edge) {
    const source = typeof edge?.source === 'object' ? edge.source.id : edge?.source;
    const target = typeof edge?.target === 'object' ? edge.target.id : edge?.target;
    if (!source || !target || source === target) return null;
    return { ...edge, source: String(source), target: String(target) };
}

function normalizeDirection(value) {
    return value === 'references' || value === 'cited-by' ? value : 'both';
}

function boundedHopDepth(value) {
    if (value === null || value === undefined || value === '') return null;
    const depth = Number(value);
    return Number.isSafeInteger(depth) && depth >= 0 && depth <= 8 ? depth : 1;
}

function normalizedOptionalInteger(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
}

function finiteDimension(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}

function stableHash(value) {
    let hash = 0x811c9dc5;
    for (const character of String(value)) {
        hash ^= character.codePointAt(0);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

export function computeTimelinePositions(
    nodes,
    { width = 800, height = 600, focusNodeID = '', focusNodeIDs = [], edges = [] } = {}
) {
    const list = Array.isArray(nodes) ? nodes : [];
    const safeW = finiteDimension(width, 800);
    const safeH = finiteDimension(height, 600);
    const paddingX = Math.min(84, Math.max(48, safeW * 0.08));
    const paddingTop = 44;
    const paddingBottom = 52;
    const roles = classifyCitationRoles(list, edges, focusNodeID, focusNodeIDs);
    for (const node of list) {
        if (node) node.role = roles.get(String(node.id || '')) || 'other';
    }
    const validYears = list
        .map(n => Number(n?.year))
        .filter(y => Number.isSafeInteger(y) && y >= 1800 && y <= 2100);
    const hasUnknown = list.some(n => {
        const y = Number(n?.year);
        return !Number.isSafeInteger(y) || y < 1800 || y > 2100;
    });
    const minYear = validYears.length ? Math.min(...validYears) : 2020;
    const maxYear = validYears.length ? Math.max(...validYears) : 2020;
    const span = Math.max(1, maxYear - minYear);
    const yearAreaWidth = Math.max(120, (safeW - paddingX * 2) * (hasUnknown && validYears.length ? 0.86 : 1));
    const unknownYearX = paddingX + (validYears.length ? (safeW - paddingX * 2) * 0.96 : (safeW - paddingX * 2) * 0.5);

    const buckets = new Map();
    for (const node of list) {
        const y = Number(node?.year);
        const bucketKey = Number.isSafeInteger(y) && y >= 1800 && y <= 2100 ? y : 'unknown';
        const bucket = buckets.get(bucketKey) || [];
        bucket.push(node);
        buckets.set(bucketKey, bucket);
    }

    const usableH = Math.max(120, safeH - paddingTop - paddingBottom);
    const midY = paddingTop + usableH / 2;
    const hasDirectedRoles = list.some(n => n?.role === 'reference' || n?.role === 'citation');
    const roleAnchorY = role => {
        if (!hasDirectedRoles) return midY;
        if (role === 'reference') return paddingTop + usableH * 0.24;
        if (role === 'citation') return paddingTop + usableH * 0.76;
        return midY;
    };

    for (const [bucketKey, bucket] of buckets) {
        const x = bucketKey === 'unknown'
            ? unknownYearX
            : validYears.length && maxYear === minYear
                ? paddingX + yearAreaWidth / 2
                : paddingX + ((bucketKey - minYear) / span) * yearAreaWidth;

        if (!hasDirectedRoles) {
            bucket.sort((a, b) => {
                if (a.id === focusNodeID) return -1;
                if (b.id === focusNodeID) return 1;
                return (b.degree || 0) - (a.degree || 0) || String(a.id).localeCompare(String(b.id));
            });
            const step = Math.min(48, usableH / Math.max(2, bucket.length + 1));
            for (let i = 0; i < bucket.length; i++) {
                const offsetIdx = i === 0
                    ? 0
                    : (i % 2 === 1 ? Math.ceil(i / 2) : -Math.ceil(i / 2));
                const py = clampDimension(midY + offsetIdx * step, paddingTop, safeH - paddingBottom);
                bucket[i].x = x;
                bucket[i].y = py;
                bucket[i].tx = x;
                bucket[i].ty = py;
                bucket[i].vx = 0;
                bucket[i].vy = 0;
            }
            continue;
        }

        const subGroups = new Map();
        for (const node of bucket) {
            const key = node.role || 'other';
            const group = subGroups.get(key) || [];
            group.push(node);
            subGroups.set(key, group);
        }
        for (const [role, group] of subGroups) {
            group.sort((a, b) => (
                (b.citationCount || b.degree || 0) - (a.citationCount || a.degree || 0)
                || String(a.id).localeCompare(String(b.id))
            ));
            const anchor = roleAnchorY(role);
            const step = Math.min(36, (usableH * 0.36) / Math.max(1, group.length));
            for (let i = 0; i < group.length; i++) {
                const offsetIdx = i === 0
                    ? 0
                    : (i % 2 === 1 ? Math.ceil(i / 2) : -Math.ceil(i / 2));
                const py = clampDimension(anchor + offsetIdx * step, paddingTop, safeH - paddingBottom);
                group[i].x = x;
                group[i].y = py;
                group[i].tx = x;
                group[i].ty = py;
                group[i].vx = 0;
                group[i].vy = 0;
            }
        }
    }

    const years = [...buckets.keys()].filter(k => typeof k === 'number').sort((a, b) => a - b);
    const ticks = [];
    if (years.length) {
        const approxTicks = Math.max(2, Math.min(8, Math.floor(yearAreaWidth / 75)));
        const yearStep = Math.max(1, Math.ceil((maxYear - minYear) / approxTicks));
        for (let yr = minYear; yr <= maxYear; yr += yearStep) {
            const x = maxYear === minYear
                ? paddingX + yearAreaWidth / 2
                : paddingX + ((yr - minYear) / span) * yearAreaWidth;
            ticks.push({ label: String(yr), x });
        }
    }
    if (hasUnknown) ticks.push({ label: 'n.d.', x: unknownYearX });
    return { years, minYear, maxYear, paddingX, innerWidth: yearAreaWidth, unknownYearX, ticks };
}

const NOBILITY_PARTICLES = new Set([
    'van', 'von', 'de', 'del', 'della', 'la', 'le', 'da', 'di', 'der', 'den', 'ter', 'ten',
]);
const NAME_SUFFIXES = new Set(['jr', 'jr.', 'sr', 'sr.', 'ii', 'iii', 'iv', 'phd']);

export function extractAuthorSurname(author) {
    const raw = String(author || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    if (raw.includes(',')) {
        const surname = raw.split(',')[0].replace(/[.,;:]+$/, '').trim();
        return surname;
    }
    let parts = raw.split(' ').filter(Boolean);
    if (!parts.length) return '';
    while (parts.length > 1 && NAME_SUFFIXES.has(parts[parts.length - 1].toLowerCase())) {
        parts = parts.slice(0, -1);
    }
    // Compact journal style: "Birch K", "Schwartz HM", "van der Meer K"
    if (parts.length >= 2 && /^[A-Z]{1,4}\.?$/.test(parts[parts.length - 1])) {
        let end = parts.length - 1;
        while (end > 1 && /^[A-Z]{1,4}\.?$/.test(parts[end - 1])) {
            end -= 1;
        }
        return parts.slice(0, end).join(' ').replace(/[.,;:]+$/, '').trim();
    }
    let idx = parts.length - 1;
    while (idx > 0 && NOBILITY_PARTICLES.has(parts[idx - 1].toLowerCase())) {
        idx -= 1;
    }
    return parts.slice(idx).join(' ').replace(/[.,;:]+$/, '').trim();
}

export function formatAPACitationLabel(node, { focus = false } = {}) {
    const yr = Number(node?.year);
    const yearStr = Number.isSafeInteger(yr) && yr >= 1800 && yr <= 2100 ? String(yr) : '';
    const surnames = extractAuthorSurnames(node);
    const title = cleanTitleText(node?.title);
    if (!surnames.length) {
        const stem = truncateAtWordBoundary(title || 'Untitled', 18);
        return yearStr ? `${stem} (${yearStr})` : stem;
    }
    const authorPart = surnames.length === 1
        ? surnames[0]
        : surnames.length === 2
            ? `${surnames[0]} & ${surnames[1]}`
            : `${surnames[0]} et al.`;
    const base = yearStr ? `${authorPart} (${yearStr})` : authorPart;
    if (focus && title) {
        return `${base} — ${truncateAtWordBoundary(title, 26)}`;
    }
    return base;
}

export function formatAPAListLabel(node) {
    const base = formatAPACitationLabel(node, { focus: false });
    const title = cleanTitleText(node?.title);
    const surnames = extractAuthorSurnames(node);
    if (surnames.length && title) {
        return `${base} — ${truncateAtWordBoundary(title, 88)}`;
    }
    if (title) {
        const yr = Number(node?.year);
        const yearStr = Number.isSafeInteger(yr) && yr >= 1800 && yr <= 2100 ? ` (${yr})` : '';
        return `${truncateAtWordBoundary(title, 88)}${yearStr}`;
    }
    return base;
}

export function formatFullAPACitation(node) {
    const formattedAuthors = extractRawAuthorStrings(node)
        .map(formatSingleAPAAuthor)
        .filter(Boolean);
    const yr = Number(node?.year);
    const yearStr = Number.isSafeInteger(yr) && yr >= 1800 && yr <= 2100 ? String(yr) : 'n.d.';
    const title = cleanTitleText(node?.title).replace(/\.+$/, '') || 'Untitled paper';
    const venue = String(node?.venue || node?.journal || '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
    const cleanDOI = String(node?.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').trim();
    const arxivID = String(node?.arxivID || '').trim();
    const identifier = cleanDOI
        ? `https://doi.org/${cleanDOI}`
        : arxivID
            ? `https://arxiv.org/abs/${arxivID}`
            : '';

    let authorsStr = '';
    if (formattedAuthors.length === 1) {
        authorsStr = formattedAuthors[0];
    }
    else if (formattedAuthors.length === 2) {
        authorsStr = `${formattedAuthors[0]}, & ${formattedAuthors[1]}`;
    }
    else if (formattedAuthors.length > 2 && formattedAuthors.length <= 6) {
        authorsStr = `${formattedAuthors.slice(0, -1).join(', ')}, & ${formattedAuthors[formattedAuthors.length - 1]}`;
    }
    else if (formattedAuthors.length > 6) {
        authorsStr = `${formattedAuthors.slice(0, 5).join(', ')}, ... ${formattedAuthors[formattedAuthors.length - 1]}`;
    }

    const parts = authorsStr
        ? [`${authorsStr} (${yearStr}).`, `${title}.`]
        : [`${title}. (${yearStr}).`];
    if (venue) parts.push(`${venue}.`);
    if (identifier) parts.push(identifier);
    return parts.join(' ').trim();
}

export function classifyCitationRoles(nodes, edges, focusNodeID = '', focusNodeIDs = []) {
    const list = Array.isArray(nodes) ? nodes : [];
    const seedSet = new Set(
        (Array.isArray(focusNodeIDs) ? focusNodeIDs : [])
            .map(id => String(id || '').trim())
            .filter(Boolean)
    );
    if (focusNodeID) seedSet.add(String(focusNodeID));
    for (const node of list) {
        if (node?.isSeed && node?.id) seedSet.add(String(node.id));
    }
    const roles = new Map();
    for (const sid of seedSet) roles.set(sid, 'seed');
    for (const edge of Array.isArray(edges) ? edges : []) {
        const sourceID = String(typeof edge?.source === 'object' ? edge.source?.id : edge?.source || '');
        const targetID = String(typeof edge?.target === 'object' ? edge.target?.id : edge?.target || '');
        if (!sourceID || !targetID || sourceID === targetID) continue;
        if (seedSet.has(sourceID) && !seedSet.has(targetID)) {
            roles.set(targetID, 'reference');
        }
        else if (seedSet.has(targetID) && !seedSet.has(sourceID) && !roles.has(sourceID)) {
            roles.set(sourceID, 'citation');
        }
    }
    for (const node of list) {
        const id = String(node?.id || '');
        if (!id || roles.has(id)) continue;
        if (node?.relation === 'reference') roles.set(id, 'reference');
        else if (node?.relation === 'cited-by') roles.set(id, 'citation');
        else roles.set(id, 'other');
    }
    return roles;
}

export function computeGravityPositions(
    nodes,
    edges = [],
    { width = 800, height = 600, focusNodeID = '', focusNodeIDs = [] } = {}
) {
    const list = Array.isArray(nodes) ? nodes : [];
    const safeW = finiteDimension(width, 800);
    const safeH = finiteDimension(height, 600);
    const roles = classifyCitationRoles(list, edges, focusNodeID, focusNodeIDs);
    const refs = [];
    const cites = [];
    const others = [];
    const multiSeeds = [];
    let seedNode = null;

    for (const node of list) {
        const role = roles.get(String(node?.id || '')) || 'other';
        if (node?.isSeed || role === 'seed') {
            node.role = 'seed';
            multiSeeds.push(node);
            if (!seedNode || String(node.id) === String(focusNodeID)) seedNode = node;
            continue;
        }
        node.role = role;
        if (role === 'reference') refs.push(node);
        else if (role === 'citation') cites.push(node);
        else others.push(node);
    }

    const setPos = (node, tx, ty) => {
        const x = clampDimension(tx, 54, safeW - 54);
        const y = clampDimension(ty, 46, safeH - 46);
        node.tx = x;
        node.ty = y;
        node.x = x;
        node.y = y;
        node.vx = 0;
        node.vy = 0;
    };

    const singleSided = (refs.length > 0 && cites.length === 0)
        || (cites.length > 0 && refs.length === 0);

    if (multiSeeds.length > 1) {
        const angleStep = (Math.PI * 2) / multiSeeds.length;
        const ringR = Math.min(safeW, safeH) * (multiSeeds.length === 2 ? 0.25 : 0.24);
        multiSeeds.forEach((sNode, idx) => {
            const angle = idx * angleStep - (multiSeeds.length === 2 ? 0 : Math.PI / 2);
            setPos(sNode, safeW / 2 + Math.cos(angle) * ringR, safeH / 2 + Math.sin(angle) * ringR);
        });
        const seedById = new Map(multiSeeds.map(s => [s.id, s]));
        const overlapNodes = [];
        const singleSeedFan = [];
        for (const node of [...refs, ...cites]) {
            if (Number(node.seedOverlapCount) >= 2) overlapNodes.push(node);
            else singleSeedFan.push(node);
        }
        overlapNodes.sort((a, b) => (
            (b.seedOverlapCount || 0) - (a.seedOverlapCount || 0)
            || (b.citationCount || b.degree || 0) - (a.citationCount || a.degree || 0)
        ));
        overlapNodes.forEach((node, idx) => {
            const linked = (Array.isArray(node.connectedSeedIDs) ? node.connectedSeedIDs : [])
                .map(id => seedById.get(id))
                .filter(Boolean);
            const avgX = linked.length ? linked.reduce((s, n) => s + n.x, 0) / linked.length : safeW / 2;
            const avgY = linked.length ? linked.reduce((s, n) => s + n.y, 0) / linked.length : safeH / 2;
            const colSpread = Math.min(240, overlapNodes.length * 26);
            const t = overlapNodes.length > 1 ? (idx / (overlapNodes.length - 1)) - 0.5 : 0;
            const laneY = node.overlapKind === 'bridge'
                ? avgY
                : node.overlapKind === 'shared-reference'
                    ? avgY - Math.min(72, 24 + (idx % 3) * 24)
                    : avgY + Math.min(72, 24 + (idx % 3) * 24);
            setPos(node, avgX + t * colSpread, laneY);
        });
        singleSeedFan.forEach((node, idx) => {
            const linked = (Array.isArray(node.connectedSeedIDs) ? node.connectedSeedIDs : [])
                .map(id => seedById.get(id))
                .filter(Boolean);
            const anchor = linked[0] || seedNode || multiSeeds[0];
            const outwardAngle = Math.atan2(anchor.y - safeH / 2, anchor.x - safeW / 2);
            const fanSpread = ((((idx * 13) % 11) / 10) - 0.5) * (Math.PI * 0.95);
            const r = 118 + (idx % 5) * 28;
            setPos(
                node,
                anchor.x + Math.cos(outwardAngle + fanSpread) * r,
                anchor.y + Math.sin(outwardAngle + fanSpread) * r
            );
        });
    }
    else if (singleSided) {
        if (seedNode) {
            setPos(seedNode, safeW / 2, Math.max(66, Math.min(104, safeH * 0.16)));
        }
        const fan = (refs.length ? refs : cites).sort((a, b) => (
            (b.citationCount || b.degree || 0) - (a.citationCount || a.degree || 0)
            || (b.year || 0) - (a.year || 0)
            || String(a.id).localeCompare(String(b.id))
        ));
        const total = fan.length;
        const tierCount = total > 28 ? 5 : total > 12 ? 4 : Math.max(1, Math.min(3, Math.ceil(total / 4)));
        const startY = Math.max(175, safeH * 0.30);
        const endY = Math.max(startY + 60, safeH - (others.length ? 92 : 62));
        const minSpan = Math.max(240, safeW * 0.40);
        const maxSpan = Math.max(460, safeW * 0.90);
        const tiers = Array.from({ length: tierCount }, () => []);
        fan.forEach((node, idx) => {
            const tierIdx = Math.min(tierCount - 1, Math.floor((idx / Math.max(1, total)) * tierCount));
            tiers[tierIdx].push(node);
        });
        tiers.forEach((tierNodes, tierIdx) => {
            if (!tierNodes.length) return;
            const spanW = tierCount === 1
                ? maxSpan * 0.72
                : minSpan + (tierIdx / (tierCount - 1)) * (maxSpan - minSpan);
            const baseY = tierCount === 1
                ? (startY + endY) / 2
                : startY + (tierIdx / (tierCount - 1)) * (endY - startY);
            const stepX = tierNodes.length > 1 ? spanW / (tierNodes.length - 1) : 0;
            tierNodes.forEach((node, idxInTier) => {
                const tx = tierNodes.length > 1
                    ? (safeW / 2) - spanW / 2 + idxInTier * stepX
                    : safeW / 2;
                const stagger = tierNodes.length > 3
                    ? (idxInTier % 2 === 0 ? -16 : 16)
                    : 0;
                setPos(node, tx, baseY + stagger);
            });
        });
    }
    else {
        if (seedNode) {
            setPos(seedNode, safeW / 2, safeH / 2);
        }
        placeWing(refs, {
            minX: 72,
            maxX: safeW * 0.37,
            safeH: others.length ? safeH - 72 : safeH,
            side: 'left',
            setPos,
        });
        placeWing(cites, {
            minX: safeW * 0.63,
            maxX: safeW - 72,
            safeH: others.length ? safeH - 72 : safeH,
            side: 'right',
            setPos,
        });
    }

    if (others.length) {
        if (refs.length || cites.length) {
            const cols = Math.min(others.length, Math.max(4, Math.floor((safeW - 120) / 110)));
            const spacing = cols > 1 ? (safeW - 140) / (cols - 1) : 0;
            others.forEach((node, idx) => {
                const tx = cols > 1 ? 70 + (idx % cols) * spacing : safeW / 2;
                const ty = safeH - 48 - Math.floor(idx / cols) * 40;
                setPos(node, tx, ty);
            });
        }
        else {
            seedCitationGraphPositions(others, { width: safeW, height: safeH });
            for (const node of others) {
                if (node === seedNode) continue;
                node.tx = node.x;
                node.ty = node.y;
            }
        }
    }
    return { roles };
}

export function computeColumnsPositions(
    nodes,
    edges = [],
    { width = 800, height = 600, focusNodeID = '', focusNodeIDs = [] } = {}
) {
    const list = Array.isArray(nodes) ? nodes : [];
    const safeW = finiteDimension(width, 800);
    const safeH = finiteDimension(height, 600);
    const roles = classifyCitationRoles(list, edges, focusNodeID, focusNodeIDs);
    const refs = [];
    const cites = [];
    const others = [];
    const multiSeeds = [];
    let seedNode = null;

    for (const node of list) {
        const role = roles.get(String(node?.id || '')) || 'other';
        if (node?.isSeed || role === 'seed') {
            node.role = 'seed';
            multiSeeds.push(node);
            if (!seedNode || String(node.id) === String(focusNodeID)) seedNode = node;
            continue;
        }
        node.role = role;
        if (role === 'reference') refs.push(node);
        else if (role === 'citation') cites.push(node);
        else others.push(node);
    }

    const setPos = (node, tx, ty) => {
        const x = clampDimension(tx, 48, safeW - 48);
        const y = clampDimension(ty, 52, safeH - 48);
        node.tx = x;
        node.ty = y;
        node.x = x;
        node.y = y;
        node.vx = 0;
        node.vy = 0;
    };

    if (multiSeeds.length > 1) {
        const stepY = Math.min(90, (safeH - 140) / Math.max(1, multiSeeds.length));
        const startY = safeH / 2 - ((multiSeeds.length - 1) * stepY) / 2;
        multiSeeds.forEach((sNode, idx) => {
            setPos(sNode, safeW / 2, startY + idx * stepY);
        });
    }
    else if (seedNode) {
        setPos(seedNode, safeW / 2, safeH / 2);
    }

    const bandMargin = 16;
    const bandWidth = Math.max(160, safeW * 0.34);
    const leftBand = { x: bandMargin, width: bandWidth, role: 'reference', count: refs.length };
    const rightBand = { x: safeW - bandMargin - bandWidth, width: bandWidth, role: 'citation', count: cites.length };

    layoutColumnBand(refs, leftBand.x, leftBand.width, safeH, setPos);
    layoutColumnBand(cites, rightBand.x, rightBand.width, safeH, setPos);

    if (others.length) {
        const centerX = safeW / 2;
        others.forEach((node, idx) => {
            const offset = (idx % 3) - 1;
            const ty = safeH * 0.68 + Math.floor(idx / 3) * 44;
            setPos(node, centerX + offset * 68, ty);
        });
    }

    return { bands: [leftBand, rightBand] };
}

function layoutColumnBand(bandNodes, bandX, bandW, safeH, setPos) {
    if (!bandNodes.length) return;
    const ordered = [...bandNodes].sort((a, b) => (
        (Number(a?.year) || 0) - (Number(b?.year) || 0)
        || (b.citationCount || b.degree || 0) - (a.citationCount || a.degree || 0)
        || String(a.id).localeCompare(String(b.id))
    ));
    const lanes = ordered.length > 36 ? 4 : ordered.length > 18 ? 3 : ordered.length > 8 ? 2 : 1;
    const rows = Math.max(1, Math.ceil(ordered.length / lanes));
    const innerPad = 36;
    const usableW = Math.max(40, bandW - innerPad * 2);
    const topY = 74;
    const usableH = Math.max(80, safeH - topY - 46);
    ordered.forEach((node, idx) => {
        const lane = idx % lanes;
        const row = Math.floor(idx / lanes);
        const tx = lanes === 1
            ? bandX + bandW / 2
            : bandX + innerPad + (lane / (lanes - 1)) * usableW;
        const ty = rows === 1
            ? safeH / 2
            : topY + (row / Math.max(1, rows - 1)) * usableH;
        setPos(node, tx, ty);
    });
}

function placeWing(wingNodes, { minX, maxX, safeH, side, setPos }) {
    if (!wingNodes.length) return;
    const ordered = [...wingNodes].sort((a, b) => (
        (Number(a?.year) || 0) - (Number(b?.year) || 0)
        || (b.citationCount || b.degree || 0) - (a.citationCount || a.degree || 0)
        || String(a.id).localeCompare(String(b.id))
    ));
    const lanes = ordered.length > 24 ? 3 : ordered.length > 9 ? 2 : 1;
    const rows = Math.max(1, Math.ceil(ordered.length / lanes));
    const usableH = Math.max(100, safeH - 120);
    ordered.forEach((node, idx) => {
        const lane = idx % lanes;
        const row = Math.floor(idx / lanes);
        const fracX = lanes === 1 ? 0.5 : lane / (lanes - 1);
        const progressY = rows === 1 ? 0.5 : row / (rows - 1);
        const arcBow = Math.sin(progressY * Math.PI) * (side === 'left' ? -18 : 18);
        const tx = minX + fracX * (maxX - minX) + arcBow;
        const ty = 64 + progressY * usableH;
        setPos(node, tx, ty);
    });
}

function extractRawAuthorStrings(node) {
    return (Array.isArray(node?.authors) ? node.authors : [])
        .map(author => (typeof author === 'string'
            ? author
            : author?.name || [author?.firstName, author?.lastName].filter(Boolean).join(' ')))
        .map(value => String(value || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

function extractAuthorSurnames(node) {
    return extractRawAuthorStrings(node).map(extractAuthorSurname).filter(Boolean);
}

function formatSingleAPAAuthor(raw) {
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (cleaned.includes(',')) {
        const [surnameRaw, givenRaw = ''] = cleaned.split(',', 2);
        const surname = surnameRaw.replace(/[.,;:]+$/, '').trim();
        const initials = formatInitials(givenRaw);
        return initials ? `${surname}, ${initials}` : surname;
    }
    let parts = cleaned.split(' ').filter(Boolean);
    while (parts.length > 1 && NAME_SUFFIXES.has(parts[parts.length - 1].toLowerCase())) {
        parts = parts.slice(0, -1);
    }
    if (parts.length >= 2 && /^[A-Z]{1,4}\.?$/.test(parts[parts.length - 1])) {
        let end = parts.length - 1;
        while (end > 1 && /^[A-Z]{1,4}\.?$/.test(parts[end - 1])) {
            end -= 1;
        }
        const surname = parts.slice(0, end).join(' ').replace(/[.,;:]+$/, '').trim();
        const rawInitials = parts.slice(end).join(' ').replace(/\./g, '').replace(/\s+/g, '');
        const initials = rawInitials.split('').filter(Boolean).map(ch => `${ch}.`).join(' ');
        return initials ? `${surname}, ${initials}` : surname;
    }
    const surname = extractAuthorSurname(cleaned);
    const surnameCount = surname ? surname.split(' ').length : 1;
    const givenParts = parts.slice(0, Math.max(0, parts.length - surnameCount));
    const initials = formatInitials(givenParts.join(' '));
    return initials ? `${surname}, ${initials}` : surname;
}

function formatInitials(given) {
    const tokens = String(given || '').replace(/\./g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return '';
    return tokens.map(token => {
        if (/^[A-Z]{2,4}$/.test(token)) {
            return token.split('').map(ch => `${ch}.`).join(' ');
        }
        const firstChar = [...token][0];
        return firstChar ? `${firstChar.toUpperCase()}.` : '';
    }).filter(Boolean).join(' ');
}

function cleanTitleText(value) {
    return String(value || '')
        .replace(/^["'\u201c\u201d'(\[]+/, '')
        .replace(/["'\u201c\u201d')\]]+$/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function truncateAtWordBoundary(text, maxLength) {
    const cleaned = String(text || '').trim();
    if (!cleaned || cleaned.length <= maxLength) return cleaned;
    const slice = cleaned.slice(0, maxLength);
    const lastSpace = slice.lastIndexOf(' ');
    const stem = lastSpace >= Math.floor(maxLength * 0.55) ? slice.slice(0, lastSpace) : slice;
    return `${stem.replace(/[.,;:\-]+$/, '')}…`;
}

function clampDimension(value, min, max) {
    if (min > max) return (min + max) / 2;
    return Math.max(min, Math.min(max, value));
}

const CLUSTER_PALETTE = [
    '#6366f1',
    '#10b981',
    '#f59e0b',
    '#ec4899',
    '#06b6d4',
    '#8b5cf6',
    '#ef4444',
    '#14b8a6',
];
const CLUSTER_STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'under',
    'evidence', 'analysis', 'study', 'paper', 'market', 'economic', 'economy',
]);

/**
 * Ranks external non-seed papers by combined thesis priority:
 * seed overlap count * 30 + in-text citation frequency * 10 + log10(global citations + 1) * 8.
 */
export function rankReadingGaps(nodes = [], { limit = 25 } = {}) {
    const gaps = [];
    for (const node of Array.isArray(nodes) ? nodes : []) {
        if (!node || node.isSeed || node.role === 'seed') continue;
        const isExternal = Boolean(node.external || node.local === false);
        if (!isExternal) continue;
        const overlap = Math.max(0, Number(node.seedOverlapCount) || (Number(node.degree) > 0 ? 1 : 0));
        const inText = Math.max(0, Number(node.inTextCount) || 0);
        const cites = Math.max(0, Number(node.citationCount) || 0);
        const score = overlap * 30 + inText * 10 + Math.log10(cites + 1) * 8;
        gaps.push({
            node,
            score: Math.round(score * 10) / 10,
            overlapCount: overlap,
            inTextCount: inText,
            citationCount: cites,
        });
    }
    gaps.sort((a, b) => (
        b.score - a.score
        || b.overlapCount - a.overlapCount
        || b.citationCount - a.citationCount
    ));
    return gaps.slice(0, Math.max(1, limit));
}

/**
 * Runs deterministic label propagation on citation graph nodes/edges to identify
 * theoretical "Research Camps", assigning distinct colors and keyword labels.
 */
export function detectCitationClusters(nodes = [], edges = []) {
    const nodeList = (Array.isArray(nodes) ? nodes : []).filter(Boolean);
    const clusterByNodeID = new Map();
    if (!nodeList.length) return clusterByNodeID;

    const adj = new Map();
    const label = new Map();
    for (const n of nodeList) {
        adj.set(n.id, []);
        label.set(n.id, n.id);
    }
    for (const edge of Array.isArray(edges) ? edges : []) {
        const sid = typeof edge?.source === 'object' ? edge.source.id : edge?.source;
        const tid = typeof edge?.target === 'object' ? edge.target.id : edge?.target;
        if (!adj.has(sid) || !adj.has(tid) || sid === tid) continue;
        const weight = edge?.crossEdge ? 2 : 1;
        for (let w = 0; w < weight; w += 1) {
            adj.get(sid).push(tid);
            adj.get(tid).push(sid);
        }
    }

    const ordered = [...nodeList].sort((a, b) => (
        (Number(b.degree) || 0) - (Number(a.degree) || 0)
        || String(a.id).localeCompare(String(b.id))
    ));
    for (let iter = 0; iter < 15; iter += 1) {
        let changed = false;
        for (const n of ordered) {
            const neighbors = adj.get(n.id) || [];
            if (!neighbors.length) continue;
            const counts = new Map();
            for (const nid of neighbors) {
                const l = label.get(nid);
                counts.set(l, (counts.get(l) || 0) + 1);
            }
            let bestLabel = label.get(n.id);
            let bestCount = -1;
            for (const [cand, count] of counts.entries()) {
                if (count > bestCount || (count === bestCount && String(cand) < String(bestLabel))) {
                    bestCount = count;
                    bestLabel = cand;
                }
            }
            if (bestLabel !== label.get(n.id)) {
                label.set(n.id, bestLabel);
                changed = true;
            }
        }
        if (!changed) break;
    }

    const groups = new Map();
    for (const n of nodeList) {
        const lid = label.get(n.id);
        const list = groups.get(lid) || [];
        list.push(n);
        groups.set(lid, list);
    }
    const sortedGroups = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    sortedGroups.forEach(([cid, members], idx) => {
        const color = CLUSTER_PALETTE[idx % CLUSTER_PALETTE.length];
        const keyword = topClusterKeyword(members) || `Camp ${idx + 1}`;
        const info = {
            id: `camp-${idx + 1}`,
            rawID: cid,
            color,
            label: keyword,
            size: members.length,
        };
        for (const m of members) {
            clusterByNodeID.set(m.id, info);
        }
    });
    return clusterByNodeID;
}

/**
 * Finds the shortest path between startID and targetID across citation edges (undirected BFS).
 */
export function findShortestCitationPath(nodes = [], edges = [], startID, targetID) {
    if (!startID || !targetID) return null;
    if (startID === targetID) {
        return { nodeIDs: [startID], edgeKeys: new Set() };
    }
    const nodeIDs = new Set((Array.isArray(nodes) ? nodes : []).map(n => n?.id).filter(Boolean));
    if (!nodeIDs.has(startID) || !nodeIDs.has(targetID)) return null;

    const adj = new Map();
    for (const id of nodeIDs) adj.set(id, []);
    for (const edge of Array.isArray(edges) ? edges : []) {
        const sid = typeof edge?.source === 'object' ? edge.source.id : edge?.source;
        const tid = typeof edge?.target === 'object' ? edge.target.id : edge?.target;
        if (!nodeIDs.has(sid) || !nodeIDs.has(tid) || sid === tid) continue;
        adj.get(sid).push(tid);
        adj.get(tid).push(sid);
    }

    const parent = new Map([[startID, null]]);
    const queue = [startID];
    let found = false;
    while (queue.length && !found) {
        const cur = queue.shift();
        for (const next of adj.get(cur) || []) {
            if (parent.has(next)) continue;
            parent.set(next, cur);
            if (next === targetID) {
                found = true;
                break;
            }
            queue.push(next);
        }
    }
    if (!found) return null;

    const path = [];
    let cur = targetID;
    while (cur !== null && cur !== undefined) {
        path.push(cur);
        cur = parent.get(cur);
    }
    path.reverse();
    const edgeKeys = new Set();
    for (let i = 0; i < path.length - 1; i += 1) {
        edgeKeys.add(`${path[i]}->${path[i + 1]}`);
        edgeKeys.add(`${path[i + 1]}->${path[i]}`);
    }
    return { nodeIDs: path, edgeKeys };
}

function topClusterKeyword(members) {
    const freq = new Map();
    for (const m of members) {
        const tokens = String(m?.title || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s-]/gu, ' ')
            .split(/\s+/u)
            .filter(t => t.length >= 4 && !CLUSTER_STOPWORDS.has(t));
        for (const t of new Set(tokens)) {
            freq.set(t, (freq.get(t) || 0) + 1);
        }
    }
    let best = '';
    let bestCount = 1;
    for (const [word, count] of freq.entries()) {
        if (count > bestCount) {
            bestCount = count;
            best = word[0].toUpperCase() + word.slice(1);
        }
    }
    return best;
}
