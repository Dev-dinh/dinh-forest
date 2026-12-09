import { sha256Hex } from '../core/sha256.js';
import {
    constrainExportDirectoryName,
    createMarkdownExportDirectoryName,
    createMarkdownExportPlan,
    exportDirectoryPathsFit,
    markdownExportTemporarySuffix,
    MAX_EXPORT_MARKDOWN_BYTES,
} from '../markdown/markdown-export.js';
import {
    createObsidianAuthorYearDirectoryName,
    createObsidianCollisionDirectoryName,
    createObsidianDocumentMetadata,
    createObsidianNote,
    createObsidianTablesFiguresNote,
    createObsidianVersionFileStem,
    decideObsidianOverwrite,
    OBSIDIAN_LANGUAGE_LABELS,
    OBSIDIAN_VIEWS,
    parseObsidianNote,
    resolveObsidianOutputRoot,
    separateObsidianImageCaptions,
} from '../markdown/obsidian-note.js';
import {
    createObsidianLitMapFileName,
    createObsidianLitMapMarkdown,
    normalizeForFolderMatch,
} from '../markdown/obsidian-lit-map.js';
import {
    createObsidianCanvasFileName,
    createObsidianCanvasJSON,
} from '../markdown/obsidian-canvas-exporter.js';
import {
    createObsidianCitationMapNote,
    createObsidianCollectionsIndex,
    createObsidianDinhtreeBase,
    enrichMarkdownForObsidian,
    normalizeReaderMarkdownForObsidian,
} from '../markdown/obsidian-markdown-enricher.js';
import {
    createObsidianReaderCSS,
    OBSIDIAN_READER_SNIPPET_NAME,
} from '../markdown/obsidian-reader-css.js';
import { translateEnglish } from '../i18n/localization.js';

const INDEX_VERSION = 1;
const MAX_INDEX_ENTRIES = 5_000;
const MAX_NOTE_BYTES = MAX_EXPORT_MARKDOWN_BYTES + (64 * 1024);
const BODY_HASH = /^[a-f0-9]{64}$/;
const DIRECTORY_NAME = /^(?!\.\.?$)[^<>:"/\\|?*\u0000-\u001f\u007f]{1,180}$/;
const CONFLICT_POLICIES = new Set(['ask', 'skip', 'overwrite']);

export function createZoteroObsidianExporter({
    createFilePicker,
    ioUtils,
    pathUtils,
    createID,
    translate = translateEnglish,
    getVaultPath,
    setVaultPath,
    getSubdirectory,
    profilePath,
    getProfilePath = () => profilePath,
    confirmOverwrite,
    now = () => new Date(),
    hashBody = hashMarkdownBody,
    isWindows = false,
}) {
    if (typeof createFilePicker !== 'function') {
        throw new TypeError('A Zotero file picker factory is required');
    }
    if (!ioUtils || !pathUtils) {
        throw new TypeError('Zotero file adapters are required');
    }
    if (typeof createID !== 'function') {
        throw new TypeError('An Obsidian export ID factory is required');
    }
    if (typeof isWindows !== 'boolean') {
        throw new TypeError('A Windows platform flag is required');
    }
    if (typeof getVaultPath !== 'function'
        || typeof setVaultPath !== 'function'
        || typeof getSubdirectory !== 'function') {
        throw new TypeError('Obsidian vault preferences are required');
    }
    if (typeof confirmOverwrite !== 'function') {
        throw new TypeError('An Obsidian overwrite confirmation is required');
    }
    if (typeof getProfilePath !== 'function') {
        throw new TypeError('An Obsidian export profile path is required');
    }
    async function resolveVault({ ownerWindow }) {
        return resolveVaultPath({
            ownerWindow,
            createFilePicker,
            ioUtils,
            pathUtils,
            translate,
            getVaultPath,
            setVaultPath,
        });
    }
    return {
        resolveVault,
        async export({
            ownerWindow,
            title,
            markdown,
            assets,
            assetBasePath,
            metadata,
            translations = [],
            vaultPath = '',
            conflictPolicy = 'ask',
            references = [],
            citedBy = [],
            annotations = [],
            localMatches = null,
            enrichBundle = false,
        }) {
            if (!CONFLICT_POLICIES.has(conflictPolicy)) {
                throw new TypeError(
                    'Obsidian conflict policy must be ask, skip, or overwrite'
                );
            }
            const requestedVault = String(vaultPath || '').trim();
            const resolvedVault = requestedVault
                ? await requireObsidianVault(
                    requestedVault,
                    ioUtils,
                    pathUtils
                )
                : await resolveVault({ ownerWindow });
            if (!resolvedVault) return { status: 'cancelled' };
            const { outputRoot } = resolveObsidianOutputRoot(
                resolvedVault,
                getSubdirectory(),
                pathUtils.join
            );
            const noteMetadata = createObsidianDocumentMetadata({
                ...metadata,
                title: metadata?.title || title,
                exportedAt: now(),
            });
            const hasBundleData = Boolean(
                enrichBundle
                || references?.length
                || citedBy?.length
                || annotations?.length
            );
            const vaultPaperFolders = hasBundleData
                ? await listExportedVaultFolders(outputRoot, ioUtils, pathUtils)
                : new Map();
            const versions = obsidianExportVersions(markdown, translations);
            const originalPlan = createMarkdownExportPlan({
                markdown: versions[0].markdown,
                assets,
                assetBasePath,
                assetDirectoryName: '_attachments',
            });
            const profile = getProfilePath();
            if (!profile) {
                throw new Error('The Zotero profile directory is unavailable');
            }
            const index = createObsidianExportIndex({
                rootPath: pathUtils.join(profile, 'mktero-obsidian', 'v1'),
                ioUtils,
                pathUtils,
            });
            const identity = `${noteMetadata.library}:${noteMetadata.item}`;
            const indexRecord = await index.get(identity);
            const exportID = normalizeExportID(createID());
            const temporarySuffix = markdownExportTemporarySuffix(exportID);
            const join = (...parts) => pathUtils.join(...parts);
            const windowsPaths = isWindows;
            let preferred = createObsidianAuthorYearDirectoryName(
                noteMetadata,
                translate('viewer.exportMarkdownDefaultFileName')
            );
            const pathFit = {
                parentPath: outputRoot,
                join,
                temporarySuffix,
                fileStemsFor: obsidianExportFileStems,
                assetRelativePaths: originalPlan.assets.map(asset => (
                    asset.relativePath
                )),
            };
            if (windowsPaths) {
                preferred = constrainExportDirectoryName({
                    ...pathFit,
                    preferredName: preferred,
                    collisionReserve: ` ${noteMetadata.item}`,
                });
            }
            const directoryName = await chooseDirectoryName({
                outputRoot,
                preferred,
                identity: noteMetadata,
                indexRecord,
                ioUtils,
                pathUtils,
                acceptName: windowsPaths
                    ? name => exportDirectoryPathsFit(name, pathFit)
                    : null,
            });
            const directoryPath = pathUtils.join(outputRoot, directoryName);
            const prepared = [];
            for (const version of versions) {
                const plan = version.language === 'original'
                    ? originalPlan
                    : createMarkdownExportPlan({
                        markdown: version.markdown,
                        assets,
                        assetBasePath,
                        assetDirectoryName: '_attachments',
                    });
                const separated = separateObsidianImageCaptions(plan.markdown);
                const exportedBody = hasBundleData && version.language === 'original'
                    ? enrichMarkdownForObsidian({
                        markdown: separated,
                        references,
                        annotations,
                        localMatches: localMatches instanceof Map ? localMatches : new Map(),
                        vaultPaperFolders,
                        pdfUri: noteMetadata.pdfUri,
                    })
                    : normalizeReaderMarkdownForObsidian(separated, {
                        pdfUri: noteMetadata.pdfUri,
                    });
                const fileStem = createObsidianVersionFileStem(
                    directoryName,
                    version.language
                );
                const outputPath = pathUtils.join(directoryPath, fileStem + '.md');
                const existingMarkdown = await readExistingNote(
                    ioUtils,
                    outputPath
                );
                const existingNote = existingMarkdown == null
                    ? null
                    : await existingNoteRecord(existingMarkdown, hashBody);
                const nextBodyHash = await hashBody(exportedBody);
                const decision = decideObsidianOverwrite({
                    existing: existingNote,
                    identity: {
                        library: noteMetadata.library,
                        item: noteMetadata.item,
                    },
                    previousBodyHash: previousVersionHash(
                        indexRecord,
                        version.language
                    ),
                    nextBodyHash,
                });
                prepared.push({
                    language: version.language,
                    outputPath,
                    exportedBody,
                    nextBodyHash,
                    decision,
                    write: decision !== 'confirm',
                });
            }
            for (const version of prepared) {
                if (version.decision !== 'confirm') continue;
                if (conflictPolicy === 'overwrite') {
                    version.write = true;
                    continue;
                }
                if (conflictPolicy === 'skip') {
                    version.write = false;
                    version.conflict = true;
                    continue;
                }
                version.write = Boolean(await confirmOverwrite({
                    ownerWindow,
                    path: version.outputPath,
                }));
            }
            if (!prepared.some(version => version.write)) {
                if (conflictPolicy === 'skip'
                    && prepared.some(version => version.conflict)) {
                    return {
                        status: 'conflict',
                        conflicts: conflictRecords(prepared),
                        versions: versionResults(prepared),
                    };
                }
                return { status: 'cancelled' };
            }
            const createdDirectory = !await ioUtils.exists(directoryPath);
            let assetDirectoryPath = null;
            let tablesFiguresPath = null;
            let citationMapPath = null;
            const temporaryPaths = [];
            try {
                await ioUtils.makeDirectory(outputRoot, { ignoreExisting: true });
                await ioUtils.makeDirectory(directoryPath, {
                    ignoreExisting: true,
                });
                if (originalPlan.assets.length) {
                    assetDirectoryPath = pathUtils.join(directoryPath, '_attachments');
                    await ioUtils.makeDirectory(assetDirectoryPath, {
                        ignoreExisting: true,
                    });
                    await writeExportAssets(
                        assetDirectoryPath,
                        originalPlan.assets,
                        ioUtils,
                        pathUtils
                    );
                }
                for (const version of prepared) {
                    if (!version.write) continue;
                    const temporaryMarkdownPath = version.outputPath
                        + temporarySuffix;
                    temporaryPaths.push(temporaryMarkdownPath);
                    const versionMetadata = {
                        ...noteMetadata,
                        view: version.language,
                        ...(hasBundleData && !noteMetadata.readingStatus ? { readingStatus: 'unread' } : {}),
                        ...(hasBundleData ? { cssclasses: ['dinhtree-paper'] } : {}),
                    };
                    await ioUtils.writeUTF8(
                        version.outputPath,
                        createObsidianNote(
                            versionMetadata,
                            version.exportedBody
                        ),
                        { tmpPath: temporaryMarkdownPath }
                    );
                    if (version.language === 'original') {
                        const companion = createObsidianTablesFiguresNote(
                            noteMetadata,
                            version.exportedBody,
                            directoryName
                        );
                        if (companion) {
                            const companionPath = pathUtils.join(
                                directoryPath,
                                `${directoryName} - Tables & Figures.md`
                            );
                            const companionTmpPath = companionPath + temporarySuffix;
                            temporaryPaths.push(companionTmpPath);
                            await ioUtils.writeUTF8(
                                companionPath,
                                companion,
                                { tmpPath: companionTmpPath }
                            );
                            tablesFiguresPath = companionPath;
                        }
                        if (hasBundleData && (references?.length || citedBy?.length)) {
                            const cmap = createObsidianCitationMapNote({
                                metadata: noteMetadata,
                                references,
                                citedBy,
                                localMatches: localMatches instanceof Map ? localMatches : new Map(),
                                vaultPaperFolders,
                                mainFileStem: directoryName,
                                exportedAt: now(),
                            });
                            if (cmap) {
                                const cmapPath = pathUtils.join(
                                    directoryPath,
                                    `${directoryName} - Citation Map.md`
                                );
                                const cmapTmpPath = cmapPath + temporarySuffix;
                                temporaryPaths.push(cmapTmpPath);
                                await ioUtils.writeUTF8(cmapPath, cmap, { tmpPath: cmapTmpPath });
                                citationMapPath = cmapPath;
                            }
                        }
                    }
                }
                if (hasBundleData) {
                    await syncVaultCollectionAndBaseIndexes({
                        outputRoot,
                        currentEntry: {
                            identity,
                            folderName: directoryName,
                            label: `${noteMetadata.authors?.[0] || ''} (${noteMetadata.year || ''}) — ${noteMetadata.title}`.replace(/^\s*\(\)\s*—\s*/u, ''),
                            year: noteMetadata.year,
                            doi: noteMetadata.doi,
                            collections: noteMetadata.collections || [],
                        },
                        ioUtils,
                        pathUtils,
                        exportedAt: now(),
                    });
                    await ensureObsidianReaderSnippet({
                        vaultPath: resolvedVault,
                        ioUtils,
                        pathUtils,
                    });
                }
            }
            catch (error) {
                await Promise.all(temporaryPaths.map(path => (
                    ioUtils.remove(path, { ignoreAbsent: true }).catch(() => {})
                )));
                if (createdDirectory) {
                    await ioUtils.remove(directoryPath, {
                        recursive: true,
                        ignoreAbsent: true,
                    }).catch(() => {});
                }
                throw error;
            }
            const storedVersions = { ...(indexRecord?.versions || {}) };
            for (const version of prepared) {
                if (!version.write) continue;
                storedVersions[version.language] = {
                    bodyHash: version.nextBodyHash,
                };
            }
            await index.put(identity, {
                directoryName,
                versions: storedVersions,
            });
            const original = prepared.find(version => (
                version.language === 'original'
            ));
            return {
                status: 'exported',
                path: original?.write
                    ? original.outputPath
                    : prepared.find(version => version.write).outputPath,
                tablesFiguresPath,
                ...(citationMapPath ? { citationMapPath } : {}),
                assetDirectoryPath,
                assetCount: originalPlan.assets.length,
                versions: versionResults(prepared),
                conflicts: conflictRecords(prepared),
            };
        },
        async exportCanvas({
            ownerWindow,
            seeds = [],
            nodes = [],
            edges = [],
            vaultPath = '',
        } = {}) {
            const requestedVault = String(vaultPath || '').trim();
            const resolvedVault = requestedVault
                ? await requireObsidianVault(
                    requestedVault,
                    ioUtils,
                    pathUtils
                )
                : await resolveVault({ ownerWindow });
            if (!resolvedVault) return { status: 'cancelled' };
            const { subdirectory, outputRoot } = resolveObsidianOutputRoot(
                resolvedVault,
                getSubdirectory(),
                pathUtils.join
            );
            const litMapsDir = pathUtils.join(outputRoot, '_LitMaps');
            await ioUtils.makeDirectory(litMapsDir, { createAncestors: true, ignoreExisting: true });
            const exportedPaperFolders = await listExportedVaultFolders(outputRoot, ioUtils, pathUtils);
            const fileName = createObsidianCanvasFileName(seeds);
            const outputPath = pathUtils.join(litMapsDir, fileName);
            const canvas = createObsidianCanvasJSON({
                seeds,
                nodes,
                edges,
                exportedPaperFolders,
                subdirectory,
            });
            await ioUtils.writeUTF8(outputPath, JSON.stringify(canvas, null, 2), {
                tmpPath: outputPath + '.tmp',
            });
            const relativePath = [subdirectory, '_LitMaps', fileName].filter(Boolean).join('/');
            return {
                status: 'exported',
                path: outputPath,
                vaultPath: resolvedVault,
                relativePath,
                fileName,
            };
        },
        async findExportedNote({
            vaultPath = '',
            title = '',
            itemKey = '',
            libraryID = '',
        } = {}) {
            const saved = String(vaultPath || getVaultPath() || '').trim();
            if (!saved || !await isObsidianVault(saved, ioUtils, pathUtils)) return null;
            const { outputRoot } = resolveObsidianOutputRoot(
                saved,
                getSubdirectory(),
                pathUtils.join
            );
            if (itemKey && libraryID !== '') {
                try {
                    const profile = getProfilePath();
                    if (profile) {
                        const index = createObsidianExportIndex({
                            rootPath: pathUtils.join(profile, 'mktero-obsidian', 'v1'),
                            ioUtils,
                            pathUtils,
                        });
                        const rec = await index.get(`${libraryID}:${itemKey}`);
                        if (rec?.directoryName) {
                            const cand = pathUtils.join(outputRoot, rec.directoryName, `${rec.directoryName}.md`);
                            if (await ioUtils.exists(cand)) {
                                return { vaultPath: saved, notePath: cand, folderName: rec.directoryName };
                            }
                        }
                    }
                }
                catch {}
            }
            const folders = await listExportedVaultFolders(outputRoot, ioUtils, pathUtils);
            const key = normalizeForFolderMatch(title);
            const matched = key.length >= 10 ? folders.get(key) : '';
            if (!matched) return null;
            const cand = pathUtils.join(outputRoot, matched, `${matched}.md`);
            if (!await ioUtils.exists(cand)) return null;
            return { vaultPath: saved, notePath: cand, folderName: matched };
        },
        async exportLitMap({
            ownerWindow,
            seeds = [],
            nodes = [],
            edges = [],
            vaultPath = '',
        } = {}) {
            const requestedVault = String(vaultPath || '').trim();
            const resolvedVault = requestedVault
                ? await requireObsidianVault(
                    requestedVault,
                    ioUtils,
                    pathUtils
                )
                : await resolveVault({ ownerWindow });
            if (!resolvedVault) return { status: 'cancelled' };
            const { subdirectory, outputRoot } = resolveObsidianOutputRoot(
                resolvedVault,
                getSubdirectory(),
                pathUtils.join
            );
            const litMapsDir = pathUtils.join(outputRoot, '_LitMaps');
            await ioUtils.makeDirectory(litMapsDir, { createAncestors: true, ignoreExisting: true });

            const exportedPaperFolders = await listExportedVaultFolders(outputRoot, ioUtils, pathUtils);
            const fileName = createObsidianLitMapFileName(seeds);
            const outputPath = pathUtils.join(litMapsDir, fileName);
            const markdown = createObsidianLitMapMarkdown({
                seeds,
                nodes,
                edges,
                exportedPaperFolders,
                exportedAt: now(),
            });
            await ioUtils.writeUTF8(outputPath, markdown, {
                tmpPath: outputPath + '.tmp',
            });
            const relativePath = [subdirectory, '_LitMaps', fileName].filter(Boolean).join('/');
            return {
                status: 'exported',
                path: outputPath,
                vaultPath: resolvedVault,
                relativePath,
                fileName,
            };
        },
        async syncCitationDBSnapshot({ vaultPath = '', snapshot } = {}) {
            if (!snapshot || typeof snapshot !== 'object') return null;
            const saved = String(vaultPath || getVaultPath() || '').trim();
            if (!saved || !await isObsidianVault(saved, ioUtils, pathUtils)) return null;
            const { outputRoot } = resolveObsidianOutputRoot(
                saved,
                getSubdirectory(),
                pathUtils.join
            );
            const dbDir = pathUtils.join(outputRoot, '_db');
            await ioUtils.makeDirectory(dbDir, { createAncestors: true, ignoreExisting: true });
            const outPath = pathUtils.join(dbDir, 'citations-snapshot.json');
            await ioUtils.writeUTF8(outPath, JSON.stringify(snapshot, null, 2), {
                tmpPath: outPath + '.tmp',
            });
            return { path: outPath };
        },
        async saveReport({
            ownerWindow,
            title = 'Dinhtree Research Report',
            markdown = '',
            vaultPath = '',
        } = {}) {
            const requestedVault = String(vaultPath || '').trim();
            const resolvedVault = requestedVault
                ? await requireObsidianVault(requestedVault, ioUtils, pathUtils)
                : await resolveVault({ ownerWindow });
            if (!resolvedVault) return { status: 'cancelled' };
            const { subdirectory, outputRoot } = resolveObsidianOutputRoot(
                resolvedVault,
                getSubdirectory(),
                pathUtils.join
            );
            const reportsDir = pathUtils.join(outputRoot, '_Reports');
            await ioUtils.makeDirectory(reportsDir, { createAncestors: true, ignoreExisting: true });
            const safeStem = createMarkdownExportDirectoryName(title, 'Dinhtree Research Report');
            const fileName = `${safeStem}.md`;
            const outputPath = pathUtils.join(reportsDir, fileName);
            const isoDate = now().toISOString().slice(0, 10);
            const content = [
                '---',
                `title: ${JSON.stringify(String(title || 'Dinhtree Research Report'))}`,
                'type: dinhtree-ai-report',
                `generated: ${isoDate}`,
                'tags:',
                '  - dinhtree-report',
                '---',
                '',
                String(markdown || '').trim(),
                '',
            ].join('\n');
            await ioUtils.writeUTF8(outputPath, content, { tmpPath: outputPath + '.tmp' });
            const relativePath = [subdirectory, '_Reports', fileName].filter(Boolean).join('/');
            return {
                status: 'exported',
                path: outputPath,
                vaultPath: resolvedVault,
                relativePath,
                fileName,
            };
        },
    };
}

function obsidianExportVersions(markdown, translations) {
    if (typeof markdown !== 'string') {
        throw new Error('The Obsidian note body is invalid');
    }
    const versions = [{ language: 'original', markdown }];
    const seen = new Set();
    for (const translation of Array.isArray(translations) ? translations : []) {
        const language = String(translation?.language || '');
        if (!OBSIDIAN_LANGUAGE_LABELS[language] || seen.has(language)) continue;
        if (typeof translation.markdown !== 'string' || !translation.markdown) {
            continue;
        }
        seen.add(language);
        versions.push({ language, markdown: translation.markdown });
    }
    return versions;
}

function previousVersionHash(indexRecord, language) {
    return indexRecord?.versions?.[language]?.bodyHash
        || (language === 'original' ? indexRecord?.bodyHash : '')
        || '';
}

function normalizeStoredVersions(record) {
    const versions = {};
    const source = record?.versions;
    if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [language, version] of Object.entries(source)) {
            if (language !== 'original'
                && !OBSIDIAN_LANGUAGE_LABELS[language]) {
                continue;
            }
            if (!BODY_HASH.test(version?.bodyHash || '')) continue;
            versions[language] = { bodyHash: version.bodyHash };
        }
    }
    if (!versions.original && BODY_HASH.test(record?.bodyHash || '')) {
        versions.original = { bodyHash: record.bodyHash };
    }
    return versions;
}

export function createObsidianExportIndex({ rootPath, ioUtils, pathUtils }) {
    const filePath = pathUtils.join(rootPath, 'index.json');
    return {
        async get(identity) {
            const index = await readIndex(ioUtils, filePath);
            const record = index.entries[identity];
            if (!record || !DIRECTORY_NAME.test(record.directoryName || '')) {
                return null;
            }
            const versions = normalizeStoredVersions(record);
            return {
                directoryName: record.directoryName,
                bodyHash: versions.original?.bodyHash || '',
                versions,
            };
        },
        async put(identity, record) {
            const versions = normalizeStoredVersions(record);
            if (!/^\d+:[A-Z0-9]{8}$/.test(identity)
                || !DIRECTORY_NAME.test(record?.directoryName || '')
                || !Object.keys(versions).length) {
                throw new Error('The Obsidian export index record is invalid');
            }
            const index = await readIndex(ioUtils, filePath);
            index.entries[identity] = {
                directoryName: record.directoryName,
                versions,
            };
            if (Object.keys(index.entries).length > MAX_INDEX_ENTRIES) {
                throw new Error('The Obsidian export index is full');
            }
            await ioUtils.makeDirectory(rootPath, { ignoreExisting: true });
            await ioUtils.writeUTF8(filePath, JSON.stringify(index), {
                tmpPath: filePath + '.tmp',
            });
        },
    };
}

async function resolveVaultPath({
    ownerWindow,
    createFilePicker,
    ioUtils,
    pathUtils,
    translate,
    getVaultPath,
    setVaultPath,
}) {
    const saved = String(getVaultPath() || '').trim();
    if (saved && await isObsidianVault(saved, ioUtils, pathUtils)) return saved;
    const picker = createFilePicker();
    picker.init(
        ownerWindow,
        translate('viewer.exportObsidianDialogTitle'),
        picker.modeGetFolder
    );
    const result = await picker.show();
    if (result === picker.returnCancel) return '';
    const selected = String(picker.file || '').trim();
    if (!selected) throw new Error('The Obsidian vault is unavailable');
    if (!await isObsidianVault(selected, ioUtils, pathUtils)) {
        throw new Error('The selected folder is not an Obsidian vault');
    }
    setVaultPath(selected);
    return selected;
}

async function isObsidianVault(vaultPath, ioUtils, pathUtils) {
    return Boolean(await ioUtils.exists(pathUtils.join(vaultPath, '.obsidian')));
}

async function requireObsidianVault(vaultPath, ioUtils, pathUtils) {
    if (!await isObsidianVault(vaultPath, ioUtils, pathUtils)) {
        throw new Error('The selected folder is not an Obsidian vault');
    }
    return vaultPath;
}

function conflictRecords(prepared) {
    return prepared.filter(version => version.conflict).map(version => ({
        language: version.language,
        path: version.outputPath,
    }));
}

function versionResults(prepared) {
    return prepared.map(version => ({
        language: version.language,
        path: version.outputPath,
        status: version.write ? 'exported' : 'cancelled',
    }));
}

function obsidianExportFileStems(directoryName) {
    return [
        ...OBSIDIAN_VIEWS.map(language => (
            createObsidianVersionFileStem(directoryName, language)
        )),
        `${directoryName} - Tables & Figures`,
    ];
}

async function chooseDirectoryName({
    outputRoot,
    preferred,
    identity,
    indexRecord,
    ioUtils,
    pathUtils,
    acceptName = null,
}) {
    const indexed = indexRecord?.directoryName;
    if (DIRECTORY_NAME.test(indexed || '')
        && (!acceptName || acceptName(indexed))) {
        const indexedPath = pathUtils.join(outputRoot, indexed);
        const originalNote = pathUtils.join(indexedPath, indexed + '.md');
        if (!await ioUtils.exists(indexedPath)
            || !await ioUtils.exists(originalNote)
            || await noteMatches(
                outputRoot,
                indexed,
                identity,
                ioUtils,
                pathUtils
            )) {
            return indexed;
        }
    }
    if (await directoryAvailable(
        outputRoot,
        preferred,
        identity,
        ioUtils,
        pathUtils
    )) {
        return preferred;
    }
    const suffixed = createObsidianCollisionDirectoryName(
        preferred,
        identity.item,
        preferred
    );
    if (suffixed !== preferred && await directoryAvailable(
        outputRoot,
        suffixed,
        identity,
        ioUtils,
        pathUtils
    )) {
        return suffixed;
    }
    throw new Error('The Obsidian export folder is already used');
}

async function directoryAvailable(
    outputRoot,
    directoryName,
    identity,
    ioUtils,
    pathUtils
) {
    const directoryPath = pathUtils.join(outputRoot, directoryName);
    if (!await ioUtils.exists(directoryPath)) return true;
    return noteMatches(
        outputRoot,
        directoryName,
        identity,
        ioUtils,
        pathUtils
    );
}

async function noteMatches(
    outputRoot,
    directoryName,
    identity,
    ioUtils,
    pathUtils
) {
    const notePath = pathUtils.join(
        outputRoot,
        directoryName,
        directoryName + '.md'
    );
    const markdown = await readExistingNote(ioUtils, notePath);
    const parsed = markdown == null ? null : parseObsidianNote(markdown);
    return parsed?.library === identity.library && parsed?.item === identity.item;
}

async function readExistingNote(ioUtils, notePath) {
    if (!await ioUtils.exists(notePath)) return null;
    const markdown = await ioUtils.readUTF8(notePath);
    if (typeof markdown !== 'string'
        || new TextEncoder().encode(markdown).length > MAX_NOTE_BYTES) {
        throw new Error('The Obsidian note is invalid');
    }
    return markdown;
}

async function existingNoteRecord(markdown, hashBody) {
    const parsed = parseObsidianNote(markdown);
    if (!parsed) return { library: '', item: '', bodyHash: '' };
    return {
        library: parsed.library,
        item: parsed.item,
        bodyHash: await hashBody(parsed.body),
    };
}

async function readIndex(ioUtils, filePath) {
    if (!await ioUtils.exists(filePath)) {
        return { version: INDEX_VERSION, entries: {} };
    }
    let parsed;
    try {
        parsed = JSON.parse(await ioUtils.readUTF8(filePath));
    }
    catch {
        throw new Error('The Obsidian export index is invalid');
    }
    if (parsed?.version !== INDEX_VERSION
        || !parsed.entries
        || typeof parsed.entries !== 'object'
        || Array.isArray(parsed.entries)) {
        throw new Error('The Obsidian export index is invalid');
    }
    return {
        version: INDEX_VERSION,
        entries: parsed.entries,
    };
}

async function writeExportAssets(rootPath, assets, ioUtils, pathUtils) {
    const createdDirectories = new Set();
    for (const asset of assets) {
        const segments = asset.relativePath.split('/');
        if (segments.length > 1) {
            const directory = pathUtils.join(rootPath, ...segments.slice(0, -1));
            if (!createdDirectories.has(directory)) {
                await ioUtils.makeDirectory(directory, { ignoreExisting: true });
                createdDirectories.add(directory);
            }
        }
        await ioUtils.write(
            pathUtils.join(rootPath, ...segments),
            asset.data
        );
    }
}

async function hashMarkdownBody(body) {
    return sha256Hex(new TextEncoder().encode(body));
}

async function listExportedVaultFolders(outputRoot, ioUtils, pathUtils) {
    const exportedPaperFolders = new Map();
    try {
        const children = typeof ioUtils.getChildren === 'function'
            ? await ioUtils.getChildren(outputRoot)
            : [];
        for (const childPath of Array.isArray(children) ? children : []) {
            const folderName = pathUtils.filename ? pathUtils.filename(childPath) : String(childPath).split(/[\\/]/u).pop();
            if (!folderName || folderName.startsWith('_') || folderName.startsWith('.')) continue;
            const afterParen = folderName.replace(/^[^_]*_\s*/u, '');
            const key = normalizeForFolderMatch(afterParen);
            if (key.length >= 10 && !exportedPaperFolders.has(key)) {
                exportedPaperFolders.set(key, folderName);
            }
        }
    }
    catch {}
    return exportedPaperFolders;
}

async function syncVaultCollectionAndBaseIndexes({
    outputRoot,
    currentEntry,
    ioUtils,
    pathUtils,
    exportedAt,
}) {
    try {
        const metaIndexPath = pathUtils.join(outputRoot, '.dinhtree-collections.json');
        let entries = {};
        if (await ioUtils.exists(metaIndexPath)) {
            try {
                entries = JSON.parse(await ioUtils.readUTF8(metaIndexPath)) || {};
            }
            catch {
                entries = {};
            }
        }
        entries[currentEntry.identity || currentEntry.folderName] = currentEntry;
        await ioUtils.writeUTF8(metaIndexPath, JSON.stringify(entries, null, 2), {
            tmpPath: metaIndexPath + '.tmp',
        });
        const collectionsPath = pathUtils.join(outputRoot, '_Collections.md');
        await ioUtils.writeUTF8(
            collectionsPath,
            createObsidianCollectionsIndex({ entries: Object.values(entries), exportedAt }),
            { tmpPath: collectionsPath + '.tmp' }
        );
        const basePath = pathUtils.join(outputRoot, '_Dinhtree.base');
        if (!await ioUtils.exists(basePath)) {
            await ioUtils.writeUTF8(basePath, createObsidianDinhtreeBase(), {
                tmpPath: basePath + '.tmp',
            });
        }
    }
    catch {}
}

async function ensureObsidianReaderSnippet({
    vaultPath,
    ioUtils,
    pathUtils,
}) {
    try {
        const obsidianDir = pathUtils.join(vaultPath, '.obsidian');
        if (!await ioUtils.exists(obsidianDir)) return;
        const snippetsDir = pathUtils.join(obsidianDir, 'snippets');
        await ioUtils.makeDirectory(snippetsDir, { createAncestors: true, ignoreExisting: true });
        const cssPath = pathUtils.join(snippetsDir, `${OBSIDIAN_READER_SNIPPET_NAME}.css`);
        await ioUtils.writeUTF8(cssPath, createObsidianReaderCSS(), {
            tmpPath: cssPath + '.tmp',
        });
        const appearancePath = pathUtils.join(obsidianDir, 'appearance.json');
        let appearance = {};
        if (await ioUtils.exists(appearancePath)) {
            try {
                const raw = await ioUtils.readUTF8(appearancePath);
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    appearance = parsed;
                }
            }
            catch {
                return;
            }
        }
        const enabled = Array.isArray(appearance.enabledCssSnippets)
            ? [...appearance.enabledCssSnippets]
            : [];
        if (!enabled.includes(OBSIDIAN_READER_SNIPPET_NAME)) {
            enabled.push(OBSIDIAN_READER_SNIPPET_NAME);
            appearance = {
                ...appearance,
                enabledCssSnippets: enabled,
            };
            await ioUtils.writeUTF8(appearancePath, JSON.stringify(appearance, null, 2), {
                tmpPath: appearancePath + '.tmp',
            });
        }
    }
    catch {}
}

function normalizeExportID(value) {
    const id = String(value || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        throw new Error('The Obsidian export request ID is invalid');
    }
    return id;
}
