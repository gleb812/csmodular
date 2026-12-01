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

    /**
     * Найти джек модуля по ссылке.
     * @param {Panel} panel
     * @param {'in'|'out'} kind
     * @param {string|number} ref — 'out' | 'in' | 'mod' | '1' | 2
     * @returns {BaseJack|null}
     */
    _resolveJack(panel, kind, ref) {
        if (!panel || !panel.components) return null;

        const cls = kind === 'out' ? 'Output' : 'Input';
        const jacks = panel.components.filter(c => c.constructor.name === cls);
        if (jacks.length === 0) return null;

        // 1. число → по ConnectorIndex (если задан) или по позиции в массиве
        if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
            const n = Number(ref);
            // сначала ConnectorIndex
            const byConn = jacks.find(j => Number(j.ConnectorIndex) === n);
            if (byConn) return byConn;
            // fallback: по порядку (0-based)
            return jacks[n] || null;
        }

        // 2. строка → alias
        const s = String(ref);
        const byAlias = jacks.find(j => j.alias && j.alias.toLowerCase() === s.toLowerCase());
        if (byAlias) return byAlias;

        // 3. спец-имена: out / in → дефолтный
        const defaultAlias = (kind === 'out') ? 'out' : 'in';
        if (s === defaultAlias || s === 'default') {
            const byDefault = jacks.find(j => j.isDefault);
            if (byDefault) return byDefault;
            // fallback: первый по ConnectorIndex === 0, иначе первый в массиве
            const byZero = jacks.find(j => Number(j.ConnectorIndex) === 0);
            return byZero || jacks[0];
        }

        // 4. 'mod' → ищем Output с типом control/logic
        if (s === 'mod') {
            const byMod = jacks.find(j =>
                j.type === 'control' || j.type === 'logic' || j.type === 'logicAudio'
            );
            return byMod || null;
        }

        return null;
    }

    /**
     * Разобрать ссылку на джек: {module, jack} → {panel, jackComp}
     * Поддерживает fallback "голое число" (без ':') → дефолтный джек.
     */
    _resolveJackRef(ref, kind) {
        // ref: { module: "2", jack: "out" }  ИЛИ  число/строка
        let moduleId, jackRef;
        if (ref && typeof ref === 'object' && ref.module !== undefined) {
            moduleId = ref.module;
            jackRef = ref.jack;
        } else {
            // голое число/строка — весь ref = moduleId, jack = дефолтный
            moduleId = ref;
            jackRef = (kind === 'out') ? 'out' : 'in';
        }

        const panel = this._findModuleById(moduleId);
        if (!panel) throw new Error(`module not found: id ${moduleId}`);
        const jack = this._resolveJack(panel, kind, jackRef);
        if (!jack) throw new Error(`jack not found: ${moduleId}:${jackRef} (${kind})`);
        return { panel, jack };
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

        this.register('midi', {
            description: 'MIDI: midi on | midi off | midi status',
            args: ['cmd'],
            handler: (a, sys) => self._cmdMidi(a, sys),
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

        // --------- connect / disconnect -----------------
        this.register('con', {
            description: 'Connect: con OUT_ID:JACK IN_ID:JACK (or con OUT IN)',
            args: ['out', 'in'],
            handler: (a, sys) => self._cmdConnect(a, sys),
        });
        this.register('dis', {
            description: 'Disconnect: dis ID | dis OUT:JACK IN:JACK | dis ID:JACK',
            args: ['a', 'b'],
            handler: (a, sys) => self._cmdDisconnect(a, sys),
        });
        this.register('noc', {
            description: 'Alias → dis ID (remove all cables of module)',
            args: ['id'],
            handler: (a, sys) => self._cmdDisconnect(a, sys),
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

        this.register('lsio', {
            description: 'List module I/O: lsio ID',
            args: ['id'],
            handler: (a, sys) => self._cmdListIo(a, sys),
        });

        // ---------- volume / bpm ----------
        this.register('vol', {
            description: 'Master volume: vol [GAIN | -6db] (1 = unity, no args = read)',
            args: ['value'],
            handler: (a, sys) => self._cmdVolume(a, sys),
        });
        this.register('bpm', {
            description: 'Set BPM: bpm [N] (no args = read)',
            args: ['n'],
            handler: (a, sys) => self._cmdBpm(a, sys),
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

    // ============================================================
    //  Master volume
    // ============================================================
    _cmdVolume(a, sys) {
        const bb = sys.bottomBar;
        const raw = a?.value ?? a?.[0];

        // --- read-only ---
        if (raw === undefined || raw === null) {
            return this._volumeSnapshot(sys);
        }

        // --- интерпретация аргумента ---
        let ui;   // 0..1 в шкале BottomBar
        let asDb = null;      // для ответа

        if (raw && typeof raw === 'object' && raw.db !== undefined) {
            // { db: -6 }  (из _coerceJack или из args.value)
            asDb = Number(raw.db);
        } else if (typeof raw === 'number') {
            // мог быть "vol -6 db" → args[0] = -6, args[1] = 'db'
            const unit = (a?.[1] ?? '').toString().toLowerCase();
            if (unit === 'db') {
                asDb = raw;
            } else {
                // линейный gain
                const gain = Math.max(0, Math.min(2, raw));
                asDb = gain <= 0 ? -Infinity : 20 * Math.log10(gain);
            }
        } else {
            throw new Error(`vol: invalid value "${raw}" (use 0..2 or -6db)`);
        }

        // dB → ui (через BottomBar, чтобы шкала совпадала с фейдером)
        if (bb && typeof bb._dbToUi === 'function') {
            ui = bb._dbToUi(asDb);
        } else {
            // fallback без BottomBar — линейная шкала 0..2 → 0..1
            ui = Math.max(0, Math.min(1, (asDb + 60) / 72));
        }

        // --- применить ---
        if (bb) {
            bb._volume = ui;
            bb._refreshFader?.();
            bb._pushVolumeToEngine?.();
        } else if (sys.csoundEngine?.setChannel) {
            const mvol = asDb === -Infinity ? 0 : Math.pow(10, asDb / 20);
            try { sys.csoundEngine.setChannel('mvol', mvol); } catch {}
        }

        return this._volumeSnapshot(sys);
    }

    _volumeSnapshot(sys) {
        const bb = sys.bottomBar;
        let ui, db, gain;

        if (bb && typeof bb._uiToDb === 'function') {
            ui = bb._volume;
            db = bb._uiToDb(ui);
            gain = db <= -60 ? 0 : Math.pow(10, db / 20);
        } else if (sys.csoundEngine?.getChannel) {
            // fallback: читаем mvol
            let mvol = 0;
            try { mvol = sys.csoundEngine.getChannel('mvol') ?? 0; } catch {}
            gain = mvol;
            db = mvol <= 0 ? -Infinity : 20 * Math.log10(mvol);
            ui = null;
        } else {
            return { gain: null, db: null, ui: null };
        }

        return {
            gain: Number(gain.toFixed(4)),
            db: db === -Infinity ? '-inf' : Number(db.toFixed(2)),
            ui: ui == null ? null : Number(ui.toFixed(3)),
        };
    }

    // ============================================================
    //  BPM
    // ============================================================
    _cmdBpm(a, sys) {
        const raw = a?.n ?? a?.[0];

        // read-only
        if (raw === undefined || raw === null) {
            return {
                bpm: sys.getBPM?.() ?? 120,
                source: sys.getBpmSource?.() ?? 'internal',
            };
        }

        // ⭐ bpm midi / bpm internal / bpm ext
        if (typeof raw === 'string') {
            const s = raw.toLowerCase();
            if (s === 'midi' || s === 'ext' || s === 'external') {
                const midi = sys.midiManager;
                if (midi?.state !== 'ready') {
                    throw new Error('MIDI is off — run "midi on" first');
                }
                if (!midi.isMidiClockActive?.()) {
                    throw new Error('no MIDI clock detected — start your master device, then retry');
                }
                sys.setBpmSource?.('external');
                return { bpm: sys.getBPM?.() ?? 120, source: 'external' };
            }
            if (s === 'int' || s === 'internal') {
                sys.setBpmSource?.('internal');
                return {
                    bpm: sys.getBPM?.() ?? 120,
                    source: 'internal',
                };
            }
            // fallthrough: попробуем как число
        }

        if (sys.getBpmSource?.() === 'external') {
            throw new Error('BPM is driven by external MIDI clock (set source to internal first)');
        }

        const v = Number(raw);
        if (!Number.isFinite(v)) throw new Error(`bpm: invalid value "${raw}"`);

        sys.setBPM?.(v);
        return { bpm: sys.getBPM?.() ?? v, source: sys.getBpmSource?.() ?? 'internal' };
    }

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

    async _cmdMidi(a, sys) {
        const cmd = String(a?.cmd ?? a?.[0] ?? '').toLowerCase();
        const midi = sys.midiManager;
        if (!midi) throw new Error('MidiManager not initialized');

        if (cmd === 'status' || cmd === '') {
            return {
                state: midi.state,
                inputs: midi.getInfo?.().inputCount ?? 0,
                clockActive: !!midi.isMidiClockActive?.(),
            };
        }

        if (cmd === 'on') {
            if (midi.state === 'ready') return { state: 'ready', note: 'already on' };
            const ok = await midi.init();
            if (!ok) {
                if (midi.state === 'denied') throw new Error('MIDI access denied by user/browser');
                if (midi.state === 'unsupported') throw new Error('Web MIDI not supported in this browser');
                throw new Error(`MIDI init failed (state: ${midi.state})`);
            }
            sys.bottomBar?._refreshBpm?.();
            sys.bottomBar?.refreshState?.();
            return { state: 'ready', inputs: midi.getInfo?.().inputCount ?? 0 };
        }

        if (cmd === 'off') {
            if (midi.state !== 'ready') return { state: midi.state, note: 'already off' };
            midi.dispose();
            sys.bottomBar?._refreshBpm?.();
            sys.bottomBar?.refreshState?.();
            return { state: midi.state };
        }

        throw new Error(`midi: unknown subcommand "${cmd}" (use on | off | status)`);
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

    async _cmdConnect(a, sys) {
        if (sys.locked) throw new Error('patch is locked');

        const outRef = a?.out ?? a?.[0];
        const inRef  = a?.in  ?? a?.[1];
        if (outRef === undefined) throw new Error('con: OUT side required');
        if (inRef  === undefined) throw new Error('con: IN side required');

        const from = this._resolveJackRef(outRef, 'out');
        const to   = this._resolveJackRef(inRef,  'in');

        if (!sys.patchManager.canConnect(from.jack, to.jack)) {
            throw new Error('cannot connect these jacks (see console)');
        }

        const cable = sys.patchManager.addCable(from.jack, to.jack);
        if (!cable) throw new Error('addCable returned null');

        return {
            from: `${from.panel.jsonId}:${from.jack.ConnectorIndex ?? '?'}`,
            to:   `${to.panel.jsonId}:${to.jack.ConnectorIndex ?? '?'}`,
            color: cable.typeColor,
        };
    }

    _cmdDisconnect(a, sys) {
        if (sys.locked) throw new Error('patch is locked');

        const x = a?.a ?? a?.id ?? a?.[0];
        const y = a?.b ?? a?.[1];

        // Форма 1: dis ID  или  noc ID  — все кабели модуля
        if (y === undefined) {
            if (x === undefined) throw new Error('dis: id required');
            const panel = this._findModuleById(x);
            if (!panel) throw new Error(`module not found: id ${x}`);

            const cables = sys.patchManager.findCablesByModule(panel.moduleId);
            // ⚠️ findCablesByModule использует moduleId (внутренний), а не jsonId!
            // Перепроверим через parentModule.jsonId:
            const targetId = String(panel.jsonId);
            const mine = sys.patchManager.cables.filter(c => {
                const f = c.fromJack?.parentModule?.jsonId;
                const t = c.toJack?.parentModule?.jsonId;
                return String(f) === targetId || String(t) === targetId;
            });
            if (mine.length === 0) return { removed: 0, id: panel.jsonId };

            mine.forEach(c => sys.patchManager.removeCable(c, { force: true, silent: true }));
            sys.undoManager?.push?.(`Disconnect module ${panel.jsonId}`);

            if (mine.length > 0) {
                const affected = new Set();
                for (const c of mine) {
                    if (c.fromJack?.parentModule) affected.add(c.fromJack.parentModule);
                    if (c.toJack?.parentModule)   affected.add(c.toJack.parentModule);
                }
                sys.recomputeVariantUI?.([...affected]);
                if (sys.csoundEngine?.state === 'running') {
                    sys._recompileDebounced?.();
                }
            }

            return { removed: mine.length, id: panel.jsonId };
        }

        // Форма 1b: dis ID:JACK — все кабели одного джека
        if (x && typeof x === 'object' && x.module !== undefined && y === undefined) {
            const panel = this._findModuleById(x.module);
            if (!panel) throw new Error(`module not found: id ${x.module}`);

            // определяем, in или out: ищем джек с таким ref среди обоих
            const tryOut = this._resolveJack(panel, 'out', x.jack);
            const tryIn  = this._resolveJack(panel, 'in',  x.jack);
            const jack = tryOut || tryIn;
            if (!jack) throw new Error(`jack not found: ${x.module}:${x.jack}`);

            const cables = sys.patchManager.getCablesForJack(jack);
            if (cables.length === 0) return { removed: 0, jack: x.jack };

            cables.forEach(c => sys.patchManager.removeCable(c, { force: true, silent: true }));
            sys.undoManager?.push?.(`Disconnect jack ${x.module}:${x.jack}`);
            if (mine.length > 0) {
                const affected = new Set();
                for (const c of mine) {
                    if (c.fromJack?.parentModule) affected.add(c.fromJack.parentModule);
                    if (c.toJack?.parentModule)   affected.add(c.toJack.parentModule);
                }
                sys.recomputeVariantUI?.([...affected]);
                if (sys.csoundEngine?.state === 'running') {
                    sys._recompileDebounced?.();
                }
            }
            return { removed: cables.length, jack: x.jack };
        }

        // Форма 2: dis OUT IN  — конкретная пара
        const from = this._resolveJackRef(x, 'out');
        const to   = this._resolveJackRef(y, 'in');
        const cable = sys.patchManager.cables.find(c =>
            c.fromJack === from.jack && c.toJack === to.jack
        );
        if (!cable) throw new Error('no such cable');
        sys.patchManager.removeCable(cable);
        return {
            from: `${from.panel.jsonId}:${from.jack.ConnectorIndex ?? '?'}`,
            to:   `${to.panel.jsonId}:${to.jack.ConnectorIndex ?? '?'}`,
        };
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

    _cmdListIo(a, sys) {
        const id = a?.id ?? a?.[0];
        if (id === undefined || id === null) throw new Error('lsio: id required');
        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        // ⭐ извлекаем компоненты-джекы в порядке ConnectorIndex
        const collect = (cls) => {
            const arr = (panel.components || [])
                .filter(c => c.constructor.name === cls)
                .map(c => ({
                    connectorIndex: c.ConnectorIndex,
                    type: c.type || 'audio',
                    label: c.label || '',
                    alias: c.alias || null,
                    isDefault: !!c.isDefault,
                }));
            // сортировка: сначала по ConnectorIndex (число), потом по исходному порядку
            arr.sort((x, y) => {
                const xi = x.connectorIndex ?? 9999;
                const yi = y.connectorIndex ?? 9999;
                return xi - yi;
            });
            return arr;
        };

        return {
            id: panel.jsonId,
            name: panel.jsonName || panel.title || '?',
            layer: panel.layer || '?',
            x: panel.gridX,
            y: panel.gridY,
            inputs: collect('Input'),
            outputs: collect('Output'),
        };
    }
}