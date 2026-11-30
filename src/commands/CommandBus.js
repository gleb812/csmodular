// src/commands/CommandBus.js
//
// Единый реестр команд. Источник правды для всех транспортов:
//   OSC (csp-cmd), HTTP (/csp/...), CommandDock, будущие кнопки.
//
// Формат команд — плоский, короткий:
//   play, stop, reset
//   + <name> [x y]      / add <name> [x y]
//   mv <id> <x> <y>
//   rm <id>
//   lsmod
//   help / list
//   midi.send  status=… data1=… data2=…
//   osc.send   address=… args=…
//
// Имена модулей — регистронезависимы: LFO = lfo = Lfo.

import { BASE_STEP_X, BASE_STEP_Y, PANEL_GRID_WIDTH } from '../constants.js';

export class CommandBus {
    constructor(system) {
        this.system = system;
        this.commands = new Map();
        this._registerDefaults();
    }

    register(name, def) {
        if (!name || typeof def?.handler !== 'function') {
            throw new Error(`CommandBus.register: bad command "${name}"`);
        }
        this.commands.set(name, {
            description: def.description || '',
            args: def.args || null,
            handler: def.handler,
        });
        return this;
    }

    has(name) { return this.commands.has(name); }

    list() {
        return [...this.commands.entries()]
            .map(([name, def]) => ({
                name,
                description: def.description,
                args: def.args,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    async execute(name, args = {}) {
        const def = this.commands.get(name);
        if (!def) return { ok: false, error: `unknown command: ${name}` };
        try {
            const result = await def.handler(args, this.system);
            return { ok: true, result };
        } catch (e) {
            console.error(`[CommandBus] ${name} failed:`, e);
            return { ok: false, error: e?.message || String(e) };
        }
    }

    // ============================================================
    //  Модули: поиск типа регистронезависимо
    // ============================================================
    _resolveModuleType(name) {
        if (!name) return null;
        const sys = this.system;
        const reg = sys?.moduleFactory?.moduleRegistry || {};
        const q = String(name);

        // 1. точное совпадение
        if (reg[q]) return q;

        // 2. case-insensitive по ключу реестра
        const ql = q.toLowerCase();
        for (const key of Object.keys(reg)) {
            if (key.toLowerCase() === ql) return key;
        }

        // 3. по displayName без пробелов/капсов
        const norm = (s) => String(s || '').toLowerCase().replace(/[\s_-]/g, '');
        const qn = norm(q);
        for (const key of Object.keys(reg)) {
            const def = reg[key];
            if (norm(key) === qn) return key;
            if (def?.displayName && norm(def.displayName) === qn) return key;
        }

        // 4. по суффиксу/префиксу (например, "lfo" → "LFO", "LFO2")
        //    — не делаем: слишком легко получить не тот модуль.
        return null;
    }

    /**
     * Найти модуль по ID (jsonId, строкой или числом).
     * Возвращает Panel или null.
     */
    _findModuleById(id) {
        if (id === undefined || id === null) return null;
        const sys = this.system;
        const needle = String(id);
        return (sys.components || []).find(
            c => String(c.jsonId) === needle,
        ) || null;
    }

    /**
     * Центр экрана в grid-координатах (снапнутый).
     */
    _screenCenterGrid() {
        const sys = this.system;
        const w = window.innerWidth;
        const h = window.innerHeight;
        const worldX = (w / 2 - sys.offsetX) / sys.scale;
        const worldY = (h / 2 - sys.offsetY) / sys.scale;
        const snapped = sys.grid.snapToGrid(worldX, worldY);
        return snapped;   // { gridX, gridY }
    }

    // ============================================================
    //  Defaults
    // ============================================================
    _registerDefaults() {
        const self = this;

        // ---------- transport ----------
        this.register('play', {
            description: 'Start Csound',
            handler: (a, sys) => sys.csoundEngine?.init?.(),
        });
        this.register('stop', {
            description: 'Stop Csound',
            handler: (a, sys) => sys.csoundEngine?.stop?.(),
        });
        this.register('reset', {
            description: 'Reset patch (remove all modules, cables, stickers)',
            handler: (a, sys) => sys.resetEverything(),
        });

        // ---------- add module ----------
        // Поддерживаем три формы вызова:
        //   + LFO              — свободное место от центра экрана
        //   + LFO 3 6          — в указанные grid-координаты
        //   add LFO [x y]      — то же (алиас)
        //   module.add type=LFO layer=fx  — OSC/HTTP (structured)
        const addHandler = (a, sys) => self._cmdAddModule(a, sys);

        this.register('+', {
            description: 'Add module: + NAME [X Y]',
            args: ['name', 'x', 'y'],
            handler: addHandler,
        });
        this.register('add', {
            description: 'Alias → +',
            args: ['name', 'x', 'y'],
            handler: addHandler,
        });
        this.register('module.add', {
            description: 'Structured add (OSC/HTTP): args {type, layer?, x?, y?}',
            handler: addHandler,
        });

        // ---------- move module ----------
        const mvHandler = (a, sys) => self._cmdMoveModule(a, sys);
        this.register('mv', {
            description: 'Move module: mv ID X Y',
            args: ['id', 'x', 'y'],
            handler: mvHandler,
        });
        this.register('module.move', {
            description: 'Structured move: args {id, x, y}',
            handler: mvHandler,
        });

        // ---------- remove module ----------
        const rmHandler = (a, sys) => self._cmdRemoveModule(a, sys);
        this.register('rm', {
            description: 'Remove module: rm ID',
            args: ['id'],
            handler: rmHandler,
        });
        this.register('module.remove', {
            description: 'Structured remove: args {id}',
            handler: rmHandler,
        });

        // ---------- list modules ----------
        this.register('lsmod', {
            description: 'List modules: [id] name (layer) @ (x,y)',
            handler: (a, sys) => self._cmdListModules(sys),
        });

        // ---------- midi / osc ----------
        this.register('midi.send', {
            description: 'Send MIDI {status, data1, data2}',
            handler: (a, sys) => sys.midiManager?.send(a.status | 0, a.data1 | 0, a.data2 | 0),
        });
        this.register('osc.send', {
            description: 'Send OSC {address, args[]}',
            handler: (a, sys) => sys.oscManager?.send(a.address, a.args || []),
        });

        // ---------- save / load ----------
        this.register('save', {
            description: 'Save patch (save [filename])',
            args: ['filename'],
            handler: (a, sys) => sys.savePatch(a?.filename),
        });
        this.register('load', {
            description: 'Load patch from file',
            handler: (a, sys) => sys.loadJsonPatch(),
        });

        // ---------- state / help ----------
        this.register('state', {
            description: 'System state summary',
            handler: (a, sys) => ({
                patch: sys.currentPatchFilename || null,
                modules: (sys.components || []).filter(c => c.constructor?.name === 'Panel').length,
                cables: sys.patchManager?.cables?.length || 0,
                csound: sys.csoundEngine?.state || 'idle',
                bpm: sys.getBPM?.() ?? 120,
                locked: !!sys.locked,
            }),
        });
        this.register('help', {
            description: 'List all commands',
            handler: () => self.list(),
        });
        this.register('list', {
            description: 'Same as help',
            handler: () => self.list(),
        });
    }

    // ============================================================
    //  Handlers
    // ============================================================

    async _cmdAddModule(a, sys) {
        if (sys.locked) throw new Error('patch is locked');

        const rawType = a?.type ?? a?.name ?? a?.[0];
        if (!rawType) throw new Error('module name required (e.g. "+ lfo")');

        const type = this._resolveModuleType(rawType);
        if (!type) {
            throw new Error(`module not found: "${rawType}" (try loading it first)`);
        }

        // Разбираем координаты
        let x = a?.x ?? a?.[1];
        let y = a?.y ?? a?.[2];
        x = (x === undefined || x === '' || x === null) ? null : Number(x);
        y = (y === undefined || y === '' || y === null) ? null : Number(y);

        // Явные координаты — сразу в addNewModuleAtPosition
        if (Number.isFinite(x) && Number.isFinite(y)) {
            const layer = a?.layer || 'voice';
            const panel = await sys.addNewModuleAtPosition(type, layer, x, y);
            if (!panel) throw new Error('addNewModuleAtPosition returned null (occupied?)');
            return {
                ok: true,
                id: panel.jsonId,
                type,
                layer,
                gridX: panel.gridX,
                gridY: panel.gridY,
            };
        }

        // Без координат — «свободное поле от центра экрана»
        const center = this._screenCenterGrid();
        const layer = a?.layer || 'voice';

        // addNewModule уже вызывает findFreeSpace и снап.
        // Но его "центр" — это переданная точка. Передаём снапнутый центр.
        const panel = await sys.addNewModuleAtPosition(type, layer, center.gridX, center.gridY);
        if (!panel) throw new Error('no free space for module');
        return {
            ok: true,
            id: panel.jsonId,
            type,
            layer,
            gridX: panel.gridX,
            gridY: panel.gridY,
        };
    }

    _cmdMoveModule(a, sys) {
        if (sys.locked) throw new Error('patch is locked');

        const id = a?.id ?? a?.[0];
        const x  = Number(a?.x ?? a?.[1]);
        const y  = Number(a?.y ?? a?.[2]);
        if (id === undefined || id === null) throw new Error('mv: id required');
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('mv: x and y required (numbers)');

        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const layer = panel.layer || 'voice';

        // Проверка коллизии (исключая сам модуль)
        const gridW = PANEL_GRID_WIDTH;
        const gridH = panel.gridHeight || 2;
        const free = sys.isGridCellFree(layer, x, y, gridW, gridH, panel);
        if (!free) {
            throw new Error(`position (${x}, ${y}) is occupied in layer "${layer}"`);
        }

        panel.gridX = x;
        panel.gridY = y;
        panel.setPixelPosition(x * BASE_STEP_X, y * BASE_STEP_Y);

        if (layer === 'voice') sys._voiceDirty = true;
        else if (layer === 'fx') sys._fxDirty = true;
        sys._cablesDirty = true;
        sys._forceRedraw = true;

        sys.minimap?._markDirty?.();
        sys.undoManager?.push?.(`Move module ${id}`);
        sys.forceRedraw?.();

        return { ok: true, id: panel.jsonId, gridX: x, gridY: y, layer };
    }

    _cmdRemoveModule(a, sys) {
        if (sys.locked) throw new Error('patch is locked');

        const id = a?.id ?? a?.[0];
        if (id === undefined || id === null) throw new Error('rm: id required');

        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const name = panel.jsonName || panel.title || '?';
        sys.removeModule(panel);
        return { ok: true, id, name };
    }

    _cmdListModules(sys) {
        const panels = (sys.components || []).filter(c => c.constructor?.name === 'Panel');
        return panels.map(p => ({
            id: p.jsonId,
            name: p.jsonName || p.title || '?',
            layer: p.layer || '?',
            x: p.gridX,
            y: p.gridY,
        }));
    }
}