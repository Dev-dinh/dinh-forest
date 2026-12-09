const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export const AI_DRAWER_PRESETS = Object.freeze([
    {
        id: 'explain',
        label: 'Explain Selection',
        prompt: 'Explain the selected passage (or summarize the core argument of this paper if no selection is provided), highlighting key assumptions and empirical findings.',
    },
    {
        id: 'trace-citation',
        label: 'Trace Citation Target',
        prompt: 'Trace how the active paper cites the target paper/reference: explain the exact claim, method, or equation being cited, and pinpoint where in the target paper it corresponds.',
    },
    {
        id: 'method-equations',
        label: 'Method & Equations',
        prompt: 'Extract the empirical identification strategy, key theoretical assumptions, and main equations from this paper with exact section/equation references.',
    },
    {
        id: 'lit-gaps',
        label: 'Find Lit Gaps',
        prompt: 'Analyze the active citation network (shared references, cited-by, and bridge papers) to identify the most important literature gaps or missing foundational papers to read next.',
    },
]);

/**
 * Reusable embedded AI & Agent Drawer that mounts inside both Dinhtree's
 * Markdown Reader and Citation Graph views without leaving Zotero.
 */
export class AIAgentDrawer {
    constructor({
        document,
        agentService = null,
        researchTools = null,
        getContext = () => ({}),
        onOpenObsidianFile = null,
        onError = null,
    } = {}) {
        if (!document?.createElementNS) {
            throw new TypeError('AIAgentDrawer requires a DOM document');
        }
        this.document = document;
        this.agentService = agentService;
        this.researchTools = researchTools;
        this.getContext = typeof getContext === 'function' ? getContext : () => ({});
        this.onOpenObsidianFile = typeof onOpenObsidianFile === 'function' ? onOpenObsidianFile : null;
        this.onError = typeof onError === 'function' ? onError : null;
        this.controller = null;
        this.busy = false;
        this.lastResponseText = '';
        this.messages = [];

        this.root = this.#buildDOM();
        this.root.hidden = true;
        this.refreshHeader();
    }

    get isOpen() {
        return !this.root.hidden;
    }

    open({ prompt = '', autoRun = false } = {}) {
        this.root.hidden = false;
        this.refreshHeader();
        if (prompt) {
            this.input.value = prompt;
            if (autoRun) {
                void this.submitPrompt(prompt);
                return;
            }
        }
        this.input.focus?.();
    }

    close() {
        this.cancel();
        this.root.hidden = true;
    }

    toggle() {
        if (this.isOpen) this.close();
        else this.open();
    }

    cancel() {
        this.controller?.abort?.();
        this.controller = null;
        this.#setBusy(false);
    }

    destroy() {
        this.cancel();
        this.root.remove();
    }

    refreshHeader() {
        const status = this.agentService?.getEngineStatus?.() || { engine: 'offline', label: 'AI Agent' };
        this.engineBadge.textContent = status.label;
        this.engineBadge.dataset.engine = status.engine || 'offline';
        const ctx = this.getContext() || {};
        const chips = [];
        if (ctx.paperTitle) chips.push(String(ctx.paperTitle).slice(0, 36));
        if (ctx.selectionText) chips.push('Selection');
        if (ctx.selectedNode?.title) chips.push(`Node: ${String(ctx.selectedNode.title).slice(0, 28)}`);
        this.contextBar.textContent = chips.length ? chips.join(' · ') : 'No paper context selected';
    }

    async submitPrompt(rawPrompt) {
        const prompt = String(rawPrompt ?? this.input.value ?? '').trim();
        if (!prompt || this.busy) return;
        if (!this.agentService?.runTurn) {
            this.#appendMessage('error', 'AI Agent service is unavailable.');
            return;
        }
        this.input.value = '';
        this.refreshHeader();
        this.#appendMessage('user', prompt);
        const assistantEl = this.#appendMessage('assistant', 'Thinking...');
        this.#setBusy(true);
        this.controller?.abort?.();
        const controller = new AbortController();
        this.controller = controller;
        try {
            const ctx = this.getContext() || {};
            const result = await this.agentService.runTurn({
                prompt,
                context: ctx,
                signal: controller.signal,
                onStatus: msg => {
                    this.statusLine.textContent = msg;
                },
                onTextDelta: partial => {
                    if (partial) {
                        assistantEl.textContent = partial;
                        this.messagesWrap.scrollTop = this.messagesWrap.scrollHeight;
                    }
                },
            });
            const finalText = String(result?.text || '').trim() || '(No response)';
            this.lastResponseText = finalText;
            assistantEl.textContent = finalText;
            this.statusLine.textContent = `Completed via ${result?.engine || 'agent'}`;
            this.saveObsidianBtn.disabled = false;
            this.saveNoteBtn.disabled = !ctx.itemID;
        }
        catch (error) {
            if (controller.signal.aborted || error?.name === 'AbortError') {
                assistantEl.textContent = 'Cancelled.';
                this.statusLine.textContent = 'Cancelled.';
            }
            else {
                const msg = error?.message || 'Agent request failed.';
                assistantEl.textContent = msg;
                assistantEl.classList.add('is-error');
                this.statusLine.textContent = msg;
                this.onError?.(error);
            }
        }
        finally {
            if (this.controller === controller) this.controller = null;
            this.#setBusy(false);
            this.messagesWrap.scrollTop = this.messagesWrap.scrollHeight;
        }
    }

    async handleSaveObsidian() {
        if (!this.lastResponseText || !this.researchTools?.saveReportObsidian) return;
        const ctx = this.getContext() || {};
        const title = ctx.paperTitle
            ? `${ctx.paperTitle} — AI Analysis`
            : 'Dinhtree AI Research Report';
        this.saveObsidianBtn.disabled = true;
        try {
            const res = await this.researchTools.saveReportObsidian({
                title,
                markdown: this.lastResponseText,
            });
            if (res?.ok) {
                this.statusLine.textContent = `Saved report: ${res.fileName || 'Obsidian (_Reports)'}`;
                if (this.onOpenObsidianFile && res.path) {
                    void this.onOpenObsidianFile(res);
                }
            }
            else {
                this.statusLine.textContent = res?.error || 'Could not save report to Obsidian.';
            }
        }
        catch (err) {
            this.statusLine.textContent = err?.message || 'Could not save report to Obsidian.';
        }
        finally {
            this.saveObsidianBtn.disabled = false;
        }
    }

    async handleSaveZoteroNote() {
        if (!this.lastResponseText || !this.researchTools?.saveReportZoteroNote) return;
        const ctx = this.getContext() || {};
        if (!ctx.itemID) return;
        this.saveNoteBtn.disabled = true;
        try {
            const res = await this.researchTools.saveReportZoteroNote({
                itemID: ctx.itemID,
                title: ctx.paperTitle ? `AI Report: ${ctx.paperTitle}` : 'Dinhtree AI Report',
                markdown: this.lastResponseText,
            });
            this.statusLine.textContent = res?.ok
                ? 'Saved report to Zotero child note.'
                : (res?.error || 'Could not save Zotero note.');
        }
        catch (err) {
            this.statusLine.textContent = err?.message || 'Could not save Zotero note.';
        }
        finally {
            this.saveNoteBtn.disabled = false;
        }
    }

    #setBusy(busy) {
        this.busy = Boolean(busy);
        this.sendBtn.disabled = this.busy;
        this.stopBtn.hidden = !this.busy;
        for (const btn of this.presetButtons) {
            btn.disabled = this.busy;
        }
    }

    #appendMessage(role, text) {
        const msg = this.#el('div', `dinhtree-ai-msg is-${role}`);
        msg.textContent = text;
        this.messagesWrap.appendChild(msg);
        this.messagesWrap.scrollTop = this.messagesWrap.scrollHeight;
        return msg;
    }

    #el(tag, className = '') {
        const el = this.document.createElementNS(XHTML_NAMESPACE, tag);
        if (className) el.className = className;
        return el;
    }

    #buildDOM() {
        const root = this.#el('aside', 'dinhtree-ai-drawer');
        root.setAttribute('aria-label', 'Dinhtree AI & Agent Drawer');

        const header = this.#el('div', 'dinhtree-ai-header');
        const titleWrap = this.#el('div', 'dinhtree-ai-title-wrap');
        const title = this.#el('strong', 'dinhtree-ai-title');
        title.textContent = 'AI & Agents';
        this.engineBadge = this.#el('span', 'dinhtree-ai-engine-badge');
        titleWrap.append(title, this.engineBadge);

        const closeBtn = this.#el('button', 'dinhtree-ai-close');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.setAttribute('aria-label', 'Close AI Drawer');
        closeBtn.addEventListener('click', () => this.close());
        header.append(titleWrap, closeBtn);

        this.contextBar = this.#el('div', 'dinhtree-ai-context');

        const presets = this.#el('div', 'dinhtree-ai-presets');
        this.presetButtons = [];
        for (const preset of AI_DRAWER_PRESETS) {
            const btn = this.#el('button', 'dinhtree-ai-preset-btn');
            btn.type = 'button';
            btn.textContent = preset.label;
            btn.dataset.preset = preset.id;
            btn.addEventListener('click', () => {
                void this.submitPrompt(preset.prompt);
            });
            presets.appendChild(btn);
            this.presetButtons.push(btn);
        }

        const exportRow = this.#el('div', 'dinhtree-ai-export-row');
        this.saveObsidianBtn = this.#el('button', 'dinhtree-ai-action-btn');
        this.saveObsidianBtn.type = 'button';
        this.saveObsidianBtn.textContent = 'Report → Obsidian';
        this.saveObsidianBtn.disabled = true;
        this.saveObsidianBtn.addEventListener('click', () => void this.handleSaveObsidian());

        this.saveNoteBtn = this.#el('button', 'dinhtree-ai-action-btn');
        this.saveNoteBtn.type = 'button';
        this.saveNoteBtn.textContent = 'Save → Zotero Note';
        this.saveNoteBtn.disabled = true;
        this.saveNoteBtn.addEventListener('click', () => void this.handleSaveZoteroNote());
        exportRow.append(this.saveObsidianBtn, this.saveNoteBtn);

        this.messagesWrap = this.#el('div', 'dinhtree-ai-messages');
        this.statusLine = this.#el('div', 'dinhtree-ai-status');

        const composer = this.#el('div', 'dinhtree-ai-composer');
        this.input = this.#el('textarea', 'dinhtree-ai-input');
        this.input.rows = 2;
        this.input.placeholder = 'Ask LLM or assign agent task (e.g. trace cited equation, compare with seed, write report)...';
        this.input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void this.submitPrompt();
            }
        });

        const composerActions = this.#el('div', 'dinhtree-ai-composer-actions');
        this.stopBtn = this.#el('button', 'dinhtree-ai-stop-btn');
        this.stopBtn.type = 'button';
        this.stopBtn.textContent = 'Stop';
        this.stopBtn.hidden = true;
        this.stopBtn.addEventListener('click', () => this.cancel());

        this.sendBtn = this.#el('button', 'dinhtree-ai-send-btn');
        this.sendBtn.type = 'button';
        this.sendBtn.textContent = 'Send';
        this.sendBtn.addEventListener('click', () => void this.submitPrompt());
        composerActions.append(this.stopBtn, this.sendBtn);
        composer.append(this.input, composerActions);

        root.append(header, this.contextBar, presets, exportRow, this.messagesWrap, this.statusLine, composer);
        return root;
    }
}
