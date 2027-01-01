// src/csound/CsoundEngine.js
//
// Единая точка работы с Csound.
// Все обращения к Csound-инстансу — только через этот класс.
//
// Версия: @csound/browser 6.18.7 (через CDN unpkg)

//export const CSOUND_VERSION = '6.18.7';
export const CSOUND_VERSION = '7.0.0-beta33';
export const CSOUND_CDN = `https://www.unpkg.com/@csound/browser@${CSOUND_VERSION}/dist/csound.js`;

export class CsoundEngine {
    constructor(system) {
        this.system = system;
        this.instance = null;
        this.state = 'idle';   // 'idle' | 'initializing' | 'running' | 'error'
        this.lastRecompileMs = null;
        this.lastRecompileAt = null;
        this.isRecompiling = false;
        // Подписчики на события
        this._stateListeners = [];
        this._messageListeners = [];
        // ⭐ LED-каналы
        this._ledChannels = new Set();     // имена каналов
        this._ledValues = {};              // name → value
        this._ledPollInterval = null;      // setInterval id
        // ⭐ Scope-каналы
        this._scopeTables = new Map();     // cableId -> tableNum
        this._scopeBuffers = new Map();    // cableId -> Float64Array
        this._scopePollInterval = null;
        this._scopeVersions = new Map();   // cableId -> int
    }

    // ============================================
    // ПОДПИСКА НА СОБЫТИЯ
    // ============================================

    /**
     * Подписка на изменение состояния.
     * callback(state, info)
     */
    onStateChange(cb) {
        this._stateListeners.push(cb);
        // Сразу сообщаем текущее состояние
        try { cb(this.state, null); } catch (e) { console.error(e); }
    }

    /**
     * Подписка на сообщения от Csound.
     * callback(text, level)  // level: 'info' | 'error'
     */
    onMessage(cb) {
        this._messageListeners.push(cb);
    }

    _setState(state, info = null) {
        if (this.state === state) return;
        this.state = state;
        //console.log(`[CsoundEngine] state → ${state}`, info || '');
        this._stateListeners.forEach(cb => {
            try { cb(state, info); } catch (e) { console.error(e); }
        });
    }

    _emitMessage(text, level = 'info') {
        const msg = String(text).trim();
        if (!msg) return;
        
        if (level === 'error') console.error('[Csound]', msg);
        else if (level === 'warn') console.warn('[Csound]', msg);
        //else console.log('[Csound]', msg);
        
        this._messageListeners.forEach(cb => {
            try { cb(msg, level); } catch (e) { console.error(e); }
        });
    }

    // ============================================
    // ЖИЗНЕННЫЙ ЦИКЛ
    // ============================================

    async init() {
        if (this.state === 'initializing') {
            console.warn('[CsoundEngine] Already initializing');
            return false;
        }
        if (this.state === 'running') {
            console.warn('[CsoundEngine] Already running');
            return true;
        }

        this.isRecompiling = false;
        this._setState('initializing');

        const t = { t0: performance.now() };
        const mark = (k) => { t[k] = Math.round(performance.now() - t.t0); };

        try {
            await this._destroyInstance();              mark('destroy');

            const { Csound } = await import(/* @vite-ignore */ CSOUND_CDN);
            mark('import');

            //this.instance = await Csound();             mark('createInstance');
            const audioOpts = this.audioOptions || {};
            this.instance = await Csound({
                buffer_frames: audioOpts.softwareBuffer || 512,
                hardware_buffer_frames: audioOpts.hardwareBuffer || 2048,
            });
            window.csound = this.instance;

            this._attachCsoundListeners();

            await this.instance.setOption('-odac');
            await this.instance.setOption('-M0');       mark('setOptions');
            await this.instance.setOption('-d');   
            await this.instance.setOption('-m0');     
            const orc = await this.system.csoundGen.generateOrc(); mark('generateOrc');

            const result = await this.instance.compileOrc(orc);    mark('compileOrc');
            if (result !== 0) {
                throw new Error(`ORC compilation failed (code ${result}). Check console for Csound messages.`);
            }

            const sco = this.system.csoundGen.generateSco();
            await this.instance.readScore(sco);         mark('readScore');

            await this.instance.start();                mark('start');

            this._setState('running');

            await this._resyncAllControls();            mark('resyncControls');
            await this.setChannel('bpm', this.system?.getBPM?.() ?? 120);
            await this.setChannel('mvol', this.system?.bottomBar?._uiToMvol?.(this.system.bottomBar._volume) ?? 1.0);
            mark('setChannels');

            if (this._ledChannels.size > 0) {
                if (this._ledPollInterval) {
                    clearInterval(this._ledPollInterval);
                    this._ledPollInterval = null;
                }
                this._ensureLedPolling();
            }

            if (this._scopeTables.size > 0) {
                if (this._scopePollInterval) {
                    clearInterval(this._scopePollInterval);
                    this._scopePollInterval = null;
                }
                this._ensureScopePolling();
            }

            console.log('[init timings]', t, 'orcLen=', orc.length);
            return true;

        } catch (error) {
            console.error('[CsoundEngine] Init error:', error);
            this._emitMessage(error.message || String(error), 'error');
            this.instance = null;
            this._setState('error', error.message);
            return false;

        } finally {
            this.isRecompiling = false;
        }
    }

    async stop() {
        if (this.state === 'idle') {
            //console.log('[CsoundEngine] Already stopped');
            return;
        }
        
        //console.log('[CsoundEngine] Stopping...');
        await this._destroyInstance();
        this._setState('idle');
    }

    async _destroyInstance() {
        if (!this.instance) return;
        try {
            if (typeof this.instance.terminateInstance === 'function') {
                await this.instance.terminateInstance();
            } else if (typeof this.instance.reset === 'function') {
                await this.instance.reset();
            }
        } catch (e) {
            console.warn('[CsoundEngine] Destroy error:', e);
        }
        window.csound = null;
        this.instance = null;
        // ⭐ Только буферы чистим, но НЕ таблицы — они "декларация" того, что должно быть в Csound
        this._scopeBuffers.clear();
        this._scopeVersions.clear();
    }

    // ============================================
    // ГОРЯЧАЯ ЗАМЕНА ORC
    // ============================================

    async recompile() {
        // ⭐ Разрешаем вызов из состояния 'error' — это путь восстановления после сбоя.
        if (!this.instance) {
            return this.init();
        }
        if (this.state !== 'running' && this.state !== 'error') {
            return this.init();
        }

        console.log('[CsoundEngine] Recompiling via reset + compileOrc...');
        const t = { t0: performance.now() };
        const mark = (k) => { t[k] = Math.round(performance.now() - t.t0); };
        this.isRecompiling = true;

        try {
            await this.instance.reset();                mark('reset');
            await this.instance.setOption('-odac');
            await this.instance.setOption('-M0');
            await this.instance.setOption('-d');        mark('setOptions');
            await this.instance.setOption('-m0');

            const audioOpts = this.audioOptions || {};
            if (audioOpts.softwareBuffer) {
                await this.instance.setOption(`-b=${audioOpts.softwareBuffer}`);
            }
            if (audioOpts.hardwareBuffer) {
                await this.instance.setOption(`-B=${audioOpts.hardwareBuffer}`);
            }

            const orc = await this.system.csoundGen.generateOrc(); 
            mark('generateOrc');

            // ⭐ ПРОВЕРЯЕМ РЕЗУЛЬТАТ compileOrc (точно так же, как в init)
            const compileResult = await this.instance.compileOrc(orc);
            mark('compileOrc');

            if (compileResult !== 0) {
                const msg = `ORC compilation failed (code ${compileResult}). Check console for Csound messages.`;
                console.error('[CsoundEngine]', msg);
                this._emitMessage(msg, 'error');
                this._setState('error', msg);
                return false; // ⚠️ Возвращаем false при ошибке
            }

            const sco = this.system.csoundGen.generateSco();
            await this.instance.readScore(sco);
            await this.instance.start();
            await this._resyncAllControls();            mark('resyncControls');
            await this.setChannel('bpm', this.system?.getBPM?.() ?? 120);
            await this.setChannel('mvol', this.system?.bottomBar?._uiToMvol?.(this.system.bottomBar._volume) ?? 1.0);
            mark('setChannels');

            if (this._ledChannels.size > 0) {
                if (this._ledPollInterval) {
                    clearInterval(this._ledPollInterval);
                    this._ledPollInterval = null;
                }
                this._ensureLedPolling();
            }

            if (this._scopeTables.size > 0) {
                if (this._scopePollInterval) {
                    clearInterval(this._scopePollInterval);
                    this._scopePollInterval = null;
                }
                this._ensureScopePolling();
            }

            const dt = Math.round(performance.now() - t.t0);
            console.log('[recompile timings]', t, 'orcLen=', orc.length);
            this.lastRecompileMs = dt;
            this.lastRecompileAt = Date.now();

            // ⭐ Если мы были в 'error', успешно возвращаемся в 'running'
            this._setState('running');
            return true;
        } catch (e) {
            // ⚠️ Убрали fallback на stop()+init(), который вызывал бесконечный цикл
            const msg = e?.message || String(e);
            console.error('[CsoundEngine] recompile failed:', msg);
            this._emitMessage(msg, 'error');
            this._setState('error', msg);
            return false;
        } finally {
            this.isRecompiling = false;
        }
    }

    /**
     * Переслать текущие значения всех control-каналов в Csound.
     * Нужно после recompile, потому что новый ORC видит каналы как 0.
     */
    async _resyncAllControls() {
        if (!this.isReady()) return;
        const system = this.system;
        if (!system?.components) return;
        
        const tasks = [];
        let count = 0;
        
        for (const panel of system.components) {
            if (panel.constructor.name !== 'Panel') continue;
            if (!panel.components) continue;
            
            for (const comp of panel.components) {
                if (!comp.csoundChannel) continue;
                
                const value = this._getControlValue(comp);
                tasks.push(
                    this.setChannel(comp.csoundChannel, value)
                        .then(() => { count++; })
                        .catch(e => console.warn(`[CsoundEngine] resync failed ${comp.csoundChannel}:`, e))
                );
            }
        }
        
        await Promise.all(tasks);
        console.log(`[CsoundEngine] 🔄 Resynced ${count} control(s)`);
    }

    /**
     * Достать текущее значение компонента в виде, который понимает Csound.
     */
    _getControlValue(comp) {
        const type = comp.constructor.name;
        
        // Если у компонента есть свой getValue — используем его
        if (typeof comp.getValue === 'function') {
            return comp.getValue();
        }
        
        // По типу компонента
        switch (type) {
            case 'ButtonText':
                return comp.isActive ? 1 : 0;
            case 'ButtonRadio':
            case 'ButtonFlat':
            case 'ButtonIncDec':
            case 'PartSelector':
                return comp.selectedIndex ?? comp.currentIndex ?? comp.value ?? 0;
            case 'Knob':
            case 'Slider':
            case 'LevelShift':
                return comp.value ?? comp.currentValue ?? 0;
        }
        
        // Fallback
        return comp.value ?? comp.currentValue ?? comp.selectedIndex ?? 0;
    }



    // ============================================
    // API ДЛЯ UI / КОМПОНЕНТОВ
    // ============================================

    isReady() {
        return this.instance !== null &&
               typeof this.instance.inputMessage === 'function';
    }

    /**
     * Отправить ноту через instr 4 (offline rendering в шаблоне).
     */
    async sendNote(note, duration = -1, velocity = 0.7) {
        if (!this.isReady()) {
            //console.warn('[CsoundEngine] Not ready, cannot send note');
            return false;
        }
        const midiNote = typeof note === 'string'
            ? this._noteToMidi(note)
            : Math.round(note);
        
        await this.instance.inputMessage(`i4 0 ${duration} ${midiNote}`);
        return true;
    }

    /**
     * Переслать MIDI-сообщение в Csound.
     * Csound читает его через midiin в instr 3,
     * который выставляет gkGate / gkNote.
     * @param {number} status
     * @param {number} data1
     * @param {number} data2
     */
    async midiMessage(status, data1, data2) {
        if (!this.isReady()) return false;
        if (typeof this.instance.midiMessage !== 'function') {
            console.warn('[CsoundEngine] midiMessage() not available on Csound instance');
            return false;
        }
        try {
            await this.instance.midiMessage(status, data1, data2);
            return true;
        } catch (e) {
            console.warn('[CsoundEngine] midiMessage failed:', e);
            return false;
        }
    }


    async showCurrentOrc() {
        const orc = await this.system.csoundGen.generateOrc();
        console.log('\n' + '='.repeat(60));
        console.log('🎵 CURRENT ORC:');
        console.log('='.repeat(60));
        console.log(orc);
        console.log('='.repeat(60) + '\n');
        return orc;
    }


    /**
     * Отправить произвольную команду Csound.
     */
    async sendMessage(msg) {
        if (!this.isReady()) return false;
        await this.instance.inputMessage(msg);
        return true;
    }

    /**
     * Установить значение control-канала.
     */
    async setChannel(name, value) {
        if (!this.isReady()) return false;
        if (typeof this.instance.setControlChannel !== 'function') {
            //console.warn('[CsoundEngine] setControlChannel not available');
            return false;
        }
        await this.instance.setControlChannel(name, value);
        return true;
    }

    /**
     * Получить значение control-канала.
     */
    async getChannel(name) {
        if (!this.isReady()) return null;
        if (typeof this.instance.getControlChannel !== 'function') return null;
        return await this.instance.getControlChannel(name);
    }

    // LED
        // ⭐ Зарегистрировать LED-канал
    registerLedChannel(name) {
        if (!name) return;
        this._ledChannels.add(name);
        this._ensureLedPolling();
    }

    // ⭐ Убрать LED-канал
    unregisterLedChannel(name) {
        if (!name) return;
        this._ledChannels.delete(name);
        delete this._ledValues[name];
    }

    // ⭐ Очистить все LED-каналы
    clearLedChannels() {
        this._ledChannels.clear();
        this._ledValues = {};
    }

    // ⭐ Получить текущее значение
    getLedValue(name) {
        return this._ledValues[name] || 0;
    }

    // ⭐ Запустить поллинг (если ещё не запущен)
    _ensureLedPolling() {
        if (this._ledPollInterval) return;
        
        this._ledPollInterval = setInterval(async () => {
            if (this.state !== 'running' || !this.isReady()) return;
            if (this._ledChannels.size === 0) return;
            
            for (const name of this._ledChannels) {
                try {
                    const v = await this.getChannel(name);
                    if (v !== null && v !== undefined) {
                        this._ledValues[name] = typeof v === 'number' ? v : 0;
                    }
                } catch (e) {
                    // тихо игнорируем
                }
            }
        }, 50);   // 20 Hz
    }


    // ============================================
    // SCOPE (осциллограф)
    // ============================================

    registerScopeTable(cableId, tableNum) {
        if (!cableId || tableNum === undefined || tableNum === null) return;
        this._scopeTables.set(cableId, tableNum);
        this._ensureScopePolling();
        console.log(`[CsoundEngine] 📊 Registered scope cable ${cableId.substr(0,8)} → table ${tableNum}`);
    }

    unregisterScopeTable(cableId) {
        if (!cableId) return;
        this._scopeTables.delete(cableId);
        this._scopeBuffers.delete(cableId);
        this._scopeVersions.delete(cableId); 
    }

    getScopeBuffer(cableId) {
        return this._scopeBuffers.get(cableId) || null;
    }

    clearScopeChannels() {
        this._scopeTables.clear();
        this._scopeBuffers.clear();
        this._scopeVersions.clear(); 
    }

    _ensureScopePolling() {
        if (this._scopePollInterval) return;

        this._scopePollInterval = setInterval(async () => {
            if (this.state !== 'running' || !this.isReady()) return;
            if (this._scopeTables.size === 0) return;

            for (const [cableId, tableNum] of this._scopeTables) {
                try {
                    const data = await this.instance.tableCopyOut(tableNum);
                    if (data) {
                        this._scopeBuffers.set(cableId, data);
                        // ⭐ версия растёт только при реальном обновлении буфера
                        this._scopeVersions.set(
                            cableId,
                            (this._scopeVersions.get(cableId) || 0) + 1,
                        );
                    }
                } catch (e) {
                    // тихо
                }
            }
        }, 33);   // ~30 Hz
    }

    getScopeVersion(cableId) {
        return this._scopeVersions.get(cableId) || 0;
    }

    // ============================================
    // ВНУТРЕННЕЕ
    // ============================================

    _noteToMidi(name) {
        // 'A4' → 69, 'C4' → 60, 'C#4' → 61, 'Db4' → 61
        const m = String(name).match(/^([A-Ga-g])(#|b)?(-?\d+)$/);
        if (!m) return 60;
        const semis = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
        const letter = m[1].toUpperCase();
        let midi = semis[letter] + (parseInt(m[3]) + 1) * 12;
        if (m[2] === '#') midi++;
        if (m[2] === 'b') midi--;
        return midi;
    }

    /**
     * Подписка на сообщения Csound.
     * v6.18.7: EventEmitter (.on) + есть messageCallback() в некоторых сборках.
     */
    _attachCsoundListeners() {
        const c = this.instance;
        if (!c) return;
        
        // Вариант 1: EventEmitter API
        if (typeof c.on === 'function') {
            try {
                c.on('message', (msg) => this._emitMessage(msg, 'info'));
                //console.log('[CsoundEngine] Attached message listener via .on()');
                return;
            } catch (e) {
                console.warn('[CsoundEngine] .on() failed:', e);
            }
        }
        
        // Вариант 2: messageCallback
        if (typeof c.messageCallback === 'function') {
            try {
                c.messageCallback((msg) => this._emitMessage(msg, 'info'));
                console.log('[CsoundEngine] Attached message listener via .messageCallback()');
                return;
            } catch (e) {
                console.warn('[CsoundEngine] .messageCallback() failed:', e);
            }
        }
        
        // Вариант 3: setMessageCallback
        if (typeof c.setMessageCallback === 'function') {
            try {
                c.setMessageCallback((msg) => this._emitMessage(msg, 'info'));
                console.log('[CsoundEngine] Attached message listener via .setMessageCallback()');
                return;
            } catch (e) {
                console.warn('[CsoundEngine] .setMessageCallback() failed:', e);
            }
        }
        
        console.warn('[CsoundEngine] No message listener API found');
    }
}