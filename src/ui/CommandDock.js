// src/ui/CommandDock.js
//
// Правый выдвижной слайдер с терминалом.
//
// Свёрнут: вертикальный "корешок" (28px) с логотипом.
// Развёрнут: панель 360px с логом + строкой ввода.
//
// Все команды исполняются через system.commandBus.execute(name, args).
// Состояние verbose хранится в system._cmdVerbose (дефолт true).

export class CommandDock {
    constructor(system) {
        this.system = system;
        this.element = null;
        this._open = false;
        this._log = null;
        this._input = null;
        this._history = [];
        this._histIdx = -1;
        this._pendingConfirm = null; 
        this._live = null;

        if (this.system._cmdVerbose === undefined) this.system._cmdVerbose = true;

        this._injectStyles();
        this._build();
    }

    // ============================================================
    //  STYLES
    // ============================================================
    _injectStyles() {
        if (document.getElementById('command-dock-styles')) return;
        const style = document.createElement('style');
        style.id = 'command-dock-styles';
        style.textContent = `
#command-dock {
    position: fixed;
    top: 8px;
    right: 0;
    bottom: 40px;
    display: flex;
    align-items: stretch;
    z-index: 14500;
    font-family: 'JetBrains Mono', 'Consolas', monospace;
    font-size: 11px;
    color: #ddd;
    user-select: none;
    transition: transform 0.22s ease;
    pointer-events: none;
}
#command-dock > * { pointer-events: auto; }

/* --- Корешок --- */
#command-dock .dock-tab {
    width: 28px;
    flex: 0 0 28px;
    background: rgba(0,0,0,0.45);
    border: 1px solid var(--dock-accent-25, rgba(0,170,255,0.25));
    border-right: none;
    border-radius: 8px 0 0 8px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    backdrop-filter: blur(6px);
    transition: background 0.15s, border-color 0.15s;
}
#command-dock .dock-tab:hover {
    background: var(--dock-accent-12, rgba(0,170,255,0.12));
    border-color: var(--dock-accent, #0af);
}
#command-dock .dock-tab__logo {
    writing-mode: vertical-rl;
    text-orientation: mixed;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 4px;
    color: var(--dock-accent, #0af);
    text-shadow: 0 0 6px var(--dock-accent-70, rgba(0,170,255,0.7));
}
#command-dock .dock-tab__hint {
    font-size: 9px;
    color: #666;
    writing-mode: vertical-rl;
    text-orientation: mixed;
    letter-spacing: 2px;
}

/* --- Панель (прямоугольник, без скругления) --- */
#command-dock .dock-panel {
    width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    background: rgba(12,12,16,0.92);
    border: 1px solid var(--dock-accent-25, rgba(0,170,255,0.25));
    border-right: none;
    border-radius: 0;
    backdrop-filter: blur(10px);
    box-shadow: -6px 0 20px rgba(0,0,0,0.4);
    transition: width 0.22s ease;
}
#command-dock.open .dock-panel { width: 360px; }

#command-dock .dock-panel__header {
    flex: 0 0 auto;
    padding: 6px 10px;
    display: flex;
    align-items: center;
    gap: 8px;
    border-bottom: 1px solid var(--dock-accent-25, rgba(0,170,255,0.25));
    font-size: 10px;
    letter-spacing: 1.5px;
    color: var(--dock-accent, #0af);
    font-weight: 700;
}
#command-dock .dock-panel__header .dots {
    margin-left: auto;
    color: #666;
    font-weight: 400;
    letter-spacing: 0;
}

#command-dock .dock-log {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 8px 10px;
    line-height: 1.45;
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-word;
}
#command-dock .dock-log::-webkit-scrollbar { width: 6px; }
#command-dock .dock-log::-webkit-scrollbar-thumb {
    background: var(--dock-accent-25, rgba(0,170,255,0.25));
    border-radius: 3px;
}
#command-dock .dock-log .ln-prompt { color: #666; }
#command-dock .dock-log .ln-cmd    { color: #fff; }
#command-dock .dock-log .ln-ok     { color: #6f6; }
#command-dock .dock-log .ln-err    { color: #f66; }
#command-dock .dock-log .ln-info   { color: #999; }
#command-dock .dock-log .ln-row    { color: #aaa; }
#command-dock .dock-log .ln-name   { color: var(--dock-accent, #0af); }
#command-dock .dock-log .ln-args   { color: #888; }

#command-dock .dock-input-row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-top: 1px solid var(--dock-accent-25, rgba(0,170,255,0.25));
}
#command-dock .dock-prompt {
    color: var(--dock-accent, #0af);
    font-weight: 700;
}
#command-dock .dock-input {
    flex: 1 1 auto;
    background: transparent;
    border: none;
    outline: none;
    color: #fff;
    font-family: inherit;
    font-size: 11px;
    caret-color: var(--dock-accent, #0af);
}
`;
        document.head.appendChild(style);
    }

    // ============================================================
    //  BUILD
    // ============================================================
    _build() {
        this.element = document.createElement('div');
        this.element.id = 'command-dock';

        const tab = document.createElement('div');
        tab.className = 'dock-tab';
        tab.title = 'Command terminal (Ctrl+`)';
        tab.addEventListener('click', () => this.toggle());

        const logo = document.createElement('span');
        logo.className = 'dock-tab__logo';
        logo.textContent = 'PANELS';
        tab.appendChild(logo);

        const hint = document.createElement('span');
        hint.className = 'dock-tab__hint';
        hint.textContent = 'modular';
        tab.appendChild(hint);

        this.element.appendChild(tab);
        this._tab = tab;

        const panel = document.createElement('div');
        panel.className = 'dock-panel';

        const header = document.createElement('div');
        header.className = 'dock-panel__header';
        header.innerHTML = `<span>TERMINAL</span><span class="dots">────────────────</span>`;
        panel.appendChild(header);

        this._log = document.createElement('div');
        this._log.className = 'dock-log';
        panel.appendChild(this._log);

        const inputRow = document.createElement('div');
        inputRow.className = 'dock-input-row';

        const prompt = document.createElement('span');
        prompt.className = 'dock-prompt';
        prompt.textContent = '>';
        inputRow.appendChild(prompt);

        this._input = document.createElement('input');
        this._input.className = 'dock-input';
        this._input.type = 'text';
        this._input.spellcheck = false;
        this._input.autocomplete = 'off';
        this._input.placeholder = 'type your command or help ';
        this._input.addEventListener('keydown', (e) => this._onKeyDown(e));
        inputRow.appendChild(this._input);

        panel.appendChild(inputRow);
        this.element.appendChild(panel);
        this._panel = panel;

        document.body.appendChild(this.element);

        this.applyTheme();
        document.addEventListener('csmodular:theme-changed', () => this.applyTheme());

        document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && (e.key === '`' || e.key === '~')) {
                const t = e.target;
                if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && t !== this._input) return;
                e.preventDefault();
                this.toggle();
            }
        });

        this._printBanner();
    }

    applyTheme() {
        const accent = '#0af';
        const alpha = (hex, a) => {
            let h = String(hex).replace('#', '');
            if (h.length === 3) h = h.split('').map(c => c + c).join('');
            const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
            return `rgba(${r},${g},${b},${a})`;
        };
        const el = this.element;
        el.style.setProperty('--dock-accent', accent);
        el.style.setProperty('--dock-accent-12', alpha(accent, 0.12));
        el.style.setProperty('--dock-accent-25', alpha(accent, 0.25));
        el.style.setProperty('--dock-accent-70', alpha(accent, 0.70));
    }

    // ============================================================
    //  OPEN / CLOSE
    // ============================================================
    toggle() { this.setOpen(!this._open); }
    setOpen(v) {
        this._open = !!v;
        this.element.classList.toggle('open', this._open);
        if (this._open) requestAnimationFrame(() => this._input?.focus());
        else this._input?.blur();
    }
    isOpen() { return this._open; }

    // ============================================================
    //  INPUT
    // ============================================================
    _onKeyDown(e) {
        // Ctrl+C — только для live (как было)
        if (e.key === 'c' && e.ctrlKey && this._live) {
            e.preventDefault();
            this.stopLive();
            return;
        }

        if (e.key === 'Enter') {
            e.preventDefault();
            const line = this._input.value.trim();
            this._input.value = '';
            if (!line) return;
            this._history.push(line);
            this._histIdx = this._history.length;
            this._run(line);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (this._histIdx > 0) {
                this._histIdx--;
                this._input.value = this._history[this._histIdx] || '';
            }
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (this._histIdx < this._history.length - 1) {
                this._histIdx++;
                this._input.value = this._history[this._histIdx] || '';
            } else {
                this._histIdx = this._history.length;
                this._input.value = '';
            }
        } else if (e.key === 'Tab') {
            e.preventDefault();
            this._autocomplete();
        } else if (e.key === 'Escape') {
            this.setOpen(false);
        }
    }

    async _run(line) {
        const sys = this.system;
        const verbose = sys._cmdVerbose !== false;

        // --- UI-only: очистка лога ---
        if (line === 'cls' || line === 'clear') {
            this._log.innerHTML = '';
            this._printBanner();
            return;
        }

        // --- UI-only: история ---
        if (line === 'history' || line === 'hist') {
            if (this._history.length === 0) {
                this._print(`<span class="ln-info">(no history)</span>`);
                return;
            }
            this._history.forEach((h, i) => {
                this._print(`  ${String(i).padStart(3)}  <span class="ln-cmd">${this._esc(h)}</span>`);
            });
            return;
        }

        // ⭐ подтверждение — до всего остального
        if (this._pendingConfirm) {
            const ans = line.toLowerCase();
            const pending = this._pendingConfirm;
            this._pendingConfirm = null;

            if (ans === 'no' || ans === 'n' || ans === 'cancel' || ans === 'отмена') {
                if (verbose) this._print(`<span class="ln-info">cancelled</span>`);
                return;
            }
            if (pending === 'new' &&
                (ans === 'new' || ans === 'y' || ans === 'yes' || ans === 'да')) {
                const res = await sys.commandBus.execute('new', {});
                if (verbose) {
                    this._print(res.ok
                        ? `<span class="ln-ok">✓ reset</span>`
                        : `<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
                }
                return;
            }

            if (pending === '!!' && (ans === '!!' || ans === 'y' || ans === 'yes' || ans === 'да')) {
                const res = await sys.commandBus.execute('!!', {});
                if (verbose) {
                    this._print(res.ok
                        ? `<span class="ln-ok">✓ removed ${res.result?.removed ?? 0}</span>`
                        : `<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
                }
                return;
            }
            if (verbose) this._print(`<span class="ln-info">cancelled (unknown reply)</span>`);
            return;
        }

        if (verbose) {
            this._print(`<span class="ln-prompt">&gt;</span> <span class="ln-cmd">${this._esc(line)}</span>`);
        }

        const { name, args, error } = this._parse(line);
        console.log('[run]', { name, args });
        if (error) {
            if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(error)}</span>`);
            return;
        }

        const bus = sys.commandBus;
        if (!bus) {
            if (verbose) this._print(`<span class="ln-err">✗ CommandBus not initialized</span>`);
            return;
        }

        if (name === 'live') {
            const res = await bus.execute('live', args);
            if (!res.ok) {
                if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
            }
            // CommandBus сам вызвал startLive/stopLive; никакого доп. вывода не надо
            return;
        }

        if (name === 'get') {
            const res = await bus.execute('get', args);
            if (!res.ok) { if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`); return; }
            this._printGet(res.result);
            return;
        }
        if (name === 'set') {
            const res = await bus.execute('set', args);
            if (verbose) {
                this._print(res.ok
                    ? `<span class="ln-ok">✓ ${this._esc(JSON.stringify(res.result))}</span>`
                    : `<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
            }
            return;
        }

        // 'new' — перехват для подтверждения (только при verbose)
        if (name === 'new') {
            if (verbose) {
                this._pendingConfirm = 'new';
                this._print(`<span class="ln-info">⚠ Are you sure? Type "new" again to confirm, or "no" to cancel.</span>`);
            } else {
                await bus.execute('new', {});
            }
            return;
        }

        if (name === '!!') {
            if (verbose) {
                this._pendingConfirm = '!!';
                this._print(`<span class="ln-info">⚠ Remove all unconnected modules? Type "!!" again to confirm, or "no" to cancel.</span>`);
            } else {
                await bus.execute('!!', {});
            }
            return;
        }

        // ⭐ verb — печатаем новый статус всегда
        if (name === 'verb') {
            const res = await bus.execute('verb', args);
            if (res.ok) {
                this._print(`<span class="ln-info">verbose: ${res.result?.verbose ? 'on' : 'off'}</span>`);
            } else {
                this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
            }
            return;
        }

        if (name === 'scope') {
            const res = await bus.execute('scope', args);
            if (!res.ok) {
                if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
                return;
            }
            this._printScope(res.result);
            return;
        }

        if (name === '%') {
            const res = await bus.execute('%', args);
            if (!res.ok) { if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`); return; }
            if (Array.isArray(res.result)) {
                for (const r of res.result) {
                    const midi = r.midi ? `cc=${r.midi.cc} ch=${r.midi.channel}` : '—';
                    this._print(`  ${String(r.paramId).padStart(3)}  <span class="ln-row">${midi}</span>`);
                }
            } else if (verbose) {
                this._print(`<span class="ln-ok">✓ ${this._esc(JSON.stringify(res.result))}</span>`);
            }
            return;
        }

        // ⭐ help
        if (name === 'help') {
            this._printHelp(bus);
            return;
        }

        // ⭐ lsmod — красивая таблица, печатаем всегда
        if (name === 'lsmod') {
            const res = await bus.execute('lsmod', args);
            if (!res.ok) {
                if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
                return;
            }
            this._printModules(res.result);
            return;
        }

        if (name === 'lsio') {
            const res = await bus.execute('lsio', args);
            if (!res.ok) {
                if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
                return;
            }
            this._printIo(res.result);
            return;
        }

        if (name === '/') {
            const res = await bus.execute('/', args);
            if (!res.ok) { if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`); return; }
            this._printFind(res.result);
            return;
        }

        if (name === '?' || name === '??') {
            const res = await bus.execute(name, args);
            if (!res.ok) {
                if (verbose) this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
                return;
            }
            this._printInspect(res.result, { raw: name === '??' });
            return;
        }
        if (!bus.has(name)) {
            if (verbose) {
                this._print(`<span class="ln-err">✗ unknown command: ${this._esc(name)}</span>`);
                this._print(`<span class="ln-info">  type "help" to list commands</span>`);
            }
            return;
        }

        const res = await bus.execute(name, args);

        if (!verbose) {
            // тихий режим: печатаем только осмысленные данные (объекты),
            // ошибки и успехи без данных — молчим
            if (res.ok && res.result && typeof res.result === 'object') {
                this._print(`<span class="ln-ok">${this._esc(JSON.stringify(res.result))}</span>`);
            }
            return;
        }

        if (res.ok) {
            if (res.result !== undefined && res.result !== null) {
                const val = typeof res.result === 'object'
                    ? JSON.stringify(res.result)
                    : String(res.result);
                this._print(`<span class="ln-ok">✓ ${this._esc(val)}</span>`);
            } else {
                this._print(`<span class="ln-ok">✓ ok</span>`);
            }
        } else {
            this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
        }
    }

    _printScope(result) {
        if (!result) { this._print(`<span class="ln-info">(no data)</span>`); return; }

        if (result.channels) {
            if (result.channels.length === 0) {
                this._print(`<span class="ln-info">(no scope channels)</span>`);
                return;
            }
            this._print(`<span class="ln-info">scope channels (${result.channels.length}):</span>`);
            for (const ch of result.channels) {
                const id = String(ch.from ?? '?').padStart(3);
                const name = String(ch.fromName || '?').padEnd(10);
                const jack = String(ch.jack ?? '?').padStart(2);
                this._print(`  <span class="ln-name">${this._esc(id)}</span>  ${this._esc(name)}  <span class="ln-args">out:${jack}</span>  <span class="ln-row">${this._esc(String(ch.cableId).slice(0,8))}</span>`);
            }
            return;
        }

        if (result.removed !== undefined) {
            this._print(`<span class="ln-ok">✓ removed ${result.removed} scope channel(s)</span>`);
            return;
        }

        if (result.already) {
            this._print(`<span class="ln-info">already on scope (cable ${this._esc(String(result.cableId).slice(0,8))})</span>`);
            return;
        }

        // add
        this._print(
            `<span class="ln-ok">✓ scope on </span>` +
            `<span class="ln-name">${this._esc(String(result.from))}</span>` +
            `<span class="ln-args">:${this._esc(String(result.jack ?? '?'))}</span>` +
            `  <span class="ln-row">cable ${this._esc(String(result.cableId).slice(0,8))} → table ${this._esc(String(result.table))}</span>`
        );
    }

    _printFind(result) {
        if (!result) { this._print(`<span class="ln-info">(no data)</span>`); return; }

        if (result.patch?.length) {
            this._print(`<span class="ln-info">in patch (${result.patch.length}):</span>`);
            this._printModules(result.patch);
        }

        if (result.libs?.length) {
            this._print(`<span class="ln-info">in libraries (${result.libs.length}):</span>`);
            const wName = Math.max(4, ...result.libs.map(m => m.name.length));
            const wLib  = Math.max(3, ...result.libs.map(m => String(m.library).length));
            for (const m of result.libs) {
                const name = m.name.padEnd(wName);
                const lib  = String(m.library).padEnd(wLib);
                const src  = m.source === 'user' ? '👤' : '📦';
                const cat  = m.category ? ` <span class="ln-args">(${this._esc(m.category)})</span>` : '';
                this._print(`  <span class="ln-name">${this._esc(name)}</span>  ${this._esc(lib)}  ${src}${cat}`);
            }
        }

        if (!result.patch?.length && !result.libs?.length) {
            this._print(`<span class="ln-info">(nothing found)</span>`);
        }
    }

    _printGet(info) {
        if (!info) { this._print(`<span class="ln-info">(no data)</span>`); return; }

        if (info.controls) {
            this._print(`<span class="ln-name">${this._esc(info.id)}</span>  ${this._esc(info.name || '')}`);
            for (const c of info.controls) {
                const midi = c.midi ? `cc=${c.midi.cc} ch=${c.midi.channel}` : '—';
                const range = (c.min !== undefined && c.max !== undefined) ? `[${c.min}..${c.max}]` : '';
                this._print(`  ${String(c.paramId).padStart(3)}  <span class="ln-args">${this._esc(c.type)}</span>  ${this._esc(c.label || '')}  = ${this._esc(String(c.value))}  ${range}  <span class="ln-row">${midi}</span>`);
            }
        } else {
            const range = (info.min !== undefined && info.max !== undefined) ? ` [${info.min}..${info.max}]` : '';
            this._print(`  ${info.id}:${info.paramId}  <span class="ln-args">${this._esc(info.type)}</span>  ${this._esc(info.label || '')}  = ${this._esc(String(info.value))}${range}`);
        }
    }

    _autocomplete() {
        const val = this._input.value;
        const bus = this.system.commandBus;
        if (!bus) return;

        // --- первое слово: имя команды ---
        if (!val || !val.includes(' ')) {
            const names = bus.list().map(c => c.name);
            const matches = names.filter(n => n.startsWith(val));
            if (matches.length === 1) {
                this._input.value = matches[0] + ' ';
            } else if (matches.length > 1) {
                this._print(`<span class="ln-info">${matches.map(m => this._esc(m)).join('  ')}</span>`);
            }
            return;
        }

        // --- аргументы: показываем схему ---
        const name = val.split(/\s+/)[0];
        const def = bus.commands.get(name);
        if (!def) {
            this._print(`<span class="ln-err">✗ unknown command: ${this._esc(name)}</span>`);
            return;
        }
        if (def.args) {
            this._print(`<span class="ln-info">${this._esc(name)} (${def.args.map(a => this._esc(a)).join(', ')})</span>`);
        } else {
            this._print(`<span class="ln-info">${this._esc(name)} — no arguments</span>`);
        }
    }

    _printInspect(info, opts = {}) {
        if (!info) { this._print(`<span class="ln-info">(no data)</span>`); return; }

        const head = `<span class="ln-name">${this._esc(info.type)}</span>` +
            `  <span class="ln-args">(${this._esc(info.displayName)})</span>` +
            `  <span class="ln-row">[${this._esc(info.library)}]</span>`;
        this._print(head);

        const statusColor = info.status === 'stable' ? '#6f6'
            : info.status === 'passable' ? '#8fdc6e'
            : info.status === 'broken' ? '#f66' : '#fa0';
        const gridH = info.gridHeight == null
            ? '<span class="ln-err">MISSING</span>'
            : String(info.gridHeight);
        this._print(
            `  status: <span style="color:${statusColor}">${this._esc(info.status)}</span>` +
            `  category: ${this._esc(info.category)}` +
            `  gridH: ${gridH}` +
            `  ${info.loaded ? '<span class="ln-ok">loaded</span>' : '<span class="ln-info">not loaded</span>'}`
        );

        const printJacks = (label, arr) => {
            this._print(`  <span class="ln-info">${label}:</span>${arr.length ? '' : ' (none)'}`);
            for (const j of arr) {
                const idx = String(j.connectorIndex ?? '?').padStart(2);
                const alias = j.alias ? `<span class="ln-name">${this._esc(j.alias)}</span>` : '<span class="ln-args">—</span>';
                const def = j.isDefault ? '<span class="ln-ok">[default]</span>' : '';
                const lbl = j.label ? `<span class="ln-row">${this._esc(j.label)}</span>` : '';
                this._print(`    ${idx}  ${alias}  <span class="ln-args">(${this._esc(j.type)})</span>  ${lbl} ${def}`);
            }
        };
        printJacks('inputs', info.inputs || []);
        printJacks('outputs', info.outputs || []);

        if (info.paramIds?.length) {
            this._print(`  params: ${info.paramIds.length} (ids: ${info.paramIds.join(', ')})`);
        } else {
            this._print(`  params: (none)`);
        }
        this._print(`  csound: <span class="ln-args">${this._esc(info.csoundType)}.txt</span>`);

        if (opts.raw && info.definition) {
            this._print(`<span class="ln-args">${this._esc(JSON.stringify(info.definition, null, 2))}</span>`);
        }
    }

    _printHelp(bus) {
        const list = bus.list().slice();
        // виртуальная команда 'new' уже есть в bus — не дублируем.
        // Но если бы её не было — вот как добавить:
        const width = Math.max(...list.map(c => c.name.length));
        for (const c of list) {
            const pad = ' '.repeat(width - c.name.length + 2);
            const args = c.args ? `<span class="ln-args"> (${c.args.join(', ')})</span>` : '';
            this._print(`<span class="ln-name">  ${this._esc(c.name)}</span>${pad}<span class="ln-row">${this._esc(c.description || '')}</span>${args}`);
        }
        // UI-only
        this._print(`<span class="ln-info">── UI ──</span>`);
        this._print(`<span class="ln-name">  cls</span>      <span class="ln-row">Clear terminal log</span>`);
        this._print(`<span class="ln-name">  history</span>  <span class="ln-row">Show command history</span>`);
    }

    _printProbe(info) {
        if (!info) { this._print(`<span class="ln-info">(no data)</span>`); return; }

        const head = `<span class="ln-name">${this._esc(info.type)}</span>` +
            `  <span class="ln-args">(${this._esc(info.displayName)})</span>` +
            `  <span class="ln-row">[${this._esc(info.library)}]</span>`;
        this._print(head);

        const statusColor = info.status === 'stable' ? '#6f6'
            : info.status === 'passable' ? '#8fdc6e'
            : info.status === 'broken' ? '#f66' : '#fa0';
        this._print(
            `  status: <span style="color:${statusColor}">${this._esc(info.status)}</span>` +
            `  category: ${this._esc(info.category)}` +
            `  gridH: ${info.gridHeight}` +
            `  ${info.loaded ? '<span class="ln-ok">loaded</span>' : '<span class="ln-info">not loaded</span>'}`
        );

        const printJacks = (label, arr) => {
            this._print(`  <span class="ln-info">${label}:</span>${arr.length ? '' : ' (none)'}`);
            for (const j of arr) {
                const idx = String(j.connectorIndex ?? '?').padStart(2);
                const alias = j.alias ? `<span class="ln-name">${this._esc(j.alias)}</span>` : '<span class="ln-args">—</span>';
                const def = j.isDefault ? '<span class="ln-ok">[default]</span>' : '';
                const lbl = j.label ? `<span class="ln-row">${this._esc(j.label)}</span>` : '';
                this._print(`    ${idx}  ${alias}  <span class="ln-args">(${this._esc(j.type)})</span>  ${lbl} ${def}`);
            }
        };
        printJacks('inputs', info.inputs || []);
        printJacks('outputs', info.outputs || []);

        if (info.paramIds?.length) {
            this._print(`  params: ${info.paramIds.length} (ids: ${info.paramIds.join(', ')})`);
        } else {
            this._print(`  params: (none)`);
        }

        this._print(`  csound: <span class="ln-args">${this._esc(info.csoundType)}.txt</span>`);
    }

    _printModules(arr) {
        if (!Array.isArray(arr) || arr.length === 0) {
            this._print(`<span class="ln-info">(no modules)</span>`);
            return;
        }
        const wId   = Math.max(2, ...arr.map(m => String(m.id).length));
        const wName = Math.max(4, ...arr.map(m => String(m.name).length));
        const wLyr  = Math.max(5, ...arr.map(m => String(m.layer).length));
        for (const m of arr) {
            const id   = String(m.id).padStart(wId);
            const name = String(m.name).padEnd(wName);
            const lyr  = String(m.layer).padEnd(wLyr);
            this._print(`  <span class="ln-name">${this._esc(id)}</span>  ${this._esc(name)}  <span class="ln-args">${this._esc(lyr)}</span>  @ (${m.x}, ${m.y})`);
        }
    }

    _printIo(info) {
        if (!info) { this._print(`<span class="ln-info">(no data)</span>`); return; }

        this._print(
            `<span class="ln-name">${this._esc(info.id)}</span>  ` +
            `${this._esc(info.name)}  ` +
            `<span class="ln-args">${this._esc(info.layer)}</span>  @ (${info.x}, ${info.y})`
        );

        const printSide = (label, arr) => {
            this._print(`  <span class="ln-info">${label}:</span>`);
            if (!arr.length) {
                this._print(`    <span class="ln-info">(none)</span>`);
                return;
            }
            for (const j of arr) {
                const idx = String(j.connectorIndex ?? '?').padStart(2);
                const alias = j.alias ? `<span class="ln-name">${this._esc(j.alias)}</span>` : `<span class="ln-args">—</span>`;
                const def = j.isDefault ? `<span class="ln-ok">[default]</span>` : '';
                const lbl = j.label ? `<span class="ln-row">${this._esc(j.label)}</span>` : '';
                this._print(`    ${idx}  ${alias}  <span class="ln-args">(${this._esc(j.type)})</span>  ${lbl} ${def}`);
            }
        };

        printSide('inputs', info.inputs || []);
        printSide('outputs', info.outputs || []);
    }


    // ============================================================
    //  PARSE
    // ============================================================
    _parse(line) {
        console.log('[parse IN]', JSON.stringify(line));
        // normalize prefixed commands: prefix may or may not have a space after it.
        // `(?=\S)` and `(?!\S)` handle both "?lfo" and "?" / "!!" / "!14".
        const normalized = line
            .replace(/^\+(?=\S)/, '+ ')
            .replace(/^\?\?(?=\S)/, '?? ')
            .replace(/^\?(?!\?)(?=\S)/, '? ')
            .replace(/^\/(?=\S)/, '/ ')
            .replace(/^!!(?=\S)/, '!! ')
            .replace(/^!(?!!)(?=\S)/, '! ')
            .replace(/^@(?=\S)/, '@ ')
            .replace(/^%(?=\S)/, '% ');
        console.log('[parse NORM]', JSON.stringify(normalized));
        const tokens = normalized.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
        if (tokens.length === 0) return { error: 'empty line' };

        const name = tokens[0];
        const args = {};

        for (let i = 1; i < tokens.length; i++) {
            const tok = tokens[i];
            const eq = tok.indexOf('=');
            if (eq === -1) {
                args[i - 1] = this._coerceJack(tok);
                continue;
            }
            const k = tok.slice(0, eq);
            const v = tok.slice(eq + 1).replace(/^"|"$/g, '');
            args[k] = this._coerce(v);
        }
        return { name, args };
    }

    /**
     * "2:out" → { module: "2", jack: "out" }
     * "14:0"  → { module: "14", jack: "0" }
     * "14"    → 14 (обычное число — для mv/rm/lsio)
     * "foo"   → "foo"
     */

    _coerceJack(tok) {
        // "2:out" → { module: "2", jack: "out" }
        const m = /^(\d+):([A-Za-z_][\w-]*|\d+)$/.exec(tok);
        if (m) return { module: m[1], jack: m[2] };
        // "-6db" → { db: -6 }
        const dm = /^(-?\d+(?:\.\d+)?)db$/i.exec(tok);
        if (dm) return { db: parseFloat(dm[1]) };
        return this._coerce(tok);
    }

    _coerce(v) {
        if (v === 'true')  return true;
        if (v === 'false') return false;
        if (v === 'null')  return null;
        if (/^-?\d+$/.test(v))       return parseInt(v, 10);
        if (/^-?\d+\.\d+$/.test(v))  return parseFloat(v);
        return v;
    }

    // ============================================================
    //  LOG
    // ============================================================
    _printBanner() {
        this._print(`<span class="ln-info">PANELS Modular terminal — type "help" for commands.</span>`);
    }

    _print(html, cls = '') {
        const ln = document.createElement('div');
        if (cls) ln.className = cls;
        ln.innerHTML = html;
        this._log.appendChild(ln);

        const lives = this._log.querySelectorAll('.ln-live');
        if (lives.length > 50) lives[0].remove();

        this._log.scrollTop = this._log.scrollHeight;
    }

    _esc(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    startLive(panel, controls) {
        this.stopLive();
        this._live = {
            panel,
            controls,
            prev: new Map(),
            first: true,
            interval: setInterval(() => this._tickLive(), 120),
        };
        this._print(`<span class="ln-info">▶ live ${this._esc(String(panel.jsonId))} (${controls.length} controls) — "live off" to stop</span>`);
        this._tickLive();
    }

    stopLive() {
        if (!this._live) return { stopped: false };
        clearInterval(this._live.interval);
        const id = this._live.panel.jsonId;
        this._live = null;
        this._print(`<span class="ln-info">■ live ${this._esc(String(id))} stopped</span>`);
        return { stopped: true };
    }

    _tickLive() {
        if (!this._live) return;
        const { controls, prev, first, panel } = this._live;

        for (const c of controls) {
            const v = typeof c.getValue === 'function'
                ? c.getValue()
                : (c.value ?? c.selectedIndex ?? null);
            const key = c.parameterId ?? c.id;
            if (first || prev.get(key) !== v) {
                const label = c.label || c.text || '';
                const type = c.constructor?.name || '?';
                this._print(
                    `<span class="ln-args">[${this._esc(String(panel.jsonId))}:${this._esc(String(key))}]</span> ` +
                    `<span class="ln-name">${this._esc(type)}</span> ${this._esc(label)} = ` +
                    `<span class="ln-ok">${this._esc(String(v))}</span>`,
                    'ln-live'
                );
                prev.set(key, v);
            }
        }
        this._live.first = false;
    }

    show() { this.element.style.display = 'flex'; }
    hide() { this.element.style.display = 'none'; }
}