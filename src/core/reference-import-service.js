import {
    normalizeArxivID,
    normalizeDOI,
    normalizeISBN,
    normalizeOpenAlexID,
} from '../citations/citation-identifiers.js';

const RELIABLE_IDENTIFIER_TYPES = Object.freeze([
    'doi',
    'arxivID',
    'pmid',
    'isbn',
    'openAlexID',
]);
const MAX_PDF_URL_LENGTH = 2_048;
const MAX_METADATA_LENGTH = 512;
const MAX_METADATA_AUTHORS = 8;
const MAX_METADATA_CANDIDATES = 3;

export function createReferenceImportService(options) {
    return new ReferenceImportService(options);
}

export function createReferenceServiceActions(service, {
    getSourceItemID = () => null,
} = {}) {
    return {
        onListReferenceLibraries: ({ sourceItemID, signal } = {}) => (
            service?.listTargetLibraries(
                sourceItemID ?? getSourceItemID(),
                { signal }
            )
        ),
        onGetReferenceStatus: (reference, options = {}) => (
            service?.getStatus(reference, options)
        ),
        onSearchReferenceMetadata: (reference, options = {}) => (
            service?.searchReferenceMetadata(reference, options)
        ),
        onImportReference: (reference, options = {}) => (
            service?.importReference(reference, {
                sourceItemID: options.sourceItemID ?? getSourceItemID(),
                allowMetadataFallback: true,
                ...options,
            })
        ),
        onOpenReferenceMatch: match => service?.openMatch(match),
        onSubscribeReferenceUpdates: listener => service?.subscribe(listener),
    };
}

export class ReferenceImportService {
    constructor({
        library,
        openAccessResolver = null,
        metadataClient = null,
        crossrefClient = null,
        semanticScholarClient = null,
        getCachedReference = null,
        getMetadataAPIKey = () => '',
        sourceItemID = null,
        createAbortController = () => new AbortController(),
    } = {}) {
        if (!library) throw new TypeError('A reference library is required');
        this.library = library;
        this.openAccessResolver = openAccessResolver;
        this.metadataClient = metadataClient;
        this.crossrefClient = crossrefClient;
        this.semanticScholarClient = semanticScholarClient;
        this.getCachedReference = getCachedReference;
        this.getMetadataAPIKey = getMetadataAPIKey;
        this.sourceItemID = sourceItemID;
        this.createAbortController = createAbortController;
        this.inFlight = new Map();
        this.controllers = new Set();
        this.listeners = new Set();
        this.disposed = false;
        this.generation = 0;
    }

    async listTargetLibraries(sourceItemID = this.sourceItemID, { signal } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        const libraries = await this.library.listLibraries({
            sourceItemID,
            signal,
        });
        let defaultLibraryID = null;
        try {
            defaultLibraryID = await this.library.getDefaultLibraryID(
                sourceItemID,
                { signal }
            );
        }
        catch (error) {
            if (isAbortError(error) || signal?.aborted) throw error;
            // Library enumeration is still useful when the source item has
            // gone away (for example, after opening a saved Markdown tab).
            // Let the caller choose a target instead of turning the selector
            // into an empty disabled control.
        }
        throwIfAborted(signal);
        const availableLibraries = Array.isArray(libraries) ? libraries : [];
        if (!availableLibraries.some(library => (
            String(library.libraryID) === String(defaultLibraryID)
        ))) {
            defaultLibraryID = availableLibraries.find(
                library => library.type === 'user'
            )?.libraryID ?? availableLibraries[0]?.libraryID ?? null;
        }
        return {
            libraries: availableLibraries,
            defaultLibraryID,
        };
    }

    async getStatus(reference, {
        targetLibraryID,
        sourceItemID = null,
        signal,
    } = {}) {
        this.#assertActive();
        throwIfAborted(signal);
        const enriched = this.#enrichFromCache(reference, sourceItemID ?? this.sourceItemID);
        const identifiers = normalizedIdentifiers(enriched);
        const result = await this.library.find(enriched, {
            targetLibraryID,
            signal,
            promoteHighConfidenceTitleMatches: true,
        });
        throwIfAborted(signal);
        const selectedMatches = Array.isArray(result?.selectedMatches)
            ? result.selectedMatches
            : [];
        const otherMatches = Array.isArray(result?.otherMatches)
            ? result.otherMatches
            : [];
        const ambiguous = Boolean(result?.ambiguous);
        const reliable = hasReliableIdentifier(identifiers);
        let state = 'unknown';
        if (ambiguous) {
            state = 'ambiguous';
        }
        else if (selectedMatches.length) {
            state = selectedMatches.some(match => match.hasPDF)
                ? 'present'
                : 'present-no-pdf';
        }
        else if (otherMatches.length) {
            state = 'present-other-library';
        }
        else if (reliable || enriched?.metadata?.title) {
            state = 'absent';
        }
        const library = await this.#findLibrary(targetLibraryID, signal);
        return {
            status: state,
            state,
            identifiers,
            targetLibraryID,
            selectedMatches,
            otherMatches,
            candidates: Array.isArray(result?.candidates)
                ? result.candidates
                : [],
            match: ambiguous ? null : selectedMatches[0] || null,
            ambiguous,
            canImport: Boolean(library?.editable && !ambiguous && (reliable || enriched?.metadata?.title)),
            filesEditable: Boolean(library?.filesEditable),
            targetLibraryEditable: Boolean(library?.editable),
            targetLibraryFilesEditable: Boolean(library?.filesEditable),
        };
    }

    async searchReferenceMetadata(reference, {
        targetLibraryID,
        sourceItemID = null,
        signal,
        onRetry = () => {},
    } = {}) {
        this.#assertActive();
        const searchGeneration = this.generation;
        throwIfAborted(signal);
        const enriched = this.#enrichFromCache(reference, sourceItemID ?? this.sourceItemID);
        const current = await this.getStatus(enriched, {
            targetLibraryID,
            sourceItemID,
            signal,
        });
        if (!this.#isCurrentSearchGeneration(searchGeneration)) {
            return unresolvedMetadataResult();
        }
        const allLibraryMatches = typeof this.library.find === 'function'
            ? await this.library.find(enriched, {
                signal,
                promoteHighConfidenceTitleMatches: true,
            })
            : current;
        if (!this.#isCurrentSearchGeneration(searchGeneration)) {
            return unresolvedMetadataResult();
        }
        const localCandidates = normalizeCandidates(
            allLibraryMatches?.candidates,
            'zotero'
        );
        let onlineCandidates = [];
        let searchedAt = null;
        if (!hasReliableIdentifier(current.identifiers)) {
            const queryPayload = {
                text: boundedString(enriched?.text || enriched?.rawText || enriched?.title, 512),
                title: boundedString(enriched?.title, 512),
                year: enriched?.year || extractYearFromCitation(enriched?.text || enriched?.rawText),
                authorSearchText: boundedString(
                    enriched?.authorSearchText || (Array.isArray(enriched?.authors) ? enriched.authors.join(' ') : ''),
                    512
                ),
            };
            const searches = [];
            if (this.crossrefClient && typeof this.crossrefClient.searchBibliographic === 'function') {
                searches.push(
                    this.crossrefClient.searchBibliographic({
                        ...queryPayload,
                        signal,
                        onRetry,
                    }).then(res => ({ source: 'crossref', res }))
                );
            }
            if (this.metadataClient && typeof this.metadataClient.searchReferences === 'function') {
                searches.push(
                    this.metadataClient.searchReferences({
                        text: queryPayload.text,
                        year: queryPayload.year,
                        authorSearchText: queryPayload.authorSearchText,
                        apiKey: boundedString(this.getMetadataAPIKey?.(), 4_096).trim(),
                        signal,
                        onRetry,
                    }).then(res => ({ source: 'openalex', res }))
                );
            }
            if (this.semanticScholarClient
                && typeof this.semanticScholarClient.resolvePaperByTitle === 'function'
                && (queryPayload.title || queryPayload.text).length >= 12) {
                searches.push(
                    this.semanticScholarClient.resolvePaperByTitle({
                        title: queryPayload.title || extractParsedTitle(queryPayload.text),
                        year: queryPayload.year,
                        signal,
                        onRetry,
                    }).then(paper => ({
                        source: 's2',
                        res: paper ? { candidates: [paperToCandidate(paper)] } : { candidates: [] },
                    }))
                );
            }
            if (searches.length) {
                const settled = await Promise.allSettled(searches);
                throwIfAborted(signal);
                if (!this.#isCurrentSearchGeneration(searchGeneration)) {
                    return unresolvedMetadataResult();
                }
                const collected = [];
                for (const item of settled) {
                    if (item.status !== 'fulfilled') continue;
                    const { source, res } = item.value;
                    if (!searchedAt && Number.isFinite(res?.searchedAt)) {
                        searchedAt = res.searchedAt;
                    }
                    const list = Array.isArray(res) ? res : res?.candidates;
                    collected.push(...normalizeCandidates(list, source));
                }
                onlineCandidates = collected;
            }
        }
        let candidates = dedupeCandidates([
            ...localCandidates,
            ...onlineCandidates,
        ]).slice(0, MAX_METADATA_CANDIDATES);
        const exactOnlineCandidates = onlineCandidates.filter(candidate => (
            candidate.matchConfidence === 'exact'
        ));
        if (!candidates.length && hasStructuredCitation(enriched)) {
            const parsedMeta = inferParsedMetadata(enriched);
            if (parsedMeta?.title) {
                candidates = [{
                    source: 'parsed',
                    paperID: `parsed:${parsedMeta.title.slice(0, 48)}`,
                    itemID: null,
                    libraryID: null,
                    libraryName: '',
                    title: parsedMeta.title,
                    year: parsedMeta.year,
                    authors: parsedMeta.authors,
                    identifiers: { doi: '', arxivID: '', pmid: '', pdfURL: '' },
                    metadata: parsedMeta,
                    matchConfidence: 'probable',
                }];
            }
        }
        return {
            status: candidates.length ? 'found' : 'unresolved',
            localCandidates,
            onlineCandidates,
            candidates,
            automaticCandidate: exactOnlineCandidates.length === 1
                ? exactOnlineCandidates[0]
                : null,
            searchedAt,
        };
    }

    #enrichFromCache(reference, sourceItemID) {
        if (!reference || typeof this.getCachedReference !== 'function' || !sourceItemID) {
            return reference;
        }
        const cached = this.getCachedReference(sourceItemID, reference);
        if (!cached) return reference;
        const nextIdentifiers = { ...(reference.identifiers || {}) };
        if (cached.identifiers?.doi && !nextIdentifiers.doi) nextIdentifiers.doi = cached.identifiers.doi;
        if (cached.identifiers?.arxivID && !nextIdentifiers.arxivID) nextIdentifiers.arxivID = cached.identifiers.arxivID;
        if (cached.identifiers?.isbn && !nextIdentifiers.isbn) nextIdentifiers.isbn = cached.identifiers.isbn;
        if (cached.identifiers?.openAlexID && !nextIdentifiers.openAlexID && !nextIdentifiers.doi) {
            nextIdentifiers.openAlexID = cached.identifiers.openAlexID;
        }
        if (cached.identifiers?.pdfURL && !nextIdentifiers.pdfURL) nextIdentifiers.pdfURL = cached.identifiers.pdfURL;
        return {
            ...reference,
            title: reference.title || cached.title || '',
            year: reference.year || cached.year || 0,
            authors: reference.authors?.length ? reference.authors : (cached.authors || []),
            abstract: reference.abstract || cached.abstract || '',
            venue: reference.venue || cached.venue || '',
            identifiers: nextIdentifiers,
            metadata: reference.metadata || cached.metadata || null,
        };
    }

    #isCurrentSearchGeneration(generation) {
        this.#assertActive();
        return this.generation === generation;
    }

    async importReference(reference, {
        targetLibraryID = null,
        sourceItemID = null,
        relationKind = 'reference',
        linkRelated = true,
        addToSubcollection = false,
        allowMetadataFallback = false,
        signal,
        onProgress = () => {},
        retryPDF = false,
    } = {}) {
        this.#assertActive();
        const resolvedSourceItemID = sourceItemID ?? this.sourceItemID;
        let effectiveLibraryID = targetLibraryID;
        if (effectiveLibraryID === null || effectiveLibraryID === undefined || effectiveLibraryID === '') {
            try {
                effectiveLibraryID = await this.library.getDefaultLibraryID?.(
                    resolvedSourceItemID,
                    { signal }
                );
            }
            catch (err) {
                if (isAbortError(err) || signal?.aborted) throw err;
            }
            if (effectiveLibraryID === null || effectiveLibraryID === undefined || effectiveLibraryID === '') {
                const listed = await this.listTargetLibraries(resolvedSourceItemID, { signal });
                effectiveLibraryID = listed?.defaultLibraryID ?? listed?.libraries?.[0]?.libraryID ?? null;
            }
        }
        let workingRef = this.#enrichFromCache(reference, resolvedSourceItemID);
        let identifiers = normalizedIdentifiers(workingRef);
        let identifier = firstIdentifier(identifiers);

        if (!identifier.value
            && (allowMetadataFallback || workingRef?.metadata || hasStructuredCitation(workingRef))
            && typeof this.library.importMetadata === 'function') {
            if ((allowMetadataFallback || !workingRef?.metadata?.title)
                && (this.crossrefClient || this.metadataClient || this.semanticScholarClient)) {
                try {
                    const searched = await this.searchReferenceMetadata(workingRef, {
                        targetLibraryID: effectiveLibraryID,
                        sourceItemID: resolvedSourceItemID,
                        signal,
                    });
                    const best = searched?.automaticCandidate || searched?.candidates?.[0] || null;
                    if (best) {
                        workingRef = {
                            ...workingRef,
                            identifiers: {
                                ...identifiers,
                                ...(best.identifiers || {}),
                            },
                            metadata: best.metadata || workingRef.metadata,
                        };
                        identifiers = normalizedIdentifiers(workingRef);
                        identifier = firstIdentifier(identifiers);
                    }
                }
                catch (err) {
                    if (isAbortError(err) || signal?.aborted) throw err;
                }
            }
            if (!identifier.value && !workingRef?.metadata?.title) {
                const parsedMeta = inferParsedMetadata(workingRef);
                if (parsedMeta?.title) {
                    workingRef = { ...workingRef, metadata: parsedMeta };
                }
            }
        }

        const hasDirectMetadata = Boolean(
            workingRef?.metadata?.title
            && typeof this.library.importMetadata === 'function'
            && (allowMetadataFallback || reference?.metadata)
        );
        if (!identifier.value && !hasDirectMetadata) {
            return failedResult(
                workingRef,
                effectiveLibraryID,
                'REFERENCE_IDENTIFIER_UNSUPPORTED',
                { canImport: false }
            );
        }
        const library = await this.#findLibrary(effectiveLibraryID, signal);
        if (!library?.editable) {
            return failedResult(
                workingRef,
                effectiveLibraryID,
                'REFERENCE_LIBRARY_READ_ONLY',
                { canImport: false }
            );
        }
        const dedupValue = identifier.value || workingRef?.metadata?.title || workingRef?.id || '';
        const dedupType = identifier.type || 'metadata';
        const key = `${dedupType}:${dedupValue}:${effectiveLibraryID}`;
        const existing = this.inFlight.get(key);
        if (existing) return existing;
        const promise = this.#runImport(workingRef, {
            identifiers,
            identifier,
            targetLibraryID: effectiveLibraryID,
            sourceItemID: resolvedSourceItemID,
            relationKind,
            linkRelated,
            addToSubcollection,
            library,
            signal,
            onProgress,
            retryPDF,
        }).finally(() => {
            if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
        });
        this.inFlight.set(key, promise);
        return promise;
    }

    retryPDF(reference, options = {}) {
        return this.importReference(reference, {
            ...options,
            retryPDF: true,
        });
    }

    async openMatch(match) {
        this.#assertActive();
        if (!match?.itemID) {
            throw referenceError('REFERENCE_ITEM_UNAVAILABLE');
        }
        return this.library.openItem(match.itemID);
    }

    subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    invalidate() {
        this.library.invalidate?.();
        this.generation++;
        this.#notify({ type: 'invalidated', generation: this.generation });
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        for (const controller of this.controllers) controller.abort?.();
        this.controllers.clear();
        this.library.dispose?.();
        this.inFlight.clear();
        this.listeners.clear();
        this.generation++;
    }

    async #runImport(reference, {
        identifiers,
        identifier,
        targetLibraryID,
        sourceItemID,
        relationKind,
        linkRelated = true,
        addToSubcollection = false,
        library,
        signal,
        onProgress,
        retryPDF,
    }) {
        const controller = this.createAbortController();
        this.controllers.add(controller);
        const relayAbort = () => controller.abort?.(signal.reason);
        signal?.addEventListener('abort', relayAbort, { once: true });
        const operationSignal = controller.signal || signal;
        try {
            throwIfAborted(signal);
            const before = await this.getStatus(reference, {
                targetLibraryID,
                signal: operationSignal,
            });
            if (before.ambiguous) {
                return failedResult(
                    reference,
                    targetLibraryID,
                    'REFERENCE_DUPLICATE_RACE',
                    { canImport: Boolean(library?.editable) }
                );
            }
            if (before.selectedMatches.length
                && (before.selectedMatches.some(match => match.hasPDF) || !retryPDF)) {
                let relationLink = null;
                if (sourceItemID && (linkRelated || addToSubcollection)
                    && typeof this.library.linkImportedItemToSource === 'function') {
                    try {
                        relationLink = await this.library.linkImportedItemToSource({
                            importedItemID: before.selectedMatches[0].itemID,
                            sourceItemID,
                            relationKind,
                            linkRelated,
                            addToSubcollection,
                            targetLibraryID,
                            signal: operationSignal,
                        });
                    }
                    catch (err) {
                        if (isAbortError(err)) throw err;
                    }
                }
                const existingMatch = before.selectedMatches[0];
                const existingResult = {
                    ...before,
                    alreadyExisted: true,
                    importedItemID: existingMatch.itemID,
                    ...(relationLink ? { relationLink } : {}),
                };
                this.#notify({ type: 'updated', reference, result: existingResult });
                return existingResult;
            }
            onProgress({ status: 'importing', stage: 'metadata' });

            let itemID = before.selectedMatches[0]?.itemID || null;
            let hasPDF = Boolean(before.selectedMatches[0]?.hasPDF);
            if (!itemID && before.otherMatches[0]
                && typeof this.library.copyItem === 'function') {
                onProgress({ status: 'importing', stage: 'copy' });
                const copied = await this.library.copyItem({
                    itemID: before.otherMatches[0].itemID,
                    targetLibraryID,
                    signal: operationSignal,
                });
                itemID = copied && typeof copied === 'object'
                    ? copied.itemID
                    : copied;
                hasPDF = copied && typeof copied === 'object'
                    ? Boolean(copied.hasPDF)
                    : Boolean(
                        before.otherMatches[0].hasPDF && library.filesEditable
                    );
                this.library.invalidate?.();
            }
            if (!itemID) {
                let translated = null;
                if (identifier.type === 'openAlexID' || !identifier.value) {
                    if (typeof this.library.importMetadata !== 'function') {
                        return failedResult(
                            reference,
                            targetLibraryID,
                            'REFERENCE_METADATA_IMPORT_UNAVAILABLE'
                        );
                    }
                    translated = await this.library.importMetadata({
                        reference,
                        metadata: reference?.metadata || inferParsedMetadata(reference),
                        libraryID: targetLibraryID,
                        signal: operationSignal,
                    });
                }
                else {
                    try {
                        translated = await this.library.translateIdentifier({
                            reference,
                            libraryID: targetLibraryID,
                            saveAttachments: false,
                            signal: operationSignal,
                        });
                    }
                    catch (translateErr) {
                        if (isAbortError(translateErr)) throw translateErr;
                        const fallbackMeta = normalizeMetadata(reference?.metadata)
                            || inferParsedMetadata(reference);
                        if (fallbackMeta?.title && typeof this.library.importMetadata === 'function') {
                            translated = await this.library.importMetadata({
                                reference,
                                metadata: fallbackMeta,
                                libraryID: targetLibraryID,
                                signal: operationSignal,
                            });
                        }
                        else {
                            throw translateErr;
                        }
                    }
                    if (!firstTranslatedItemID(translated?.items)
                        && typeof this.library.importMetadata === 'function') {
                        const fallbackMeta = normalizeMetadata(reference?.metadata)
                            || inferParsedMetadata(reference);
                        if (fallbackMeta?.title) {
                            translated = await this.library.importMetadata({
                                reference,
                                metadata: fallbackMeta,
                                libraryID: targetLibraryID,
                                signal: operationSignal,
                            });
                        }
                    }
                }
                itemID = firstTranslatedItemID(translated?.items) ?? translated?.itemID ?? null;
                hasPDF = Boolean(translated?.attachments?.length);
                if (!itemID) {
                    return failedResult(
                        reference,
                        targetLibraryID,
                        'REFERENCE_TRANSLATOR_EMPTY'
                    );
                }
            }

            let pdfError = null;
            if (!hasPDF && library.filesEditable
                && this.openAccessResolver
                && (retryPDF || !before.selectedMatches.length)) {
                onProgress({ status: 'importing', stage: 'pdf' });
                try {
                    const resolved = await this.openAccessResolver.resolve(
                        reference,
                        { signal: operationSignal }
                    );
                    if (resolved?.url) {
                        await this.library.attachPDF({
                            itemID,
                            libraryID: targetLibraryID,
                            url: resolved.url,
                            signal: operationSignal,
                        });
                        hasPDF = true;
                    }
                }
                catch (error) {
                    if (isAbortError(error)) throw error;
                    pdfError = safeErrorCode(error, 'REFERENCE_PDF_FAILED');
                }
            }
            let relationLink = null;
            if (sourceItemID && itemID && (linkRelated || addToSubcollection)
                && typeof this.library.linkImportedItemToSource === 'function') {
                try {
                    relationLink = await this.library.linkImportedItemToSource({
                        importedItemID: itemID,
                        sourceItemID,
                        relationKind,
                        linkRelated,
                        addToSubcollection,
                        targetLibraryID,
                        signal: operationSignal,
                    });
                }
                catch (err) {
                    if (isAbortError(err)) throw err;
                }
            }
            this.library.invalidate?.();
            await this.library.refreshIndex?.({ signal: operationSignal });
            const after = await this.getStatus(reference, {
                targetLibraryID,
                signal: operationSignal,
            });
            if (after.ambiguous) {
                const result = failedResult(
                    reference,
                    targetLibraryID,
                    'REFERENCE_DUPLICATE_RACE',
                    { canImport: Boolean(library?.editable) }
                );
                onProgress({
                    status: 'failed',
                    stage: 'duplicate',
                    errorCode: result.errorCode,
                });
                this.#notify({ type: 'updated', reference, result });
                return result;
            }
            const finalStatus = pdfError || (!hasPDF && !after.match?.hasPDF)
                ? 'present-no-pdf'
                : 'imported';
            const result = {
                ...after,
                status: finalStatus,
                state: finalStatus,
                importedItemID: itemID,
                pdfError,
                relationLink,
                retryablePDF: finalStatus === 'present-no-pdf'
                    && Boolean(library.filesEditable),
            };
            onProgress({ status: finalStatus, stage: pdfError ? 'pdf-failed' : 'done' });
            this.#notify({ type: 'updated', reference, result });
            return result;
        }
        catch (error) {
            if (isAbortError(error)) throw error;
            const result = failedResult(
                reference,
                targetLibraryID,
                safeErrorCode(error, 'REFERENCE_IMPORT_FAILED'),
                { canImport: Boolean(library?.editable) }
            );
            onProgress({ status: 'failed', stage: 'error', errorCode: result.errorCode });
            this.#notify({ type: 'updated', reference, result });
            return result;
        }
        finally {
            signal?.removeEventListener('abort', relayAbort);
            this.controllers.delete(controller);
        }
    }

    async #findLibrary(libraryID, signal) {
        const libraries = await this.library.listLibraries({ signal });
        return libraries.find(library => (
            String(library.libraryID) === String(libraryID)
        ));
    }

    #assertActive() {
        if (this.disposed) throw referenceError('REFERENCE_SERVICE_DISPOSED');
    }

    #notify(event) {
        for (const listener of this.listeners) {
            try {
                listener(event);
            }
            catch {
                // A view subscriber cannot affect indexing or import state.
            }
        }
    }
}

function normalizedIdentifiers(reference) {
    const value = reference?.identifiers || reference || {};
    const identifiers = {
        doi: normalizeDOI(value.doi),
        arxivID: normalizeArxivID(value.arxivID),
        pmid: normalizePMID(value.pmid),
        pdfURL: normalizePDFURL(value.pdfURL),
    };
    const isbn = normalizeISBN(value.isbn);
    if (isbn) identifiers.isbn = isbn;
    const openAlexID = normalizeOpenAlexID(value.openAlexID);
    if (openAlexID) identifiers.openAlexID = openAlexID;
    return identifiers;
}

function normalizeCandidates(candidates, source) {
    return (Array.isArray(candidates) ? candidates : [])
        .slice(0, 20)
        .map(candidate => {
            const identifiers = normalizedIdentifiers(candidate);
            const metadata = normalizeMetadata(candidate?.metadata);
            if (!hasReliableIdentifier(identifiers) && !metadata?.title) return null;
            const normalized = {
                source,
                paperID: boundedString(candidate?.paperID, 128),
                itemID: candidate?.itemID ?? null,
                libraryID: candidate?.libraryID ?? null,
                libraryName: boundedString(candidate?.libraryName, 256),
                title: boundedString(candidate?.title || metadata?.title, 512),
                year: Number.isSafeInteger(Number(candidate?.year))
                    ? Number(candidate.year)
                    : (metadata?.year || 0),
                authors: Array.isArray(candidate?.authors)
                    ? candidate.authors.slice(0, MAX_METADATA_AUTHORS)
                        .map(value => boundedString(value, 256).trim())
                        .filter(Boolean)
                    : [],
                identifiers,
            };
            if (metadata) normalized.metadata = metadata;
            if (candidate?.matchConfidence === 'exact'
                || candidate?.matchConfidence === 'probable') {
                normalized.matchConfidence = candidate.matchConfidence;
            }
            return normalized;
        })
        .filter(Boolean);
}

function paperToCandidate(paper) {
    if (!paper?.title) return null;
    const doi = normalizeDOI(paper.doi || '');
    const arxivID = normalizeArxivID(paper.arxivID || '');
    return {
        source: 's2',
        paperID: String(paper.paperID || doi || arxivID || ''),
        title: paper.title,
        year: paper.year || 0,
        authors: paper.authors || [],
        identifiers: { doi, arxivID, pmid: '', pdfURL: paper.pdfURL || '' },
        metadata: {
            itemType: 'journalArticle',
            title: paper.title,
            year: paper.year || 0,
            authors: paper.authors || [],
            publisher: paper.venue || '',
            abstract: paper.abstract || '',
            url: doi ? `https://doi.org/${doi}` : '',
        },
        matchConfidence: 'exact',
    };
}

function extractYearFromCitation(value) {
    const m = /\b((?:18|19|20)\d{2})\b/u.exec(String(value || ''));
    return m ? Number(m[1]) : 0;
}

function extractParsedTitle(text) {
    const clean = String(text || '').replace(/\s+/gu, ' ').trim();
    const quoted = /[‘'"“]([^’'"”]{8,220})[’'"”]/u.exec(clean);
    if (quoted) return quoted[1].replace(/[.,;:]+$/u, '').trim();
    const afterYear = /\b(?:18|19|20)\d{2}[a-z]?\b[.):,\s]+([^.?!]{8,220})/u.exec(clean);
    if (afterYear) return afterYear[1].trim();
    return clean.slice(0, 200);
}

function hasStructuredCitation(reference) {
    if (!reference) return false;
    if (reference.title && reference.title.length >= 6) return true;
    const text = String(reference.text || reference.rawText || '').trim();
    return Boolean(text.length >= 16 && extractYearFromCitation(text));
}

function inferParsedMetadata(reference) {
    if (!reference) return null;
    const raw = String(reference.text || reference.rawText || '').replace(/\s+/gu, ' ').trim();
    const title = boundedString(reference.title || extractParsedTitle(raw) || raw, MAX_METADATA_LENGTH).trim();
    if (!title) return null;
    const year = Number(reference.year) || extractYearFromCitation(raw);
    const authors = Array.isArray(reference.authors) && reference.authors.length
        ? reference.authors
        : (raw ? [raw.split(/\(\s*(?:18|19|20)\d{2}/u)[0].replace(/[.,;\s]+$/u, '').trim()].filter(Boolean) : []);
    const venue = boundedString(reference.venue || '', MAX_METADATA_LENGTH).trim();
    const itemType = /working paper|technical report|report|occasional paper|discussion paper|mimeo/iu.test(`${venue} ${raw}`)
        ? 'report'
        : /book|press|cambridge|oxford university press/iu.test(`${venue} ${raw}`)
            ? 'book'
            : 'journalArticle';
    const urlMatch = /https?:\/\/[^\s)>,;]+/iu.exec(raw);
    return normalizeMetadata({
        itemType,
        title,
        year,
        authors,
        publisher: venue,
        abstract: reference.abstract || '',
        url: urlMatch ? urlMatch[0] : (reference.identifiers?.pdfURL || ''),
    });
}

function dedupeCandidates(candidates) {
    const seen = new Set();
    return candidates.filter(candidate => {
        const identifiers = candidate.identifiers;
        const identities = RELIABLE_IDENTIFIER_TYPES
            .filter(type => identifiers[type])
            .map(type => `${type}:${identifiers[type]}`);
        if (!identities.length) {
            identities.push(`${candidate.source}:${candidate.itemID || candidate.paperID}`);
        }
        if (identities.some(identity => seen.has(identity))) return false;
        for (const identity of identities) seen.add(identity);
        return true;
    });
}

function unresolvedMetadataResult() {
    return {
        status: 'unresolved',
        localCandidates: [],
        onlineCandidates: [],
        candidates: [],
        automaticCandidate: null,
        searchedAt: null,
    };
}

function boundedString(value, maximum) {
    return typeof value === 'string' ? value.slice(0, maximum) : '';
}

function firstIdentifier(identifiers) {
    for (const type of RELIABLE_IDENTIFIER_TYPES) {
        if (identifiers[type]) return { type, value: identifiers[type] };
    }
    return { type: '', value: '' };
}

function hasReliableIdentifier(identifiers) {
    return RELIABLE_IDENTIFIER_TYPES.some(type => Boolean(identifiers[type]));
}

function normalizePMID(value) {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return /^\d{1,12}$/u.test(normalized) ? normalized : '';
}

function normalizePDFURL(value) {
    if (typeof value !== 'string' || value.length > MAX_PDF_URL_LENGTH) {
        return '';
    }
    try {
        const url = new URL(value);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        if (url.username || url.password) return '';
        url.hash = '';
        return url.toString();
    }
    catch {
        return '';
    }
}

function normalizeMetadata(value) {
    if (!value || typeof value !== 'object') return null;
    const title = boundedString(value.title, MAX_METADATA_LENGTH).trim();
    if (!title) return null;
    const rawYear = Number(value.year);
    return {
        itemType: normalizeItemType(value.itemType),
        title,
        year: Number.isSafeInteger(rawYear) && rawYear >= 0 && rawYear <= 9_999
            ? rawYear
            : 0,
        authors: Array.isArray(value.authors)
            ? value.authors.slice(0, MAX_METADATA_AUTHORS)
                .map(author => boundedString(author, 256).trim())
                .filter(Boolean)
            : [],
        publisher: boundedString(value.publisher, MAX_METADATA_LENGTH).trim(),
        abstract: boundedString(value.abstract, 4_000).trim(),
        url: normalizePDFURL(value.url),
    };
}

function normalizeItemType(value) {
    const allowed = new Set([
        'book',
        'bookSection',
        'conferencePaper',
        'document',
        'journalArticle',
        'report',
        'thesis',
    ]);
    return allowed.has(value) ? value : 'document';
}

function firstTranslatedItemID(items) {
    if (!Array.isArray(items)) return null;
    const item = items.find(value => value?.isRegularItem?.() || value?.id);
    return item?.id ?? null;
}

function failedResult(
    reference,
    targetLibraryID,
    errorCode,
    { canImport } = {}
) {
    return {
        status: 'failed',
        state: 'failed',
        referenceID: reference?.id || '',
        targetLibraryID,
        identifiers: normalizedIdentifiers(reference),
        selectedMatches: [],
        otherMatches: [],
        errorCode,
        canImport,
        retryable: true,
    };
}

function safeErrorCode(error, fallback) {
    if (typeof error?.code === 'string'
        && /^REFERENCE_[A-Z0-9_]+$/u.test(error.code)) {
        return error.code;
    }
    const providerCode = String(error?.code || '');
    if (/(?:NETWORK|TIMEOUT|RATE|HTTP_ERROR)/u.test(providerCode)) {
        return 'REFERENCE_NETWORK_FAILED';
    }
    return fallback;
}

function referenceError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function isAbortError(error) {
    return error?.name === 'AbortError';
}

function throwIfAborted(signal) {
    if (!signal?.aborted) return;
    if (signal.reason instanceof Error) throw signal.reason;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    throw error;
}
