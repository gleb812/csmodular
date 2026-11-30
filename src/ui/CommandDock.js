// src/ui/CommandDock.js
//
// Правый выдвижной слайдер с терминалом.
//
// Свёрнут: вертикальный "корешок" (28px) с логотипом, прижат к правому краю.
// Развёрнут: панель 360px с логом + строкой ввода.
//
// Панель висит над #lower-bar (bottom: 40px), чтобы не перекрывать его.
// Все команды исполняются через system.commandBus.execute(name, args).

export class CommandDock {
    constructor(system) {
        this.system = system;
        this.element = null;
        this._open = false;
        this._log = null;
        this._input = null;
        this._history = [];
        this._histIdx = -1;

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
    bottom: 40px;              /* над #lower-bar (он ~28px + margin 8) */
    display: flex;
    align-items: stretch;
    z-index: 14500;
    font-family: 'JetBrains Mono', 'Consolas', monospace;
    font-size: 11px;
    color: #ddd;
    user-select: none;
    transition: transform 0.22s ease;
    pointer-events: none;      /* клики только по внутренним элементам */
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

/* --- Панель --- */
#command-dock .dock-panel {
    width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    background: rgba(12,12,16,0.92);
    border: 1px solid var(--dock-accent-25, rgba(0,170,255,0.25));
    border-right: none;
    border-radius: 8px 0 0 8px;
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

        // --- корешок ---
        const tab = document.createElement('div');
        tab.className = 'dock-tab';
        tab.title = 'Command terminal (Ctrl+`)';
        tab.addEventListener('click', () => this.toggle());

        const logo = document.createElement('span');
        logo.className = 'dock-tab__logo';
        logo.textContent = 'CSP';     // ← сюда потом логотип
        tab.appendChild(logo);

        const hint = document.createElement('span');
        hint.className = 'dock-tab__hint';
        hint.textContent = 'TERM';
        tab.appendChild(hint);

        this.element.appendChild(tab);
        this._tab = tab;

        // --- панель ---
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
        prompt.textContent = 'csp>';
        inputRow.appendChild(prompt);

        this._input = document.createElement('input');
        this._input.className = 'dock-input';
        this._input.type = 'text';
        this._input.spellcheck = false;
        this._input.autocomplete = 'off';
        this._input.placeholder = 'help  |  play  |  stop  |  main.state';
        this._input.addEventListener('keydown', (e) => this._onKeyDown(e));
        inputRow.appendChild(this._input);

        panel.appendChild(inputRow);
        this.element.appendChild(panel);
        this._panel = panel;

        document.body.appendChild(this.element);

        this.applyTheme();
        document.addEventListener('csmodular:theme-changed', () => this.applyTheme());

        // горячая клавиша Ctrl+`
        document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && (e.key === '`' || e.key === '~')) {
                const t = e.target;
                if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) {
                    if (t !== this._input) return;
                }
                e.preventDefault();
                this.toggle();
            }
        });

        this._printBanner();
    }

    applyTheme() {
        const sys = this.system;
        const theme = sys?.theme?.getCurrent?.() ?? null;
        let accent = '#0af';
        try {
            const t = sys?.constructor && sys.themeStore ? null : null; // placeholder
        } catch {}
        // Пробуем через глобальный currentTheme (как в main.js)
        try {
            // themeStore импортировать здесь не хочется — попробуем через событие
        } catch {}
        const el = this.element;
        const alpha = (hex, a) => {
            let h = String(hex).replace('#', '');
            if (h.length === 3) h = h.split('').map(c => c + c).join('');
            const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
            return `rgba(${r},${g},${b},${a})`;
        };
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
        if (this._open) {
            requestAnimationFrame(() => this._input?.focus());
        } else {
            this._input?.blur();
        }
    }
    isOpen() { return this._open; }

    // ============================================================
    //  INPUT
    // ============================================================
    _onKeyDown(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            const line = this._input.value.trim();
            this._input.value = '';
            if (!line) return;
            this._history.push(line);
            this._histIdx = this._history.length;
            this._run(line);
        } else if (e.key === 'ArrowUp') {
            if (this._histIdx > 0) {
                this._histIdx--;
                this._input.value = this._history[this._histIdx] || '';
            }
            e.preventDefault();
        } else if (e.key === 'ArrowDown') {
            if (this._histIdx < this._history.length - 1) {
                this._histIdx++;
                this._input.value = this._history[this._histIdx] || '';
            } else {
                this._histIdx = this._history.length;
                this._input.value = '';
            }
            e.preventDefault();
        } else if (e.key === 'Escape') {
            this.setOpen(false);
        }
    }

    async _run(line) {
        this._print(`<span class="ln-prompt">csp&gt;</span> <span class="ln-cmd">${this._esc(line)}</span>`);

        const { name, args, error } = this._parse(line);
        if (error) { this._print(`<span class="ln-err">✗ ${this._esc(error)}</span>`); return; }

        const bus = this.system?.commandBus;
        if (!bus) { this._print(`<span class="ln-err">✗ CommandBus not initialized</span>`); return; }

        if (!bus.has(name)) {
            this._print(`<span class="ln-err">✗ unknown command: ${this._esc(name)}</span>`);
            this._print(`<span class="ln-info">  type "help" to list commands</span>`);
            return;
        }

        // Спец-обработка help/list — печатаем красиво
        if (name === 'help' || name === 'list') {
            const list = bus.list();
            const names = list.map(c => c.name).join('  ');
            const width = Math.max(...list.map(c => c.name.length));
            for (const c of list) {
                const pad = ' '.repeat(width - c.name.length);
                const args = c.args ? `<span class="ln-args"> (${c.args.join(', ')})</span>` : '';
                this._print(`<span class="ln-name">  ${c.name}</span>${pad}  <span class="ln-row">${this._esc(c.description || '')}</span>${args}`);
            }
            return;
        }

        const res = await bus.execute(name, args);
        if (res.ok) {
            if (res.result !== undefined && res.result !== null) {
                const val = typeof res.result === 'object'
                    ? JSON.stringify(res.result, null, 0)
                    : String(res.result);
                this._print(`<span class="ln-ok">✓ ${this._esc(val)}</span>`);
            } else {
                this._print(`<span class="ln-ok">✓ ok</span>`);
            }
        } else {
            this._print(`<span class="ln-err">✗ ${this._esc(res.error || 'failed')}</span>`);
        }
    }

    // name k=v k=v  — простой парсер
    _parse(line) {
        const tokens = line.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
        if (tokens.length === 0) return { error: 'empty line' };

        const name = tokens[0];
        const args = {};

        for (let i = 1; i < tokens.length; i++) {
            const tok = tokens[i];
            const eq = tok.indexOf('=');
            if (eq === -1) {
                // позиционный аргумент — кладём в args[i-1]
                args[i - 1] = this._coerce(tok);
                continue;
            }
            const k = tok.slice(0, eq);
            const v = tok.slice(eq + 1).replace(/^"|"$/g, '');
            args[k] = this._coerce(v);
        }
        return { name, args };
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
        this._print(`<span class="ln-info">CsModular terminal — type "help" for commands.</span>`);
        this._print(`<span class="ln-info">Commands: OSC / HTTP / terminal share one registry.</span>`);
    }

    _print(html) {
        const ln = document.createElement('div');
        ln.innerHTML = html;
        this._log.appendChild(ln);
        this._log.scrollTop = this._log.scrollHeight;
    }

    _esc(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    show() { this.element.style.display = 'flex'; }
    hide() { this.element.style.display = 'none'; }
}