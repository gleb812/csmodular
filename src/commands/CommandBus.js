// src/commands/CommandBus.js
//
// Единый реестр команд. Источник правды для всех транспортов:
//   OSC (csp-cmd), HTTP (/csp/...), CommandDock, будущие кнопки.
//
// Формат команд — плоский, короткий:
//   play, stop, reset, new
//   + <name> [x y]      / add <name> [x y]
//   mv <id> <x> <y>
//   rm <id>
//   lsmod
//   verb                — toggle verbose
//   help / list
//   midi.send  status=… data1=… data2=…
//   osc.send   address=… args=…
//   save, load, state
//
// Имена модулей — регистронезависимы: LFO = lfo = Lfo.
// Если модуль не загружен — ищем его во всех библиотеках (builtin + user)
// и грузим по имени (case-insensitive).

import { BASE_STEP_X, BASE_STEP_Y, PANEL_GRID_WIDTH } from '../constants.js';
import { libraryStore } from '../api/index.js';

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
        const reg = this.system?.moduleFactory?.moduleRegistry || {};
        const q = String(name);

        // 1. точное совпадение
        if (reg[q]) return q;

        // 2. case-insensitive по ключу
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
        return null;
    }

    /**
     * Резолвит имя модуля; если его нет в реестре — ищет в библиотеках
     * (builtin + user) через libraryStore.listModules и грузит.
     * Возвращает точный ключ реестра или null.
     */
    async _resolveOrLoadModuleType(rawName, sys) {
        const q = String(rawName);

        // 1. Уже загружен?
        let type = this._resolveModuleType(q);
        if (type) return type;

        // 2. Пробуем direct: ModuleFactory.loadModule(lib, name)
        //    Это дешёвая попытка, если пользователь угадал с регистром.
        //    lib = 'user' сначала, потом builtin-ы.
        try {
            if (await sys._ensureModuleLoaded?.(q)) {
                type = this._resolveModuleType(q);
                if (type) return type;
            }
        } catch (e) { /* ignore */ }

        // 3. Полный поиск по библиотекам
        try {
            const libs = await libraryStore.listLibraries();
            if (Array.isArray(libs)) {
                const ql = q.toLowerCase();
                const norm = (s) => String(s || '').toLowerCase().replace(/[\s_-]/g, '');
                const qn = norm(q);

                // user первым (user-модули приоритетнее)
                const sorted = libs.slice().sort((a, b) => {
                    if (a.source === 'user' && b.source !== 'user') return -1;
                    if (b.source === 'user' && a.source !== 'user') return 1;
                    return 0;
                });

                for (const entry of sorted) {
                    const libName = entry.name || entry;
                    const source = entry.source;
                    if (!libName) continue;
                    let mods;
                    try {
                        mods = await libraryStore.listModules(libName);
                    } catch (e) {
                        continue;
                    }
                    if (!Array.isArray(mods) || mods.length === 0) continue;

                    // Ищем по имени файла: точное → case-insensitive → norm
                    let match = null;
                    for (const m of mods) {
                        const mName = typeof m === 'string' ? m : m?.name;
                        if (!mName) continue;
                        if (mName === q) { match = mName; break; }
                    }
                    if (!match) {
                        for (const m of mods) {
                            const mName = typeof m === 'string' ? m : m?.name;
                            if (!mName) continue;
                            if (mName.toLowerCase() === ql) { match = mName; break; }
                        }
                    }
                    if (!match) {
                        for (const m of mods) {
                            const mName = typeof m === 'string' ? m : m?.name;
                            if (!mName) continue;
                            if (norm(mName) === qn) { match = mName; break; }
                        }
                    }
                    if (!match) continue;

                    // Нашли — грузим через ModuleFactory
                    try {
                        const ok = await sys.moduleFactory.loadModule(libName, match);
                        if (ok) {
                            type = this._resolveModuleType(match);
                            if (type) return type;
                        }
                    } catch (e) {
                        console.warn(
                            `[CommandBus] loadModule(${libName}, ${match}) failed:`,
                            e?.message || e,
                        );
                    }
                }
            }
        } catch (e) {
            console.warn('[CommandBus] library search failed:', e?.message || e);
        }

        return null;
    }

    _findModuleById(id) {
        if (id === undefined || id === null) return null;
        const needle = String(id);
        return (this.system.components || []).find(
            c => String(c.jsonId) === needle,
        ) || null;
    }

    _screenCenterGrid() {
        const sys = this.system;
        const worldX = (window.innerWidth  / 2 - sys.offsetX) / sys.scale;
        const worldY = (window.innerHeight / 2 - sys.offsetY) / sys.scale;
        return sys.grid.snapToGrid(worldX, worldY);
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
            description: 'Reset patch (no confirmation)',
            handler: (a, sys) => sys.resetEverything(),
        });
        // ⭐ 'new' регистрируется здесь как полноценная команда,
        //    но CommandDock перехватывает её для подтверждения при verbose.
        //    Из OSC/HTTP 'new' работает сразу (как reset) — там подтверждения нет.
        this.register('new', {
            description: 'Reset patch (terminal asks to confirm)',
            handler: (a, sys) => sys.resetEverything(),
        });

        // ---------- verbose ----------
        this.register('verb', {
            description: 'Toggle verbose mode (on/off)',
            handler: (a, sys) => {
                // дефолт: on
                const cur = sys._cmdVerbose !== false;
                sys._cmdVerbose = !cur;
                return { verbose: sys._cmdVerbose };
            },
        });

        // ---------- add module ----------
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

        // ---------- move / remove ----------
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
                verbose: sys._cmdVerbose !== false,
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

        // ⭐ резолв с ленивой загрузкой из библиотек
        const type = await this._resolveOrLoadModuleType(rawType, sys);
        if (!type) {
            throw new Error(`module not found: "${rawType}" (no library has it)`);
        }

        // координаты
        let x = a?.x ?? a?.[1];
        let y = a?.y ?? a?.[2];
        x = (x === undefined || x === '' || x === null) ? null : Number(x);
        y = (y === undefined || y === '' || y === null) ? null : Number(y);

        const layer = a?.layer || 'voice';

        if (Number.isFinite(x) && Number.isFinite(y)) {
            const panel = await sys.addNewModuleAtPosition(type, layer, x, y);
            if (!panel) throw new Error('addNewModuleAtPosition returned null (occupied?)');
            return {
                id: panel.jsonId, type, layer,
                gridX: panel.gridX, gridY: panel.gridY,
            };
        }

        // без координат — от центра экрана
        const center = this._screenCenterGrid();
        const panel = await sys.addNewModuleAtPosition(type, layer, center.gridX, center.gridY);
        if (!panel) throw new Error('no free space for module');
        return {
            id: panel.jsonId, type, layer,
            gridX: panel.gridX, gridY: panel.gridY,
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
        const gridW = PANEL_GRID_WIDTH;
        const gridH = panel.gridHeight || 2;

        if (!sys.isGridCellFree(layer, x, y, gridW, gridH, panel)) {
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

        return { id: panel.jsonId, gridX: x, gridY: y, layer };
    }

    _cmdRemoveModule(a, sys) {
        if (sys.locked) throw new Error('patch is locked');
        const id = a?.id ?? a?.[0];
        if (id === undefined || id === null) throw new Error('rm: id required');

        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const name = panel.jsonName || panel.title || '?';
        sys.removeModule(panel);
        return { id, name };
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