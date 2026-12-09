import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile, rename, access } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';

import {
    buildCompactPaperContext,
    createDinhtreeResearchTools,
    registerToolsWithDinhNB,
    unregisterToolsFromDinhNB,
} from '../src/ai/research-agent-tools.js';
import {
    createResearchAgentService,
    sendItemsToDinhBatch,
} from '../src/ai/research-agent-service.js';
import { CitationDatabase } from '../src/cache/citation-sqlite-db.js';
import { AIAgentDrawer, AI_DRAWER_PRESETS } from '../src/ui/ai-agent-drawer.js';

test('buildCompactPaperContext extracts headings, equations, and keyword-ranked SDT passages', () => {
    const md = [
        '<!-- sdt: sdt-1 -->',
        '## 1. Introduction',
        '',
        '<!-- sdt: sdt-2 -->',
        'General overview of macroeconomic inflation dynamics and firms.',
        '',
        '<!-- sdt: sdt-10 -->',
        '## 2. Pricing Equation',
        '',
        '<!-- sdt: sdt-11 -->',
        'Following Weber and Wasner (2023), firms set markup over unit labor and import costs.',
        '',
        '$$\\mu = \\frac{P}{a_L w + a_M P_M}$$ (3)',
    ].join('\n');

    const ctx = buildCompactPaperContext(md, {
        title: 'Markups and Inflation',
        query: 'Weber markup equation',
        maxPassages: 2,
    });

    assert.deepEqual(ctx.headings, ['## 1. Introduction', '## 2. Pricing Equation']);
    assert.equal(ctx.equations.length, 1);
    assert.equal(ctx.passages[0].anchor, '^sdt-11');
    assert.match(ctx.passages[0].text, /Weber and Wasner/);
});

test('createDinhtreeResearchTools caches LLM citation alignment in CitationDatabase and registers with dinh-nb', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dinhtree-agent-tools-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    const ioUtils = {
        exists: async p => { try { await access(p); return true; } catch { return false; } },
        makeDirectory: p => mkdir(p, { recursive: true }),
        readUTF8: p => readFile(p, 'utf8'),
        writeUTF8: async (p, d, opts = {}) => {
            if (opts.tmpPath) { await writeFile(opts.tmpPath, d, 'utf8'); await rename(opts.tmpPath, p); }
            else await writeFile(p, d, 'utf8');
        },
    };
    const db = new CitationDatabase({
        dbPath: path.join(dir, 'db.sqlite'),
        jsonRootPath: path.join(dir, 'db-json'),
        ioUtils,
        pathUtils: { join: path.join, parent: path.dirname, filename: path.basename },
        openSqlite: async () => null,
    });

    let llmCalls = 0;
    const savedNotes = [];
    const savedReports = [];
    const tools = createDinhtreeResearchTools({
        citationDatabase: db,
        readSDTForItem: async id => id === 10
            ? { title: 'Source', markdown: 'We follow Weber and Wasner (2023) equation (3) on pricing.' }
            : { title: 'Target', markdown: '<!-- sdt: sdt-55 -->\nWe derive markup pricing equation (3) here.' },
        obsidianExporter: {
            saveReport: async payload => {
                savedReports.push(payload);
                return { status: 'exported', path: '/vault/Dinhtree/_Reports/Test.md', fileName: 'Test.md' };
            },
        },
        getVaultPath: () => '/vault',
        saveZoteroNote: async payload => { savedNotes.push(payload); return 999; },
        analyzeWithLLM: async ({ contexts, targetSkeleton }) => {
            llmCalls += 1;
            return {
                intent: 'method',
                targetAnchor: targetSkeleton.passages[0]?.anchor || '^sdt-55',
                rationale: `Matches ${contexts.length} context(s).`,
            };
        },
    });

    const src = { itemID: 10, doi: '10.1000/src', title: 'Source' };
    const tgt = { itemID: 20, doi: '10.1000/tgt', title: 'Target', authors: ['Weber', 'Wasner'], year: 2023 };

    const first = await tools.analyzeCitationAlignment({ sourceNode: src, targetNode: tgt });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.equal(first.analysis.targetAnchor, '^sdt-55');
    assert.equal(llmCalls, 1);

    // Second call must hit CitationDatabase with 0 LLM calls
    const second = await tools.analyzeCitationAlignment({ sourceNode: src, targetNode: tgt });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(llmCalls, 1);

    const obsRes = await tools.saveReportObsidian({ title: 'My Report', markdown: '# Synthesis' });
    assert.equal(obsRes.ok, true);
    assert.equal(savedReports.length, 1);

    const noteRes = await tools.saveReportZoteroNote({ itemID: 10, title: 'Note', markdown: 'Body' });
    assert.equal(noteRes.ok, true);
    assert.equal(savedNotes.length, 1);

    // Verify dinh-nb extensionApi tool registration/unregistration
    const registered = new Map();
    const fakeDinhNb = {
        registerTool: def => registered.set(def.spec.name, def),
        unregisterTool: name => registered.delete(name),
    };
    const names = registerToolsWithDinhNB(fakeDinhNb, tools);
    assert.equal(names.length, 3);
    assert.ok(registered.has('dinhtree_get_paper_context'));
    assert.ok(registered.has('dinhtree_save_report_obsidian'));
    unregisterToolsFromDinhNB(fakeDinhNb, names);
    assert.equal(registered.size, 0);

    await db.close();
});

test('createResearchAgentService uses dinh-nb when loaded and falls back to Dinhtree AISDKGateway otherwise', async () => {
    let dinhNbCalls = 0;
    const fakeDinhNb = {
        runTurn: async (req, onEvent) => {
            dinhNbCalls += 1;
            onEvent({ type: 'status', text: 'Inspecting SDT...' });
            onEvent({ type: 'text-delta', text: 'Answer from ' });
            onEvent({ type: 'text-delta', text: 'dinh-nb!' });
            return { kind: 'completed', text: 'Answer from dinh-nb!' };
        },
    };
    const tools = createDinhtreeResearchTools({
        readSDTForItem: async () => ({ title: 'Paper', markdown: '## Intro\n\nSome text here for context extraction.' }),
    });

    let activeDinhNb = fakeDinhNb;
    const service = createResearchAgentService({
        tools,
        getDinhNbApi: () => activeDinhNb,
        getAISettings: () => ({ provider: 'openai', apiKey: 'k', model: 'gpt-5' }),
        gateway: {
            generateText: async ({ prompt, onTextDelta }) => {
                onTextDelta('Fallback response');
                return `Fallback response (${prompt.includes('User Request:') ? 'with-ctx' : 'no-ctx'})`;
            },
        },
    });

    assert.equal(service.getEngineStatus().engine, 'dinh-nb');
    const r1 = await service.runTurn({ prompt: 'Summarize', context: { itemID: 1, paperTitle: 'Paper' } });
    assert.equal(r1.engine, 'dinh-nb');
    assert.equal(r1.text, 'Answer from dinh-nb!');
    assert.equal(dinhNbCalls, 1);

    activeDinhNb = null;
    assert.equal(service.getEngineStatus().engine, 'dinhtree-ai');
    const r2 = await service.runTurn({ prompt: 'Summarize', context: { itemID: 1, paperTitle: 'Paper' } });
    assert.equal(r2.engine, 'dinhtree-ai');
    assert.match(r2.text, /Fallback response \(with-ctx\)/);
});

test('sendItemsToDinhBatch posts to dinh-batch endpoint and falls back cleanly when unconfigured', async () => {
    const requests = [];
    const prefs = new Map([
        ['extensions.zotero.dinhbatch.token', 'tok-123'],
        ['extensions.zotero.dinhbatch.serverID', 'srv-456'],
    ]);
    const res1 = await sendItemsToDinhBatch({
        zotero: { Prefs: { get: k => prefs.get(k) || '' } },
        fetch: async (url, opts) => {
            requests.push({ url, opts });
            return { ok: true, json: async () => ({ jobId: 'job-77' }) };
        },
        items: [{ doi: '10.1000/a', title: 'Paper A', year: 2024 }],
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.mode, 'dinh-batch');
    assert.equal(res1.jobId, 'job-77');
    assert.equal(requests[0].url, 'http://127.0.0.1:23119/dinh-batch/v1/jobs/create');

    const res2 = await sendItemsToDinhBatch({
        zotero: { Prefs: { get: () => '' } },
        items: [{ doi: '10.1000/b', title: 'Paper B' }],
        fallbackImport: async list => ({ count: list.length }),
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.mode, 'dinhtree-import');
    assert.equal(res2.count, 1);
});

test('AIAgentDrawer renders custom preset buttons, runs prompts, and enables Obsidian/Zotero export actions', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const { document } = dom.window;
    const savedObsidian = [];
    const drawer = new AIAgentDrawer({
        document,
        agentService: {
            getEngineStatus: () => ({ engine: 'dinh-nb', label: 'dinh-nb Agent' }),
            runTurn: async ({ prompt, onTextDelta }) => {
                onTextDelta('Partial...');
                return { engine: 'dinh-nb', text: `Report for: ${prompt}` };
            },
        },
        researchTools: {
            saveReportObsidian: async payload => {
                savedObsidian.push(payload);
                return { ok: true, fileName: 'Report.md', path: '/vault/Dinhtree/_Reports/Report.md' };
            },
            saveReportZoteroNote: async () => ({ ok: true, noteID: 55 }),
        },
        getContext: () => ({ itemID: 7, paperTitle: 'Nikiforos (2024)' }),
    });
    document.body.appendChild(drawer.root);

    assert.equal(drawer.isOpen, false);
    drawer.open();
    assert.equal(drawer.isOpen, true);
    assert.equal(drawer.presetButtons.length, AI_DRAWER_PRESETS.length);

    drawer.presetButtons[0].click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(drawer.lastResponseText, /Report for:/);
    assert.equal(drawer.saveObsidianBtn.disabled, false);
    assert.equal(drawer.saveNoteBtn.disabled, false);

    drawer.saveObsidianBtn.click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(savedObsidian.length, 1);
    assert.match(drawer.statusLine.textContent, /Report\.md/);

    drawer.destroy();
});
