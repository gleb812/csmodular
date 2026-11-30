// src/commands/CommandBus.js
//
// Единый реестр команд системы. Источник правды для всех транспортов:
//   - OSC (через csp-bridge → type:'csp-cmd')
//   - HTTP REST (/csp/... в bridge — тот же cmd)
//   - CommandDock (терминал справа)
//   - будущие кнопки / хоткеи
//
// Никакой логики — только регистрация и вызов handler(args, system).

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
            args: def.args || null,       // ['filename'] | null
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
    //  Defaults — зеркало того, что сейчас в main.js → oscManager.onControl
    //  + минимальный набор алиасов для терминала
    // ============================================================
    _registerDefaults() {
        const s = (sys) => sys;
        const self = this;

        // --- main ---
        this.register('main.reset', {
            description: 'Reset everything (alias → main.new)',
            handler: (a, sys) => sys.resetEverything(),
        });
        this.register('main.new', {
            description: 'New patch (clears patch)',
            handler: (a, sys) => sys.resetEverything(),
        });
        this.register('main.save', {
            description: 'Save patch (args: {filename?})',
            args: ['filename'],
            handler: (a, sys) => sys.savePatch(a?.filename),
        });
        this.register('main.load', {
            description: 'Load patch from file dialog',
            handler: (a, sys) => sys.loadJsonPatch(),
        });
        this.register('main.state', {
            description: 'Return current system state summary',
            handler: (a, sys) => ({
                patch: sys.currentPatchFilename || null,
                modules: (sys.components || []).filter(c => c.constructor?.name === 'Panel').length,
                cables: sys.patchManager?.cables?.length || 0,
                csound: sys.csoundEngine?.state || 'idle',
                bpm: sys.getBPM?.() ?? 120,
                locked: !!sys.locked,
            }),
        });

        // --- csound ---
        this.register('main.csound.start', {
            description: 'Start Csound engine',
            handler: (a, sys) => sys.csoundEngine?.init?.(),
        });
        this.register('main.csound.stop', {
            description: 'Stop Csound engine',
            handler: (a, sys) => sys.csoundEngine?.stop?.(),
        });

        // --- modules ---
        this.register('module.add', {
            description: 'Add module (args: {type, layer?})',
            args: ['type', 'layer'],
            handler: (a, sys) => {
                if (!a?.type) throw new Error('module.add: "type" required');
                return sys.addNewModule(a.type, a.layer || 'voice');
            },
        });
        this.register('module.remove', {
            description: 'Remove module by json id (args: {id})',
            args: ['id'],
            handler: (a, sys) => {
                const p = (sys.components || []).find(c => String(c.jsonId) === String(a?.id));
                if (!p) throw new Error(`module.remove: id ${a?.id} not found`);
                return sys.removeModule(p);
            },
        });

        // --- midi / osc ---
        this.register('midi.send', {
            description: 'Send MIDI (args: {status, data1, data2})',
            args: ['status', 'data1', 'data2'],
            handler: (a, sys) => sys.midiManager?.send(a.status | 0, a.data1 | 0, a.data2 | 0),
        });
        this.register('osc.send', {
            description: 'Send OSC (args: {address, args[]})',
            args: ['address', 'args'],
            handler: (a, sys) => sys.oscManager?.send(a.address, a.args || []),
        });

        // --- aliases (только для терминала, но зарегистрированы здесь —
        //     это и есть "единый источник правды": список один) ---
        this.register('play', {
            description: 'Alias → main.csound.start',
            handler: () => self.execute('main.csound.start'),
        });
        this.register('stop', {
            description: 'Alias → main.csound.stop',
            handler: () => self.execute('main.csound.stop'),
        });
        this.register('help', {
            description: 'List all commands',
            handler: () => self.list(),
        });
        this.register('list', {
            description: 'List all commands (same as help)',
            handler: () => self.list(),
        });
    }
}