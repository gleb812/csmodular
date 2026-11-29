// editor/ui/Toolbar.js
//
// Верхняя панель инструментов.
// Кнопки: New / Load / Save + пресеты layout.
//
// API:
//   const tb = new Toolbar({ app, layout });
//   layout.mount('toolbar', tb.element);

import { saveModule } from '../saveService.js';
import { getStatusMeta } from '../../src/api/moduleStatusStore.js';

export class Toolbar {
    constructor(opts = {}) {
        this.app = opts.app;
        this.layout = opts.layout;

        this._build();
    }

    _build() {
        this.element = document.createElement('div');
        this.element.id = 'editor-toolbar';
        this.element.style.cssText = `
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 12px;
            height: 100%;
            box-sizing: border-box;
            background: #1e1e1e;
            user-select: none;
        `;

        const title = document.createElement('div');
        title.style.cssText = `
            color: #0af;
            font-weight: bold;
            font-size: 12px;
            margin-right: 12px;
            letter-spacing: 0.5px;
        `;
        title.textContent = '📐 Module Editor';
        this.element.appendChild(title);

        this.element.appendChild(this._btn('🆕 New', () => this._onNew()));
        this.element.appendChild(this._btn('📂 Load', () => this._onLoad()));
        this.element.appendChild(this._btn('💾 Save', () => this._onSave(), 'primary'));

        this.element.appendChild(this._divider());

        this.element.appendChild(this._btn('⬇ Export', () => this._onExport(), 'default',
            'Download .js + .txt (for release / sharing)'));
        this.element.appendChild(this._btn('⬆ Import', () => this._onImport(), 'default',
            'Import .js + .txt into user library'));

        const layoutLabel = document.createElement('span');
        layoutLabel.style.cssText = 'color: #666; font-size: 10px; margin-right: 4px;';
        layoutLabel.textContent = 'Layout:';
        this.element.appendChild(layoutLabel);

        this.element.appendChild(this._btn('Default', () => this.layout.setPreset('default')));
        this.element.appendChild(this._btn('Code', () => this.layout.setPreset('code-focus')));
        this.element.appendChild(this._btn('Canvas', () => this.layout.setPreset('canvas-focus')));
    }

    _btn(text, onClick, variant = 'default') {
        const b = document.createElement('button');
        b.textContent = text;
        const base = `
            padding: 5px 12px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 11px;
            font-family: Arial, sans-serif;
            transition: all 0.15s;
            border: 1px solid #444;
            background: #2a2a2a;
            color: #ccc;
        `;
        const primary = `
            background: linear-gradient(to bottom, #0a5, #083);
            border-color: #0a5;
            color: #fff;
            font-weight: bold;
        `;
        b.style.cssText = base + (variant === 'primary' ? primary : '');
        b.onmouseenter = () => { if (variant !== 'primary') b.style.background = '#333'; };
        b.onmouseleave = () => { if (variant !== 'primary') b.style.background = '#2a2a2a'; };
        b.onclick = onClick;
        return b;
    }

    _divider() {
        const d = document.createElement('div');
        d.style.cssText = `
            width: 1px;
            height: 20px;
            background: #333;
            margin: 0 6px;
        `;
        return d;
    }

    // ─────────────────────────── ACTIONS ────────────────────────────

    async _onImport() {
        const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
        let jsCode = null;
        let dspCode = null;
        let moduleName = null;

        try {
            if (isTauri) {
                const { open } = await import('@tauri-apps/plugin-dialog');
                const { readTextFile } = await import('@tauri-apps/plugin-fs');
                const { dirname, basename, join } = await import('@tauri-apps/api/path');

                const selected = await open({
                    multiple: false,
                    filters: [{ name: 'Module JS', extensions: ['js'] }],
                });

                if (!selected) return; // User cancelled selection

                jsCode = await readTextFile(selected);
                moduleName = await basename(selected, '.js');

                // Check for adjacent .txt file in the same directory
                const dir = await dirname(selected);
                const txtPath = await join(dir, `${moduleName}.txt`);
                try {
                    dspCode = await readTextFile(txtPath);
                    console.log(`✅ Found adjacent .txt file: ${moduleName}.txt`);
                    console.log(`📄 DSP code length: ${dspCode.length} chars`);
                } catch (e) {
                    console.log(`ℹ️ Adjacent .txt file not found, importing JS panel only`);
                }
            } else {
                // Web environment: multiple file selection since browser cannot read by path
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = '.js,.txt';
                input.multiple = true;
                input.style.display = 'none';

                const files = await new Promise(resolve => {
                    input.onchange = (e) => resolve(Array.from(e.target.files));
                    document.body.appendChild(input);
                    input.click();
                    setTimeout(() => document.body.removeChild(input), 0);
                });

                if (files.length === 0) return;

                const jsFile = files.find(f => f.name.toLowerCase().endsWith('.js'));
                if (!jsFile) {
                    this.app.uiManager.showNotification('❌ Please select a .js file');
                    return;
                }

                jsCode = await jsFile.text();
                moduleName = jsFile.name.replace(/\.js$/i, '');

                // Look for corresponding .txt file among selected files
                const expectedTxtName = `${moduleName}.txt`;
                const txtFile = files.find(f => f.name.toLowerCase() === expectedTxtName.toLowerCase());
                
                if (txtFile) {
                    dspCode = await txtFile.text();
                    console.log(`✅ Found corresponding .txt file: ${txtFile.name}`);
                    console.log(`📄 DSP code length: ${dspCode.length} chars`);
                } else {
                    console.log(`ℹ️ .txt file not selected or not found, importing JS panel only`);
                }
            }

            // ── VALIDATION ──
            const { looksLikeHtml, parseModuleDefinition } = await import('../../src/api/libraryStore.js');

            if (looksLikeHtml(jsCode)) {
                this.app.uiManager.showNotification('❌ Error: File is not valid JS (possibly a Vite HTML fallback)');
                return;
            }

            const moduleDef = parseModuleDefinition(jsCode);
            if (!moduleDef) {
                this.app.uiManager.showNotification('❌ Error: Module definition not found (export const ... = {...})');
                return;
            }

            console.log(`📦 Module parsed: ${moduleDef.type || moduleDef.displayName}`);
            console.log(`📄 DSP code to restore:`, dspCode ? `${dspCode.length} chars` : 'null');

            // ── SAVE AND LOAD ──
            const { sanitizeName } = await import('../saveService.js');
            const safeName = sanitizeName(moduleName || 'ImportedModule');

            const { libraryStore } = await import('../../src/api/index.js');
            const ok = await libraryStore.saveModule('user', safeName, jsCode, dspCode);

            if (ok) {
                this.app.uiManager.showNotification(`✅ Module "${safeName}" successfully imported to user library`);
                // Immediately open it in the editor
                this.app.restoreModuleFromData(moduleDef, dspCode);
                this.app._sourceLibrary = 'user';
            } else {
                this.app.uiManager.showNotification('❌ Failed to save the imported module');
            }

        } catch (err) {
            console.error('Import failed:', err);
            this.app.uiManager.showNotification(`❌ Import error: ${err.message}`);
        }
    }

    async _onExport() {
        if (!this.app.module) return;

        const { generateModuleFiles } = await import('../saveService.js');

        let jsCode, dspCode, name;
        try {
            ({ jsCode, dspCode, name } = await generateModuleFiles(this.app));
        } catch (e) {
            this.app.uiManager.showNotification(`❌ Export failed: ${e.message}`);
            return;
        }

        const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

        if (isTauri) {
            const { save } = await import('@tauri-apps/plugin-dialog');
            const { writeTextFile } = await import('@tauri-apps/plugin-fs');

            const jsPath = await save({
                defaultPath: `${name}.js`,
                filters: [{ name: 'JavaScript', extensions: ['js'] }],
            });
            if (!jsPath) return;
            await writeTextFile(jsPath, jsCode);

            const txtPath = await save({
                defaultPath: `${name}.txt`,
                filters: [{ name: 'Text', extensions: ['txt'] }],
            });
            if (txtPath) await writeTextFile(txtPath, dspCode || '');

            this.app.uiManager.showNotification(`⬇ Exported ${name}.js + ${name}.txt`);
        } else {
            this._download(`${name}.js`, jsCode, 'application/javascript');

            setTimeout(() => {
                this._download(`${name}.txt`, dspCode || '', 'text/plain');
            }, 300);
            this.app.uiManager.showNotification(`⬇ Exported ${name}.js + ${name}.txt`);
        }
    }

    _download(filename, content, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }


    _onNew() {
        if (!confirm('Clear current module?')) return;
        this.app.clearModule({ title: 'NewModule', resetColor: true });
        this.app.uiManager.showNotification('🆕 New module');
    }

    async _onLoad() {
        const { LoadDialog } = await import('./LoadDialog.js');
        const dialog = new LoadDialog({ app: this.app });
        await dialog.show();
    }

    async _loadModuleFrom(lib, name) {
        const { libraryStore } = await import('../../src/api/index.js');
        try {
            const data = await libraryStore.loadModule(lib, name);
            if (!data) throw new Error(`Module "${lib}/${name}" not found`);

            this.app.restoreModuleFromData(data.description, data.dspCode);
            this.app._sourceLibrary = lib;
            this.app.uiManager.showNotification(`📂 Loaded "${name}" from ${lib}`);
        } catch (e) {
            console.error('[Toolbar] loadModule error:', e);
            this.app.uiManager.showNotification(`❌ ${e.message}`);
        }
    }

    async _onSave() {
        const { SaveDialog } = await import('./SaveDialog.js');
        const dialog = new SaveDialog({ app: this.app });
        await dialog.show();
    }
}