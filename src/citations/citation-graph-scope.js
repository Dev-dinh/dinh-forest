export function scopeCitationGraphSnapshot(
    snapshot,
    focusItemID,
    { includeCitedBy = false, includeExternal = false, seedNodeIDs = [] } = {}
) {
    const source = snapshot && typeof snapshot === 'object'
        ? snapshot
        : {};
    const allNodes = Array.isArray(source.nodes) ? source.nodes : [];
    const seedSet = new Set(
        (Array.isArray(seedNodeIDs) ? seedNodeIDs : [])
            .map(id => String(id || '').trim())
            .filter(Boolean)
    );
    const focus = allNodes.find(node => sameItemID(node?.itemID, focusItemID))
        || (seedSet.size ? allNodes.find(node => seedSet.has(node?.id)) : null);
    if (!focus) {
        return {
            ...source,
            nodes: [],
            edges: [],
            selectedItemID: null,
            warnings: [],
        };
    }
    seedSet.add(focus.id);

    const isAllowed = node => Boolean(node) && (
        includeExternal || (!node.external && node.local !== false)
    );
    const nodeByID = new Map(allNodes.map(node => [node?.id, node]));
    const rawEdges = (Array.isArray(source.edges) ? source.edges : [])
        .map(edge => scopedEdge(edge));
    const primaryEdges = rawEdges.filter(edge => (
        (seedSet.has(edge.source) && isAllowed(nodeByID.get(edge.target)))
        || (includeCitedBy && seedSet.has(edge.target) && isAllowed(nodeByID.get(edge.source)))
        || Boolean(nodeByID.get(edge.source)?.expanded && isAllowed(nodeByID.get(edge.target)))
        || Boolean(includeCitedBy && nodeByID.get(edge.target)?.expanded && isAllowed(nodeByID.get(edge.source)))
    ));
    const nodeIDs = new Set([
        ...seedSet,
        ...primaryEdges.flatMap(edge => [edge.source, edge.target]),
    ]);
    const crossEdges = rawEdges.filter(edge => (
        edge.crossEdge
        && nodeIDs.has(edge.source)
        && nodeIDs.has(edge.target)
        && !primaryEdges.some(p => p.source === edge.source && p.target === edge.target)
    ));
    const edges = [...primaryEdges, ...crossEdges];
    const nodes = allNodes
        .filter(node => nodeIDs.has(node?.id))
        .map(node => ({
            ...node,
            inDegree: 0,
            outDegree: 0,
            degree: 0,
        }));
    const scopedByID = new Map(nodes.map(node => [node.id, node]));
    const scopedEdges = edges.filter(edge => (
        scopedByID.has(edge.source) && scopedByID.has(edge.target)
    ));
    for (const edge of scopedEdges) {
        scopedByID.get(edge.source).outDegree++;
        scopedByID.get(edge.target).inDegree++;
    }
    for (const node of nodes) {
        node.degree = node.inDegree + node.outDegree;
    }

    return {
        ...source,
        nodes,
        edges: scopedEdges,
        selectedItemID: focus.itemID ?? source.selectedItemID ?? null,
        warnings: scopeWarnings(source.warnings, nodes, focus.itemID),
    };
}

function scopedEdge(edge) {
    const scoped = {
        source: edge?.source,
        target: edge?.target,
    };
    const sources = Array.isArray(edge?.sources)
        ? edge.sources.filter(value => typeof value === 'string')
        : [];
    if (sources.length) scoped.sources = [...sources];
    if (edge?.crossEdge) scoped.crossEdge = true;
    return scoped;
}

function scopeWarnings(warnings, nodes, focusItemID) {
    const scoped = (Array.isArray(warnings) ? warnings : []).filter(warning => (
        warning?.itemID === null
        || warning?.itemID === undefined
        || sameItemID(warning.itemID, focusItemID)
    ));
    const replaceable = new Set([
        'missing-identifiers',
        'unresolved-papers',
    ]);
    const preserved = scoped.filter(warning => !replaceable.has(warning?.code));
    const missing = nodes.filter(node => (
        !node.doi && !node.arxivID
    )).length;
    if (missing) preserved.push({ code: 'missing-identifiers', count: missing });
    const unresolved = nodes.filter(node => !node.paperID).length;
    if (unresolved && scoped.some(warning => warning?.code === 'unresolved-papers')) {
        preserved.push({ code: 'unresolved-papers', count: unresolved });
    }
    return preserved;
}

function sameItemID(left, right) {
    return left !== null
        && left !== undefined
        && right !== null
        && right !== undefined
        && String(left) === String(right);
}
