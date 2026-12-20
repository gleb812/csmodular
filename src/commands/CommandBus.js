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
//   help 
//   midi.send  status=… data1=… data2=…
//   osc.send   address=… args=…
//   save, load, state
//
// Имена модулей — регистронезависимы: LFO = lfo = Lfo.
// Если модуль не загружен — ищем его во всех библиотеках (builtin + user)
// и грузим по имени (case-insensitive).

import { BASE_STEP_X, BASE_STEP_Y, PANEL_GRID_WIDTH } from '../constants.js';
import { libraryStore } from '../api/index.js';
import { ScopeWindow } from '../ui/ScopeWindow.js';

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

    async _resolveOrLoadModuleType(rawName, sys) {
        const q = String(rawName);

        // 1. уже в реестре?
        let type = this._resolveModuleType(q);
        if (type) return type;

        // 2. direct: _ensureModuleLoaded (user + builtin по точному имени)
        try {
            if (await sys._ensureModuleLoaded?.(q)) {
                type = this._resolveModuleType(q);
                if (type) return type;
            }
        } catch (e) { /* ignore */ }

        // 3. полный поиск по библиотекам → грузим
        const found = await this._findModuleInLibraries(q);
        if (found) {
            try {
                if (await sys.moduleFactory.loadModule(found.lib, found.name)) {
                    type = this._resolveModuleType(found.name);
                    if (type) return type;
                }
            } catch (e) {
                console.warn('[CommandBus] loadModule failed:', e?.message || e);
            }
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

        // ---------- MIDI note scheduler ----------
        const noteHandler = (a, sys) => self._cmdNote(a, sys);
        this.register('note', {
            description: 'Note: n [NOTE [DELAY [DUR [VEL [REPEAT]]]]]  |  n -NOTE (off)',
            args: ['note', 'delay', 'dur', 'vel', 'repeat'],
            handler: noteHandler,
        });
        this.register('n', {
            description: 'Alias → note',
            args: ['note', 'delay', 'dur', 'vel', 'repeat'],
            handler: noteHandler,
        });

        // ---------- wavetables ----------
        this.register('ft', {
            description: 'Wavetable: ft N [T S] GEN p... | ft 0 GEN p... (auto num)',
            args: ['N', 'T', 'S', 'GEN', '...'],
            handler: (a, sys) => self._cmdFt(a, sys),
        });
        this.register('ftsize', {
            description: 'Set default wavetable size: ftsize N',
            args: ['N'],
            handler: (a, sys) => self._cmdFtSize(a, sys),
        });
        this.register('ftrm', {
            description: 'Remove wavetable: ftrm N',
            args: ['N'],
            handler: (a, sys) => self._cmdFtRemove(a, sys),
        });
        this.register('ftdel', {
            description: 'Alias → ftrm',
            args: ['N'],
            handler: (a, sys) => self._cmdFtRemove(a, sys),
        });
        this.register('ftcopy', {
            description: 'Copy wavetable: ftcopy A B',
            args: ['A', 'B'],
            handler: (a, sys) => self._cmdFtCopy(a, sys),
        });
        this.register('ftmv', {
            description: 'Move wavetable: ftmv A B',
            args: ['A', 'B'],
            handler: (a, sys) => self._cmdFtMove(a, sys),
        });
        this.register('ftls', {
            description: 'List wavetables',
            handler: (a, sys) => self._cmdFtList(sys),
        });
        this.register('ftld', {
            description: 'Load wavetables from file (JSON)',
            handler: (a, sys) => self._cmdFtLoad(sys),
        });
        this.register('ftsa', {
            description: 'Save wavetables to file (JSON)',
            handler: (a, sys) => self._cmdFtSave(sys),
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

        // ---------- inspect ----------
        this.register('?', {
            description: 'Inspect module: ?NAME  (e.g. "?lfo")',
            args: ['name'],
            handler: (a, sys) => self._cmdInspect(a, sys, { raw: false }),
        });
        this.register('??', {
            description: 'Inspect module with raw JSON definition',
            args: ['name'],
            handler: (a, sys) => self._cmdInspect(a, sys, { raw: true }),
        });
        this.register('scope', {
            description: 'Scope: scope ID[:JACK] | scope off [ID] | scope (list)',
            args: ['id'],
            handler: (a, sys) => self._cmdScope(a, sys),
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

        // ---------- midi mapping ----------
        this.register('%', {
            description: 'MIDI map: %ID:PARAM cc=74 ch=1 | %ID:PARAM (read) | %ID:* clear',
            args: ['addr'],
            handler: (a, sys) => self._cmdMidiMap(a, sys),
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

        // ---------- controls ----------
        this.register('get', {
            description: 'Read controls: get ID:PARAM | get ID:*',
            args: ['addr'],
            handler: (a, sys) => self._cmdGet(a, sys),
        });
        this.register('set', {
            description: 'Set control: set ID:PARAM VALUE  (also ID:* VALUE)',
            args: ['addr', 'value'],
            handler: (a, sys) => self._cmdSet(a, sys),
        });

        // ---------- find ----------
        this.register('/', {
            description: 'Find modules: /NAME (substring, empty = all)',
            args: ['q'],
            handler: (a, sys) => self._cmdFind(a, sys),
        });

        // ---------- live ----------
        this.register('live', {
            description: 'Live monitor: live ID  (Ctrl+C or "live off" to stop)',
            args: ['id'],
            handler: (a, sys) => self._cmdLive(a, sys),
        });

        // ---------- destructive ----------
        this.register('!', {
            description: 'Remove module: !ID',
            args: ['id'],
            handler: (a, sys) => self._cmdRemoveModule(a, sys),
        });
        this.register('!!', {
            description: 'Remove all modules without cables (asks to confirm when verbose)',
            handler: (a, sys) => self._cmdRemoveDisconnected(sys),
        });

        // ---------- focus ----------
        this.register('@', {
            description: 'Focus module: @ID (center in viewport, select)',
            args: ['id'],
            handler: (a, sys) => self._cmdFocus(a, sys),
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
    }


    // ============================================================
    //  MIDI note scheduler
    // ============================================================
    _cmdNote(a, sys) {
        const sched = sys.noteScheduler;
        if (!sched) throw new Error('NoteScheduler not initialized');

        // Позиционные аргументы: a[0..4]
        const raw0 = a?.[0];
        const raw1 = a?.[1];
        const raw2 = a?.[2];
        const raw3 = a?.[3];
        const raw4 = a?.[4];

        // --- off: n -64 ---
        if (raw0 !== undefined) {
            const noteNum = Number(raw0);
            if (Number.isFinite(noteNum) && noteNum < 0) {
                const note = -noteNum;
                const ch = 1;
                const res = sched.noteOff(note, ch);
                return { off: true, ...res };
            }
        }

        // --- default: n → n 64 0 1 127 ---
        const note  = (raw0 !== undefined) ? Number(raw0) : 64;
        const delay = (raw1 !== undefined) ? Number(raw1) : 0;
        const dur   = (raw2 !== undefined) ? Number(raw2) : 1;
        const vel   = (raw3 !== undefined) ? Number(raw3) : 127;
        const rep   = (raw4 !== undefined) ? Number(raw4) : 0;

        if (!Number.isInteger(note) || note < 0 || note > 127) {
            throw new Error(`note: invalid note ${raw0} (0..127)`);
        }
        if (!Number.isFinite(delay) || delay < 0) throw new Error('note: delay must be >= 0');
        if (!Number.isFinite(vel) || vel < 0 || vel > 127) throw new Error('note: vel must be 0..127');

        // --- hold: dur < 0 ---
        if (dur < 0) {
            const res = sched.holdNote({ note, delay, vel, ch: 1 });
            return { ...res, hold: true };
        }

        // --- ритм: repeat > 0 ---
        if (rep > 0) {
            if (!Number.isFinite(rep) || rep <= 0) throw new Error('note: repeat must be > 0');
            const res = sched.startRhythm({ note, delay, dur, vel, ch: 1, every: rep });
            return { ...res, rhythmic: true };
        }

        // --- разовая ---
        const res = sched.playNote({ note, delay, dur, vel, ch: 1 });
        return res;
    }

    // ============================================================
    //  Wavetables
    _cmdFt(a, sys) {
        if (sys.locked) throw new Error('patch is locked');

        const nums = [];
        for (let i = 0; a[i] !== undefined; i++) nums.push(Number(a[i]));

        if (nums.length < 4) {
            throw new Error('ft: need at least N T S GEN (e.g. "ft 3 0 0 10 1")');
        }

        const [N, T, S, GEN, ...params] = nums;

        if (T !== 0) throw new Error('ft: time must be 0');
        if (!Number.isInteger(S) || S < 0) throw new Error('ft: S must be non-negative integer');
        if (!Number.isInteger(GEN)) throw new Error('ft: GEN must be integer');
        if (params.some(p => !Number.isFinite(p))) throw new Error('ft: params must be numbers');

        // ⭐ N: 0 = авто, иначе нормализуем (3 → 1003)
        let target = N;
        if (target === 0) {
            target = sys._wtNextFreeNum();
            if (target === null) throw new Error('ft: no free wavetable slot (1000..1127 full)');
        } else {
            target = sys._normalizeWtNum(target);
        }

        sys.addWavetable(target, GEN, params, S);
        sys._recompileDebounced?.();

        return { num: target, gen: GEN, params, size: S || sys.wavetableSize };
    }

    _cmdFtSize(a, sys) {
        const n = a?.N ?? a?.[0];
        if (n === undefined) {
            return { ftsize: sys.wavetableSize };
        }
        sys.setWavetableSize(n);
        return { ftsize: sys.wavetableSize };
    }

    _cmdFtRemove(a, sys) {
        if (sys.locked) throw new Error('patch is locked');
        const n = a?.N ?? a?.[0];
        if (n === undefined) throw new Error('ftrm: N required');
        sys.removeWavetable(n);
        sys._recompileDebounced?.();
        return { removed: Number(n) };
    }

    _cmdFtCopy(a, sys) {
        if (sys.locked) throw new Error('patch is locked');
        const from = a?.A ?? a?.[0];
        const to   = a?.B ?? a?.[1];
        if (from === undefined || to === undefined) throw new Error('ftcopy: A B required');
        sys.copyWavetable(from, to);
        sys._recompileDebounced?.();
        return { from: Number(from), to: Number(to) };
    }

    _cmdFtMove(a, sys) {
        if (sys.locked) throw new Error('patch is locked');
        const from = a?.A ?? a?.[0];
        const to   = a?.B ?? a?.[1];
        if (from === undefined || to === undefined) throw new Error('ftmv: A B required');
        sys.moveWavetable(from, to);
        sys._recompileDebounced?.();
        return { from: Number(from), to: Number(to) };
    }

    _cmdFtList(sys) {
        const wt = sys.wavetables;
        const list = [];
        for (const [num, t] of [...wt.entries()].sort((a,b)=>a[0]-b[0])) {
            list.push({ num, gen: t.gen, params: t.params, size: t.size });
        }
        return { ftsize: sys.wavetableSize, count: list.length, tables: list };
    }

    async _cmdFtLoad(sys) {
        // ⚠️ v1: через file input (браузер). В Tauri — через dialog plugin.
        //     Для v1 сделаем browser-only + graceful fallback.
        const text = await this._readJsonFileViaInput();
        if (!text) throw new Error('ftld: no file selected');
        const data = JSON.parse(text);
        if (!data || typeof data !== 'object') throw new Error('ftld: invalid JSON');

        const ftsize = data.ftsize ?? data.size;
        if (Number.isInteger(ftsize)) sys.setWavetableSize(ftsize);

        const tables = Array.isArray(data.tables) ? data.tables : [];
        sys.wavetables.clear();
        for (const t of tables) {
            if (!Number.isInteger(t.num) || !Number.isInteger(t.gen)) continue;
            sys.addWavetable(t.num, t.gen, t.params || [], t.size || 0);
        }
        sys._recompileDebounced?.();
        return { loaded: tables.length, ftsize: sys.wavetableSize };
    }

    async _cmdFtSave(sys) {
        const data = {
            ftsize: sys.wavetableSize,
            tables: [...sys.wavetables.entries()]
                .sort((a,b)=>a[0]-b[0])
                .map(([num, t]) => ({ num, gen: t.gen, params: t.params, size: t.size })),
        };
        const json = JSON.stringify(data, null, 2);

        // ⚠️ v1: браузер — download. Tauri — dialog.save().
        if (typeof window !== 'undefined' && window.__TAURI__) {
            // Tauri: файл через dialog + fs (потребует capabilities)
            // Для v1 — fallback в download.
        }
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'wavetables.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        return { saved: data.tables.length, ftsize: data.ftsize };
    }

    _readJsonFileViaInput() {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,application/json';
            input.onchange = () => {
                const f = input.files?.[0];
                if (!f) return resolve(null);
                const r = new FileReader();
                r.onload = () => resolve(String(r.result || ''));
                r.onerror = () => resolve(null);
                r.readAsText(f);
            };
            input.click();
        });
    }

    // ============================================================
    //  Handlers
    // ============================================================

    _cmdScope(a, sys) {
        const raw = a?.id ?? a?.[0];

        // --- list ---
        if (raw === undefined) {
            const list = [...(sys.scopeWindow?.channels?.values() || [])].map(ch => ({
                cableId: ch.cableId,
                from: ch.cable?.fromJack?.parentModule?.jsonId ?? null,
                fromName: ch.cable?.fromJack?.parentModule?.jsonName || null,
                jack: ch.cable?.fromJack?.ConnectorIndex ?? null,
            }));
            return { channels: list };
        }

        // --- off ---
        if (String(raw).toLowerCase() === 'off') {
            const id = a?.id2 ?? a?.[1];
            const win = sys.scopeWindow;
            if (!win) return { removed: 0 };

            if (id === undefined) {
                const n = win.channels.size;
                for (const cableId of [...win.channels.keys()]) {
                    win.removeChannel(cableId);
                    sys.csoundEngine?.unregisterScopeTable?.(cableId);
                }
                if (sys.csoundEngine?.state === 'running') sys._recompileDebounced?.();
                return { removed: n };
            }

            const panel = this._findModuleById(id);
            if (!panel) throw new Error(`module not found: id ${id}`);
            let removed = 0;
            for (const [cableId, ch] of [...win.channels]) {
                if (ch.cable?.fromJack?.parentModule === panel) {
                    win.removeChannel(cableId);
                    sys.csoundEngine?.unregisterScopeTable?.(cableId);
                    removed++;
                }
            }
            if (removed > 0 && sys.csoundEngine?.state === 'running') {
                sys._recompileDebounced?.();
            }
            return { removed, id: panel.jsonId };
        }

        // --- add ---
        const { id, param } = this._splitAddr(raw);
        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const jackRef = (param === '*' || param === undefined) ? 'out' : param;
        const outJack = this._resolveJack(panel, 'out', jackRef);
        if (!outJack) throw new Error(`output not found: ${id}:${jackRef}`);

        const cable = (outJack.cables || [])[0] || null;
        if (!cable) {
            throw new Error(`no cable from output ${id}:${jackRef} (connect it first)`);
        }

        const csoundGen = sys.csoundGen;
        const csoundEngine = sys.csoundEngine;
        if (!csoundGen || !csoundEngine) throw new Error('Csound not available');

        if (sys.scopeWindow?.channels?.has(cable.id)) {
            sys.scopeWindow.show();
            return {
                already: true,
                cableId: cable.id,
                from: panel.jsonId,
                jack: outJack.ConnectorIndex ?? null,
            };
        }

        const tableNum = csoundGen.addScopeTable(cable);
        if (tableNum === null) throw new Error('cable has no bus (is Csound running?)');

        csoundEngine.registerScopeTable(cable.id, tableNum);
        if (!sys.scopeWindow) {
            sys.scopeWindow = new ScopeWindow(sys);
        }
        sys.scopeWindow.addChannel(cable.id, tableNum, cable);

        if (csoundEngine.state === 'running') sys._recompileDebounced?.();

        return {
            cableId: cable.id,
            from: panel.jsonId,
            jack: outJack.ConnectorIndex ?? null,
            table: tableNum,
            note: 'first cable from this output',
        };
    }

    _cmdLive(a, sys) {
        const raw = a?.id ?? a?.[0];

        if (raw === undefined || raw === 'off' || raw === 0 || raw === '0') {
            return sys.commandDock?.stopLive?.() ?? { stopped: false };
        }

        const panel = this._findModuleById(raw);
        if (!panel) throw new Error(`module not found: id ${raw}`);

        const targets = (panel.components || []).filter(c => {
            const cls = c.constructor?.name;
            return ['Knob','Slider','ButtonFlat','ButtonRadio','ButtonIncDec','ButtonText','PartSelector','TextEdit'].includes(cls);
        });

        if (targets.length === 0) throw new Error(`module ${raw} has no controls`);

        sys.commandDock?.startLive?.(panel, targets);
        return { id: panel.jsonId, controls: targets.length, hint: 'live on — change values, type "live off" to stop' };
    }

    _cmdMidiMap(a, sys) {
        const raw = a?.addr ?? a?.[0];
        if (raw === undefined) throw new Error('% : address required (e.g. "%14:2 cc=74 ch=1")');

        const { id, param } = this._splitAddr(raw);
        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const found = this._resolveControl(panel, param);
        if (found === null) throw new Error(`control not found: ${id}:${param}`);

        const list = Array.isArray(found) ? found : [found];

        const cc = a?.cc ?? a?.[1];
        if (cc === undefined) {
            return list.map(c => ({
                paramId: c.parameterId ?? c.id,
                midi: c.midiMapping || null,
            }));
        }

        if (String(cc).toLowerCase() === 'clear' || String(cc).toLowerCase() === 'off') {
            for (const c of list) c.midiMapping = null;
            return { cleared: list.length };
        }

        const ccN = Number(cc);
        const chN = Number(a?.ch ?? a?.channel ?? a?.[2] ?? 1);
        if (!Number.isInteger(ccN) || ccN < 0 || ccN > 127) throw new Error('% : cc must be 0..127');
        if (!Number.isInteger(chN) || chN < 1 || chN > 16) throw new Error('% : ch must be 1..16');

        for (const c of list) c.midiMapping = { cc: ccN, channel: chN };
        return { assigned: list.length, cc: ccN, channel: chN };
    }

    async _cmdInspect(a, sys, { raw = false } = {}) {
        const name = a?.name ?? a?.[0];
        if (!name) throw new Error('? : module name required (e.g. "?lfo")');

        const loadedType = this._resolveModuleType(name);
        let description, lib, displayType;

        if (loadedType) {
            description = sys.moduleFactory.moduleRegistry[loadedType];
            lib = description.library || '?';
            displayType = loadedType;
        } else {
            const found = await this._findModuleInLibraries(name);
            if (!found) throw new Error(`module not found: "${name}" in any library`);
            description = found.description;
            lib = found.lib;
            displayType = found.name;
        }

        const jacks = (cls) => (description.components || [])
            .filter(c => c.componentType === cls)
            .map(c => ({
                connectorIndex: c.ConnectorIndex ?? null,
                type: c.jackType || 'audio',
                alias: c.alias || null,
                isDefault: !!c.isDefault,
                label: c.ConnectorName || '',
            }));

        const paramIds = (description.components || [])
            .filter(c => ['Knob','Slider','ButtonFlat','ButtonRadio','ButtonIncDec','ButtonText','PartSelector','TextEdit']
                .includes(c.componentType))
            .map(c => c.id);

        const info = {
            type: displayType,
            library: lib,
            loaded: !!loadedType,
            displayName: description.displayName || displayType,
            category: description.category || 'custom',
            status: description.status || 'dev',
            gridHeight: description.gridHeight ?? null,
            csoundType: description.type || displayType,
            isUser: description.isUser === true,
            inputs: jacks('Input'),
            outputs: jacks('Output'),
            paramIds,
        };

        if (raw) info.definition = description;
        return info;
    }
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

    _splitAddr(raw) {
        if (raw && typeof raw === 'object' && raw.module !== undefined) {
            return { id: raw.module, param: raw.jack };
        }
        const s = String(raw);
        const i = s.indexOf(':');
        if (i === -1) return { id: s, param: '*' };
        return { id: s.slice(0, i), param: s.slice(i + 1) };
    }

    _resolveControl(panel, ref) {
        if (!panel || !panel.components) return null;
        const INTERACTIVE = new Set([
            'Knob','Slider','ButtonFlat','ButtonRadio','ButtonIncDec','ButtonText','PartSelector','TextEdit',
        ]);
        const controls = panel.components.filter(c => INTERACTIVE.has(c.constructor?.name));

        if (ref === '*' || ref === undefined) return controls;
        if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
            const n = Number(ref);
            return controls.find(c => Number(c.parameterId ?? c.id) === n) || null;
        }
        return controls.find(c => String(c.id) === String(ref)) || null;
    }

    _controlValue(comp) {
        if (typeof comp.getValue === 'function') return comp.getValue();
        if (comp.value !== undefined) return comp.value;
        if (comp.currentValue !== undefined) return comp.currentValue;
        if (comp.selectedIndex !== undefined) return comp.selectedIndex;
        return null;
    }

    _controlApply(comp, value) {
        if (typeof comp.setValue === 'function') return comp.setValue(value);
        comp.value = value;
        comp.updateCsoundValue?.(value);
    }

    _cmdGet(a, sys) {
        const raw = a?.addr ?? a?.[0];
        if (raw === undefined) throw new Error('get: address required (e.g. "get 14:2" or "get 14:*")');

        const { id, param } = this._splitAddr(raw);
        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const found = this._resolveControl(panel, param);
        if (found === null) throw new Error(`control not found: ${id}:${param}`);
        if (Array.isArray(found)) {
            return {
                id: panel.jsonId,
                name: panel.jsonName || panel.title,
                controls: found.map(c => ({
                    paramId: c.parameterId ?? c.id,
                    type: c.constructor?.name,
                    label: c.label || c.text || '',
                    value: this._controlValue(c),
                    min: c.min, max: c.max,
                    midi: c.midiMapping || null,
                })),
            };
        }
        return {
            id: panel.jsonId,
            paramId: found.parameterId ?? found.id,
            type: found.constructor?.name,
            label: found.label || found.text || '',
            value: this._controlValue(found),
            min: found.min, max: found.max,
            midi: found.midiMapping || null,
        };
    }

    _cmdSet(a, sys) {
        if (sys.locked) throw new Error('patch is locked');
        const raw = a?.addr ?? a?.[0];
        const val = a?.value ?? a?.[1];
        if (raw === undefined) throw new Error('set: address required (e.g. "set 14:2 64")');
        if (val === undefined) throw new Error('set: value required');

        const { id, param } = this._splitAddr(raw);
        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        const found = this._resolveControl(panel, param);
        if (found === null) throw new Error(`control not found: ${id}:${param}`);

        const list = Array.isArray(found) ? found : [found];
        for (const c of list) this._controlApply(c, val);

        sys._voiceDirty = true;
        sys._fxDirty = true;
        sys.forceRedraw?.();

        return { id: panel.jsonId, applied: list.length, param, value: val };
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

    /**
     * Найти модуль в библиотеках без регистрации в moduleFactory.
     * @returns {Promise<{lib: string, name: string, description: object} | null>}
     */
    async _findModuleInLibraries(rawName) {
        const q = String(rawName);
        try {
            const libs = await libraryStore.listLibraries();
            if (!Array.isArray(libs)) return null;

            const ql = q.toLowerCase();
            const norm = (s) => String(s || '').toLowerCase().replace(/[\s_-]/g, '');
            const qn = norm(q);

            // user первым
            const sorted = libs.slice().sort((a, b) => {
                if (a.source === 'user' && b.source !== 'user') return -1;
                if (b.source === 'user' && a.source !== 'user') return 1;
                return 0;
            });

            for (const entry of sorted) {
                const libName = entry.name || entry;
                if (!libName) continue;
                let mods;
                try { mods = await libraryStore.listModules(libName); }
                catch { continue; }
                if (!Array.isArray(mods) || mods.length === 0) continue;

                const pick = (pred) => {
                    for (const m of mods) {
                        const mName = typeof m === 'string' ? m : m?.name;
                        if (mName && pred(mName)) return mName;
                    }
                    return null;
                };
                const match = pick(n => n === q)
                           || pick(n => n.toLowerCase() === ql)
                           || pick(n => norm(n) === qn);
                if (!match) continue;

                const data = await libraryStore.loadModule(libName, match);
                if (!data || !data.description) continue;
                return { lib: libName, name: match, description: data.description };
            }
        } catch (e) {
            console.warn('[CommandBus] _findModuleInLibraries failed:', e?.message || e);
        }
        return null;
    }

    async _cmdFind(a, sys) {
        const q = String(a?.q ?? a?.[0] ?? '').toLowerCase();

        // 1. В патче
        const inPatch = (sys.components || [])
            .filter(c => c.constructor?.name === 'Panel')
            .filter(p => {
                if (!q) return true;
                const n = String(p.jsonName || p.title || '').toLowerCase();
                return n.includes(q);
            })
            .map(p => ({
                id: p.jsonId,
                name: p.jsonName || p.title || '?',
                layer: p.layer || '?',
                x: p.gridX,
                y: p.gridY,
            }));

        // 2. В библиотеках (только при непустом q — иначе список огромный)
        const inLibs = [];
        if (q) {
            try {
                const libs = await libraryStore.listLibraries();
                if (Array.isArray(libs)) {
                    for (const entry of libs) {
                        const libName = entry.name || entry;
                        if (!libName) continue;
                        let mods;
                        try { mods = await libraryStore.listModules(libName); }
                        catch { continue; }
                        for (const m of (mods || [])) {
                            const mName = typeof m === 'string' ? m : m?.name;
                            if (!mName) continue;
                            if (!mName.toLowerCase().includes(q)) continue;
                            inLibs.push({
                                name: mName,
                                library: libName,
                                source: entry.source || 'builtin',
                                category: m?.category || null,
                                status: m?.status || null,
                            });
                        }
                    }
                }
            } catch (e) {
                console.warn('[CommandBus] _cmdFind libs failed:', e?.message || e);
            }
        }

        return { patch: inPatch, libs: inLibs };
    }

    _cmdRemoveDisconnected(sys) {
        if (sys.locked) throw new Error('patch is locked');

        const panels = (sys.components || []).filter(c => c.constructor?.name === 'Panel');
        const connectedIds = new Set();
        for (const cable of (sys.patchManager?.cables || [])) {
            const f = cable.fromJack?.parentModule?.jsonId;
            const t = cable.toJack?.parentModule?.jsonId;
            if (f !== undefined) connectedIds.add(String(f));
            if (t !== undefined) connectedIds.add(String(t));
        }

        const toRemove = panels.filter(p => !connectedIds.has(String(p.jsonId)));
        if (toRemove.length === 0) return { removed: 0 };

        for (const p of toRemove) {
            sys.removeModule(p, { silent: true });
        }
        sys.undoManager?.push?.(`Remove ${toRemove.length} unconnected modules`);
        if (sys.csoundEngine?.state === 'running') {
            sys._recompileDebounced?.();
        }
        sys.minimap?._markDirty?.();
        return { removed: toRemove.length, ids: toRemove.map(p => p.jsonId) };
    }

    _cmdFocus(a, sys) {
        const id = a?.id ?? a?.[0];
        if (id === undefined || id === null) {
            return (sys.components || [])
                .filter(c => c.constructor?.name === 'Panel')
                .filter(p => this._isModuleInViewport(p, sys))
                .map(p => ({ id: p.jsonId, name: p.jsonName || p.title || '?', x: p.gridX, y: p.gridY }));
        }

        const panel = this._findModuleById(id);
        if (!panel) throw new Error(`module not found: id ${id}`);

        sys.selectModule(panel);

        const worldX = (panel.gridX * BASE_STEP_X) + (panel.width || 0) / 2;
        const worldY = (panel.gridY * BASE_STEP_Y) + (panel.height || 0) / 2;
        sys.offsetX = window.innerWidth  / 2 - worldX * sys.scale;
        sys.offsetY = window.innerHeight / 2 - worldY * sys.scale;
        sys.forceRedraw?.();

        return { id: panel.jsonId, name: panel.jsonName || panel.title, layer: panel.layer, x: panel.gridX, y: panel.gridY };
    }

    _isModuleInViewport(panel, sys) {
        const sx = panel.gridX * BASE_STEP_X * sys.scale + sys.offsetX;
        const sy = panel.gridY * BASE_STEP_Y * sys.scale + sys.offsetY;
        const w = (panel.width || 0) * sys.scale;
        const h = (panel.height || 0) * sys.scale;
        return sx + w >= 0 && sy + h >= 0 &&
               sx <= window.innerWidth && sy <= window.innerHeight;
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