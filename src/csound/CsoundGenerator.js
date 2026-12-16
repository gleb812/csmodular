// src/csound/CsoundGenerator.js
import { libraryStore } from '../api/index.js';
const BASE_UDOS = ['led_rms.txt', 'mVU_rms.txt'];
export class CsoundGenerator {
    constructor() {
        // Множество инклудов (typeId)
        this.includes = new Set();
        
        // Активные модули с их данными
        this.modules = new Map(); // key: instanceId, value: moduleData
        
        // Счётчики шин для zakinit
        this._audioBusCount = 2;   // по умолчанию: 0 и 1 служебные
        this._controlBusCount = 2; // по умолчанию: 0 и 1 служебные
        
        // Активные кабели (для отслеживания)
        this._activeCables = [];

        this._converterBuses = {};   // key: `${cableId}_${inputId}` -> { type, sourceBus, bus }
        
        // маппинг кабель -> номер шины
        this._cableBusMap = {};      // cableId -> busNumber

        this._audioBusCounter = 2;   // следующий свободный номер для audio (voice)
        this._controlBusCounter = 2; // следующий свободный номер для control (voice)
        this._availableAudioBuses = [];   // освободившиеся audio номера (voice)
        this._availableControlBuses = []; // освободившиеся control номера (voice)

        // ⭐ FX bus counters (independent range, starts after all voice buses)
        this._audioFxBusCounter = 2;
        this._controlFxBusCounter = 2;
        this._audioFxBusCount   = 2;   // ← добавить
        this._controlFxBusCount = 2; 
        this._availableAudioFxBuses = [];
        this._availableControlFxBuses = [];

        // Шаблон Csound (будет обновляться динамически)      
        for (const udo of BASE_UDOS) this.includes.add(udo); 
        // ⭐ Scope tables
        this._scopeTables = new Map();      // cableId -> { tableNum, bus, isAudio }
        this._scopeTableCounter = 9000;

        // ⭐ UDO text cache (invalidation via invalidateUdoCache())
        this._udoTextCache = new Map();     // udoPath -> text | null

        // ⭐ Diagnostic counters (reset per generateOrc)
        this._fetchStats = { count: 0, ms: 0, byPath: {} };
        // ⭐ Polyphony (пока константа, потом из настроек)
        this._numVoices = 8;
        }

    // ════════════════════════════════════════════════════════════
    //  ⭐ ZAK/SIZE INVARIANT
    //  ────────────────────────────────────────────────────────────
    //  _audioBusCounter / _controlBusCounter — «следующий свободный».
    //  _audioBusCount  / _controlBusCount   — «сколько объявить в zakinit».
    //
    //  Инвариант: _count >= _counter  ВСЕГДА.
    //
    //  Каждый, кто двигает _counter, ОБЯЗАН синхронизировать _count.
    //  Места:
    //    • _assignBusNumberToCable  (новый кабель)
    //    • _allocateBus             (tap-шины индикаторов)
    //    • _prepareConverters       (K2A / A2K)
    //
    //  _updateZakInit() — только страховка: _count = max(_count, _counter).
    //  Не пересчитывает по кабелям (это ломало инвариант).
    // ════════════════════════════════════════════════════════════

    /**
     * Загрузить UDO по пути, как он хранится в this.includes.
     *  - "library/<lib>/<Name>.txt"  → libraryStore.loadUdo()
     *  - "led_rms.txt", "mVU_rms.txt" → fetch('/csound/modules/...')
     */
    async _loadUdoByPath(udoPath) {
        if (!udoPath) return null;

        if (this._udoTextCache.has(udoPath)) {
            return this._udoTextCache.get(udoPath);
        }

        const t0 = performance.now();
        let text = null;
        try {
            text = await this._loadUdoByPathUncached(udoPath);
        } finally {
            const dt = performance.now() - t0;
            this._fetchStats.count++;
            this._fetchStats.ms += dt;
            this._fetchStats.byPath[udoPath] = (this._fetchStats.byPath[udoPath] || 0) + dt;
        }

        this._udoTextCache.set(udoPath, text);
        return text;
    }

    async _loadUdoByPathUncached(udoPath) {
        // 1. Library module: "library/<lib>/<Name>.txt"
        const mLib = udoPath.match(/^library\/([^/]+)\/(.+)\.txt$/);
        if (mLib) {
            const [, lib, name] = mLib;
            try {
                const text = await libraryStore.loadUdo(lib, name);
                if (!text) {
                    console.warn(`⚠️ Library UDO not found: ${lib}/${name}`);
                }
                return text;
            } catch (e) {
                console.warn(`⚠️ Failed to load library UDO: ${lib}/${name}`, e);
                return null;
            }
        }

        // 2. Built-in UDO from public/csound/modules/
        try {
            const response = await fetch(`/csound/modules/${udoPath}`);
            if (!response.ok) return null;

            const text = await response.text();

            if (/<!DOCTYPE|<html[\s>]/i.test(text.slice(0, 200))) {
                console.warn(`⚠️ Got HTML instead of UDO for ${udoPath} — file missing`);
                return null;
            }

            return text;
        } catch (e) {
            console.warn(`⚠️ Failed to load UDO: ${udoPath}`, e);
            return null;
        }
    }

    /**
     * Invalidate cached UDO text and parsed variants.
     * @param {RegExp} [pattern] — only paths matching pattern; omit to clear all
     */
    invalidateUdoCache(pattern) {
        if (!pattern) {
            this._udoTextCache.clear();
            this._variantsCache = {};
            return;
        }
        for (const k of [...this._udoTextCache.keys()]) {
            if (pattern.test(k)) this._udoTextCache.delete(k);
        }
        if (this._variantsCache) {
            for (const k of Object.keys(this._variantsCache)) {
                if (pattern.test(k)) delete this._variantsCache[k];
            }
        }
    }
    async loadUdoContent(pathOrTypeId) {
        let path = String(pathOrTypeId);
        if (!path.endsWith('.txt')) path += '.txt';
        return this._loadUdoByPath(path);
    }

    async loadAllUdoContents() {
        const udoContents = [];
        for (const filename of this.includes) {
            const content = await this._loadUdoByPath(filename);
            if (content) udoContents.push(content);
        }
        return udoContents;
    }

    async generateOrc() {
        await this._loadVariantsForModules(); 
        this._prepareVariants();  
        this._prepareConverters();
        // ⭐ Scope code
        const scopeCode = this._generateScopeCode();
        // ⭐ 0. Собираем mapping ftgen (перед остальным)
        const mappingFtgens = await this._collectMappingFtgens();
        
        this._fetchStats = { count: 0, ms: 0, byPath: {} };
        const wtFtgens = this._collectWtFtgens();
        const wtDefaults = this._generateWtDefaults();
        const includesList = Array.from(this.includes).sort();
        const udoTexts = await Promise.all(
            includesList.map(p => this._loadUdoByPath(p))
        );

        const udoContents = udoTexts.map((content, i) => {
            if (content) return content;
            const filename = includesList[i];
            console.warn(`⚠️ UDO not available: ${filename}`);
            const opcodeName = filename.replace(/^.*\//, '').replace(/\.txt$/, '');
            return (
                `; UDO ${filename} not found\n` +
                `opcode ${opcodeName}, 0, 0\n` +
                `; empty\nendop`
            );
        });

        const udoString = udoContents.join('\n\n');

        const fs = this._fetchStats;
        console.log('[generateOrc] fetchStats:', {
            count: fs.count,
            totalMs: Math.round(fs.ms),
            slowest: Object.entries(fs.byPath)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([p, ms]) => `${p} — ${Math.round(ms)}ms`),
        });
        
        // ⭐ 2. Voice-модули: N копий instr 100..100+N-1, каждая со своим voiceId
        const numVoices = this._numVoices || 1;
        const voiceModuleList = Array.from(this.modules.values())
            .filter(m => m.layer === 'voice');

        let voiceInstrs = '';
        for (let v = 0; v < numVoices; v++) {
            const voiceModulesCode = voiceModuleList
                .map(m => this.formatModuleLine(m, v))
                .join('\n');
            // ⭐ scope — только для voice 0
            const scopeTables = (v === 0)
                ? scopeCode.voiceTables
                : '; scope: voice 0 only';
            voiceInstrs += `
    ;---------------------------------
    ; VOICE ${v}
    instr ${100 + v}
        ; --- voice modules ---
        ${voiceModulesCode || '; no voice modules'}
        ${scopeTables}
    endin
    `;
        }

        // ⭐ FX-модули (один instr 2)
        const fxModules = Array.from(this.modules.values())
            .filter(m => m.layer === 'fx')
            .map(m => this.formatModuleLine(m, 0, 'fx'))
            .join('\n');

        // ⭐ 3. Zakinit
        const zakinitString = this.getZakInitString();
        
        // ⭐ 4. ПОЛЬЗОВАТЕЛЬСКИЕ МОДУЛИ
        const userModulesCode = '';
        const ksmps = this.system?.csoundEngine?.audioOptions?.ksmps ?? 4;
        // ⭐ 5.Full ORC
        return `
    sr = 48000
    ksmps = ${ksmps}
    nchnls = 2
    0dbfs = 1.0

    gkBPM init 120
    gkMVOL init 1
    gaFX1 init 0 ; cleared in FXout
    gaFX2 init 0 ; cleared in FXout
    gaL init 0
    gaR init 0

    opcode K2Y, k, k
        kin xin
        kout = (kin > 0 ? 1 : 0)
        xout kout
    endop

    opcode A2O, a, a
        ; setksmps 1  ; ⭐ закомментировано для стабильности
        ain xin
        kin = k(ain)
        kout = (kin > 0 ? 1 : 0)
        xout a(kout)
    endop
    ; -------- converters (strict inputs) --------
    opcode K2A, 0, kk
        kzkIn, kzaOut xin
        kIn zkr kzkIn
        zaw a(kIn), kzaOut
    endop

    opcode A2K, 0, kk
        kzaIn, kzkOut xin
        aIn zar kzaIn
        zkw k(aIn), kzkOut
    endop

    gkNote init 64
    gkGate init 0
    ${zakinitString}
    massign 1,0
    massign 2,0
    massign 3,0
    massign 4,0
    massign 5,0

    giSin ftgen 1, 0, 16384, 10, 1
    ;giCos ftgen 11, 0, 16384, 11, 1, 1
    ;giTri ftgen 2, 0, 16384, 7, 0, 4096, 1, 8192, -1, 4096, 0
    ;giTriF ftgen 24, 0, 16384, 7, -1, 8192, 1, 8192, -1
    ;giSaw ftgen 3, 0, 16384, 7, 1, 16384, -1
    ;giSqr50 ftgen 4, 0, 16384, 7, 1, 8192, 1, 0, -1, 8192, -1
    ;giSqr25 ftgen 5, 0, 16384, 7, 1, 4096, 1, 0, -0.25, 12288, -0.25
    ;giSqr10 ftgen 6, 0, 16384, 7, 1, 1024, 1, 0, -0.0625, 15360, -0.0625
    ;giSq400 ftgen 21, 0, 16384, 7,1,41,1,0,0,16343,0
    ;giSq96 ftgen 22, 0, 16384, 7,1,1366,1,0,0,15018,0
    ;giSq16 ftgen 23, 0, 16384, 7,1,910,1,0,0,15474,0
    giWindow ftgen 24, 0, 16384, 20, 6 ; gaussian
    ;---------------------------------
    ; MAPPING TABLES (auto from value_maps.json)
    ${mappingFtgens}
    ;---------------------------------
    ; WAVETABLES (user-defined)
    ${wtFtgens}
    ${wtDefaults}
    ;---------------------------------
    ; SCOPE TABLES (oscilloscope ring buffers)
    ${scopeCode.ftgens}
    ;---------------------------------
    ; UDO section (inlined from /csound/modules/*.txt)
    ${udoString}
    ;---------------------------------
    ; VOICE AREA (instr 100..100+N-1)
    ${voiceInstrs}
    ;---------------------------------
    ; FX AREA
    instr 2
    ${fxModules || '; no fx modules'}
    ${scopeCode.fxTables}
    endin
    ;---------------------------------
    instr 5  ; GLOBAL 
        kBPM chnget "bpm"
        kBPM limit kBPM, 1, 300
        gkBPM = kBPM
        kMasterVol chnget "mvol"
        kMasterVol portk kMasterVol, 0.1
        ; MASTER DSP
        aL = gaL * kMasterVol
        aR = gaR * kMasterVol
        ; master limiter goes here
        outs aL, aR
        gaL = 0
        gaR = 0
    endin

    instr 6 
        kndx init 0
        if kndx < p4 then
            event "i", 100 + kndx, 0, -1, kndx
            kndx += 1
        else
            turnoff
        endif
    endin
    `;
    }

    generateSco() {
        const n = this._numVoices || 1;
        return `
    i2 0 [60*60*24*7]
    i5 0 [60*60*24*7]
    i6 0 [60*60*24*7] ${n}
    `;
    }

    /**
     * Извлечь имена mapping-таблиц из DSP-кода модуля.
     * Ищем строки вида:
     *   ;@ map FLTphs LFOlow
     */

    _generateWtDefaults() {
        const used = this.system?.wavetables || new Map();
        const lines = [];
        if (!used.has(1000)) {
            lines.push('giWt1000 ftgen 1000, 0, 4096, 10, 1');   // синус
        }
        for (let n = 1001; n <= 1127; n++) {
            if (used.has(n)) continue;
            lines.push(`giWt${n} ftgen ${n}, 0, 2, 2, 0, 0`);     // пустая
        }
        return lines.join('\n');
    }

    _extractMappingTablesFromUdo(udoText) {
        const names = [];
        if (!udoText) return names;
        
        // Ищем все вхождения ;@ map
        const regex = /^;\s*@\s*map\s+(.+)$/gm;
        let match;
        while ((match = regex.exec(udoText)) !== null) {
            const parts = match[1].trim().split(/\s+/);
            parts.forEach(p => {
                if (p) names.push(p);
            });
        }
        return names;
    }

    _collectWtFtgens() {
        const wt = this.system?.wavetables;
        if (!wt || wt.size === 0) return '; no wavetables';

        const lines = [];
        const nums = [...wt.keys()].sort((a, b) => a - b);
        for (const n of nums) {
            const t = wt.get(n);
            const size = t.size || this.system?.wavetableSize || 4096;
            const params = (t.params || []).join(', ');
            lines.push(`giWt${n} ftgen ${n}, 0, ${size}, ${t.gen}${params ? ', ' + params : ''}`);
        }
        return lines.join('\n');
    }

    async _collectMappingFtgens() {
        const usedNames = new Set();
        
        // 1. Для каждого модуля в патче — читаем его UDO-файл
        for (const moduleData of this.modules.values()) {
            const udoPath = moduleData.udoPath;
            if (!udoPath) continue;

            try {
                const udoText = await this._loadUdoByPath(udoPath);
                if (!udoText) continue;

                const names = this._extractMappingTablesFromUdo(udoText);
                names.forEach(n => usedNames.add(n));
            } catch (e) {
                console.warn(`⚠️ Could not read UDO ${udoPath}:`, e);
            }
        }
        console.log('🔍 usedNames from UDO files:', [...usedNames]);
        
        if (usedNames.size === 0) {
            return '; no mapping tables in use';
        }
        
        // 2. Достаём сами таблицы
        const mappingTables = this.system?.mappingTables;
        if (!mappingTables || mappingTables.getCount() === 0) {
            console.warn('⚠️ MappingTables not loaded');
            return '; mapping tables not loaded';
        }
        
        // 3. Генерируем ftgen
        const lines = [];
        let tableNumber = 2000;
        const sortedNames = [...usedNames].sort();
        
        for (const name of sortedNames) {
            const values = mappingTables.get(name);
            if (!values || !Array.isArray(values) || values.length === 0) {
                console.warn(`⚠️ Mapping table "${name}" empty or missing`);
                continue;
            }
            
            const valuesStr = values.join(', ');
            lines.push(`gi${name} ftgen ${tableNumber}, 0, ${values.length}, -2, ${valuesStr}`);
            console.log(`📊 ftgen ${tableNumber} ← "${name}" (${values.length} values)`);
            tableNumber++;
        }
        
        return lines.length > 0 ? lines.join('\n') : '; no mapping tables generated';
    }


    // ============================================
    // SCOPE (осциллограф)
    // ============================================

    addScopeTable(cable) {
        if (!cable) return null;
        if (this._scopeTables.has(cable.id)) {
            return this._scopeTables.get(cable.id).tableNum;
        }

        const bus = this._cableBusMap[cable.id];
        if (bus === undefined) {
            console.warn(`[CsoundGenerator] addScopeTable: cable ${cable.id} has no bus`);
            return null;
        }

        const isAudio = this._getCableType(cable) === 'audio';
        const tableNum = this._scopeTableCounter++;

        this._scopeTables.set(cable.id, { tableNum, bus, isAudio });
        console.log(`[CsoundGenerator] 📊 Scope table ${tableNum} ← cable ${cable.id.substr(0,8)} (bus ${bus}, ${isAudio ? 'audio' : 'control'})`);
        return tableNum;
    }

    removeScopeTable(cableId) {
        if (this._scopeTables.delete(cableId)) {
            console.log(`[CsoundGenerator] 📊 Removed scope table for cable ${cableId.substr(0,8)}`);
        }
    }

    getScopeTableNum(cableId) {
        return this._scopeTables.get(cableId)?.tableNum ?? null;
    }

    _generateScopeCode() {
        if (this._scopeTables.size === 0) {
            return { ftgens: '; no scope tables', voiceTables: '', fxTables: '' };
        }

        const ftgenLines = [];
        const voiceLines = [];
        const fxLines = [];

        for (const [cableId, info] of this._scopeTables) {
            ftgenLines.push(`giScope_${info.tableNum} ftgen ${info.tableNum}, 0, 8192, 2, 0`);

            const cable = this._activeCables.find(c => c.id === cableId);
            const layer = cable?.fromJack?.parentModule?.layer || 'voice';

            // ⭐ local bus → absolute zak bus (with layer + voiceId=0)
            // - voice scope: voice 0 only (bus shift = 0)
            // - fx scope: fx range (base after all voice buses)
            const absBus = this._busNumber(
                info.bus,
                info.isAudio ? 'audio' : 'control',
                0,
                layer,
            );

            const lines = [];

            // k-rate phasor: за 4096 k-блоков проходит 0..1
            // krate = sr/ksmps, поэтому частота = (sr/ksmps) / 4096
            lines.push(`aScopeIdx_${info.tableNum} phasor (sr / ksmps) / 4096`);

            if (info.isAudio) {
                lines.push(`aScopeSig_${info.tableNum} zar ${absBus}`);
                lines.push(`tablew aScopeSig_${info.tableNum}, aScopeIdx_${info.tableNum}, ${info.tableNum}, 1`);
            } else {
                lines.push(`kScopeSig_${info.tableNum} zkr ${absBus}`);
                lines.push(`tablew kScopeSig_${info.tableNum}, k(aScopeIdx_${info.tableNum}), ${info.tableNum}, 1`);
            }

            if (layer === 'fx') fxLines.push(...lines);
            else voiceLines.push(...lines);
        }

        return {
            ftgens: ftgenLines.join('\n'),
            voiceTables: voiceLines.length ? voiceLines.join('\n') : '; no voice scope tables',
            fxTables: fxLines.length ? fxLines.join('\n') : '; no fx scope tables',
        };
    }

    addCable(cable) {
        this._activeCables.push(cable);
        // ⭐ Назначаем номер шины
        this._assignBusNumberToCable(cable);
        this._updateZakInit();
        this.log(`🔌 Added cable, zakinit updated`);
    }

    _prepareConverters() {
        this._converterBuses = {};
    
        let found = 0;
        
        for (const moduleData of this.modules.values()) {
            const panel = this.getPanelById(moduleData.instanceId);
            if (!panel) continue;
            
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[moduleData.typeId];
            if (!moduleDef) continue;
            
            const inputIds = moduleDef.inputs || [];
            
            for (const inputId of inputIds) {
                const cable = this._findCableForPort(moduleData.instanceId, inputId, 'input');
                if (!cable) continue;
                
                // ⭐ Csound-rate источника (logic/logicAudio схлопываются в control/audio)
                const sourceRate = this._getCableType(cable);   // 'audio' | 'control'
                
                const inputComp = panel.components.find(
                    c => String(c.id) === String(inputId)
                );
                // ⭐ Csound-rate приёмника
                const inputRate = (inputComp?.type === 'audio' || inputComp?.type === 'logicAudio')
                                  ? 'audio'
                                  : 'control';
                
                // ⭐ Если rate совпадает — конвертер не нужен
                // (logic ↔ logicAudio, control ↔ logic, audio ↔ logicAudio)
                if (sourceRate === inputRate) continue;
                
                let convType;
                if (sourceRate === 'control' && inputRate === 'audio') {
                    convType = 'K2A';
                } else if (sourceRate === 'audio' && inputRate === 'control') {
                    convType = 'A2K';
                } else {
                    console.warn(`[CsoundGenerator] Unsupported conversion: ${sourceRate} → ${inputRate}`);
                    continue;
                }
                
                const sourceBus = this._cableBusMap[cable.id];
                if (sourceBus === undefined) {
                    console.warn(`[CsoundGenerator] Cable ${cable.id.substr(0, 8)} has no bus`);
                    continue;
                }
                
                const layer = moduleData.layer || 'voice';
                let newBus;
                if (layer === 'fx') {
                    if (inputRate === 'audio') {
                        newBus = this._audioFxBusCounter++;
                        this._audioFxBusCount = this._audioFxBusCounter;
                    } else {
                        newBus = this._controlFxBusCounter++;
                        this._controlFxBusCount = this._controlFxBusCounter;
                    }
                } else {
                    if (inputRate === 'audio') {
                        newBus = this._audioBusCounter++;
                        this._audioBusCount = this._audioBusCounter;
                    } else {
                        newBus = this._controlBusCounter++;
                        this._controlBusCount = this._controlBusCounter;
                    }
                }
                
                const key = `${cable.id}_${inputId}`;
                this._converterBuses[key] = {
                    type: convType,
                    sourceBus,
                    bus: newBus,
                };
                
                found++;
                console.log(`[CsoundGenerator] Converter: ${convType} (src: ${sourceRate}-bus ${sourceBus} → dst: ${inputRate}-bus ${newBus}) (module ${moduleData.instanceName}/${inputId})`);
            }
        }
        
        console.log(`[CsoundGenerator] _prepareConverters: found ${found} converter(s)`);
    }
    
    /**
     * Назначить номер шины кабелю.
     * ⭐ Синхронизирует _audioBusCount / _controlBusCount при выдаче нового номера.
     */
    _assignBusNumberToCable(cable) {
        if (this._cableBusMap[cable.id] !== undefined) return;

        // Layer: from source jack's parent module
        const layer = cable.fromJack?.parentModule?.layer || 'voice';

        // Shared output: reuse existing bus for cables from same output jack
        const outputJack = cable.fromJack;
        if (outputJack) {
            const existingCable = this._activeCables.find(c =>
                c.fromJack === outputJack &&
                c.id !== cable.id &&
                this._cableBusMap[c.id] !== undefined
            );
            if (existingCable) {
                this._cableBusMap[cable.id] = this._cableBusMap[existingCable.id];
                return;
            }
        }

        const cableType = this._getCableType(cable);
        let busNumber;

        if (layer === 'fx') {
            if (cableType === 'audio') {
                if (this._availableAudioFxBuses.length > 0) {
                    this._availableAudioFxBuses.sort((a, b) => a - b);
                    busNumber = this._availableAudioFxBuses.shift();
                } else {
                    busNumber = this._audioFxBusCounter++;
                    this._audioFxBusCount = this._audioFxBusCounter;
                }
            } else {
                if (this._availableControlFxBuses.length > 0) {
                    this._availableControlFxBuses.sort((a, b) => a - b);
                    busNumber = this._availableControlFxBuses.shift();
                } else {
                    busNumber = this._controlFxBusCounter++;
                    this._controlFxBusCount = this._controlFxBusCounter;
                }
            }
        } else {
            // voice (as before)
            if (cableType === 'audio') {
                if (this._availableAudioBuses.length > 0) {
                    this._availableAudioBuses.sort((a, b) => a - b);
                    busNumber = this._availableAudioBuses.shift();
                } else {
                    busNumber = this._audioBusCounter++;
                    this._audioBusCount = this._audioBusCounter;
                }
            } else {
                if (this._availableControlBuses.length > 0) {
                    this._availableControlBuses.sort((a, b) => a - b);
                    busNumber = this._availableControlBuses.shift();
                } else {
                    busNumber = this._controlBusCounter++;
                    this._controlBusCount = this._controlBusCounter;
                }
            }
        }

        this._cableBusMap[cable.id] = busNumber;
    }

    getBusNumberForCable(cable) {
        return this._cableBusMap[cable.id];
    }
    
    removeCable(cable) {
        const index = this._activeCables.indexOf(cable);
        if (index > -1) {
            this._activeCables.splice(index, 1);
            
            // ⭐ Освобождаем номер шины для переиспользования
            if (this._cableBusMap[cable.id] !== undefined) {
                const busNumber = this._cableBusMap[cable.id];
                const cableType = this._getCableType(cable);
                
                // Проверяем, не использует ли этот номер другой кабель (от того же выхода)
                const isShared = this._activeCables.some(c => 
                    c.id !== cable.id && 
                    this._cableBusMap[c.id] === busNumber
                );
                
                if (!isShared) {
                    // Номер больше не используется → добавляем в доступные
                    if (cableType === 'audio') {
                        this._availableAudioBuses.push(busNumber);
                    } else {
                        this._availableControlBuses.push(busNumber);
                    }
                    this.log(`🔢 Bus ${busNumber} freed (${cableType})`);
                }
                
                delete this._cableBusMap[cable.id];
                // ⭐ Убираем scope-таблицу этого кабеля
                this.removeScopeTable(cable.id);
            }
            
            this._updateZakInit();
            this.log(`🔌 Removed cable, zakinit updated`);
        }
    }
    
    /**
     * ⭐ Сбрасывает счётчики и _available* (иначе «залипшие» номера).
     */
    clearCables() {
        this._activeCables = [];
        this._cableBusMap = {};
        this._availableAudioBuses = [];
        this._availableControlBuses = [];
        this._availableAudioFxBuses = [];
        this._availableControlFxBuses = [];
        this._audioBusCounter = 2;
        this._controlBusCounter = 2;
        this._audioFxBusCounter = 2;
        this._controlFxBusCounter = 2;
        this._audioBusCount = 2;
        this._controlBusCount = 2;
        this._audioFxBusCount = 2;
        this._controlFxBusCount = 2;
        this._updateZakInit();
        this.log(`🔌 All cables cleared, zakinit reset`);
    }
    
    _updateZakInit() {
        this._audioBusCount   = Math.max(this._audioBusCount   || 2, this._audioBusCounter   || 2);
        this._controlBusCount = Math.max(this._controlBusCount || 2, this._controlBusCounter || 2);
        this._audioFxBusCount   = Math.max(this._audioFxBusCount   || 2, this._audioFxBusCounter   || 2);
        this._controlFxBusCount = Math.max(this._controlFxBusCount || 2, this._controlFxBusCounter || 2);
    }
    
    _getCableType(cable) {
        // ⭐ 1. ПРИОРИТЕТ: тип источника с учётом варианта
        const sourceType = this._resolveSourceType(cable);
        if (sourceType === 'audio' || sourceType === 'logicAudio') return 'audio';
        if (sourceType === 'control' || sourceType === 'logic') return 'control';
        
        // ⭐ 2. Fallback: тип приёмника
        const destType = cable.toJack?.type;
        if (destType === 'audio' || destType === 'logicAudio') return 'audio';
        if (destType === 'control' || destType === 'logic') return 'control';
        
        // ⭐ 3. Совсем fallback: по цвету (старое поведение)
        const color = cable.getDisplayColor ? cable.getDisplayColor() : cable.color;
        const audioColors = ['#ef4444', '#ff0000', '#ff4444', '#ff6b6b', '#ff8800', '#ffa500', '#ff8c00', '#f97316'];
        const controlColors = ['#3b82f6', '#0000ff', '#4488ff', '#fde047', '#ffff00', '#ffd93d', '#ffdd57'];
        
        if (!color) return 'audio';
        const colorLower = color.toLowerCase();
        for (const c of audioColors) if (colorLower === c.toLowerCase()) return 'audio';
        for (const c of controlColors) if (colorLower === c.toLowerCase()) return 'control';
        
        return 'audio';
    }
    
    getZakInitString() {
        const V = this._numVoices || 1;
        const voiceAudio = V * ((this._audioBusCount   || 2) - 2);
        const voiceCtrl  = V * ((this._controlBusCount || 2) - 2);
        const fxAudio    = (this._audioFxBusCount   || 2) - 2;
        const fxCtrl     = (this._controlFxBusCount || 2) - 2;
        const totalAudio = 2 + voiceAudio + fxAudio;
        const totalCtrl  = 2 + voiceCtrl  + fxCtrl;
        return `zakinit ${totalAudio}, ${totalCtrl}`;
    }
    /**
     * Для каждого модуля в патче — читает его UDO, парсит variants,
     * сохраняет в moduleDef (moduleFactory.moduleRegistry[typeId]).
     * Кэширует по udoPath.
     */
    async _loadVariantsForModules() {
        if (!this._variantsCache) this._variantsCache = {};
        
        for (const moduleData of this.modules.values()) {
            const { typeId, udoPath } = moduleData;
            if (!udoPath || !typeId) continue;
            
            // Кэш — не перечитываем один и тот же файл
            let variants = this._variantsCache[udoPath];
            if (variants === undefined) {
                try {
                    const udoText = await this._loadUdoByPath(udoPath);
                    if (!udoText) {
                        this._variantsCache[udoPath] = null;
                        continue;
                    }
                    variants = this._parseVariants(udoText);
                    this._variantsCache[udoPath] = variants;
                } catch (e) {
                    console.warn(`[CsoundGenerator] variants load failed: ${udoPath}`, e);
                    this._variantsCache[udoPath] = null;
                    continue;
                }
            }
         
            // Сохраняем в moduleDef
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[typeId];
            if (moduleDef && variants) {
                moduleDef.variants = variants.variants;
                moduleDef.defaultSuffix = variants.defaultSuffix;
                moduleDef.strict = variants.strict;
            }
        }
    }

    _prepareVariants() {
        // 1. Сброс — все модули в дефолт
        for (const moduleData of this.modules.values()) {
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[moduleData.typeId];
            if (!moduleDef?.variants || moduleDef.variants.length < 2) {
                moduleData._activeVariant = null;
                continue;
            }
            moduleData._activeVariant = moduleDef.defaultSuffix || 'k';
        }
        
        // 2. Итерация до стабилизации
        const MAX_ITER = 20;
        let iter = 0;
        let changed = true;
        
        while (changed && iter < MAX_ITER) {
            changed = false;
            iter++;
            
            for (const moduleData of this.modules.values()) {
                const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[moduleData.typeId];
                if (!moduleDef?.variants || moduleDef.variants.length < 2) continue;
                
                const inputIds = moduleDef.inputs || [];
                const strict = moduleDef.strict || [];
                const defaultSuffix = moduleDef.defaultSuffix || 'k';
                
                // Ищем audio-кабель на триггерном входе
                let forceAudio = false;
                
                for (let i = 0; i < inputIds.length; i++) {
                    if (strict[i] === 1) continue;
                    
                    const inputId = inputIds[i];
                    const cable = this._findCableForPort(moduleData.instanceId, inputId, 'input');
                    if (!cable) continue;
                    
                    // ⭐ Тип источника с учётом активного варианта модуля-источника
                    const sourceType = this._resolveSourceType(cable);
                    
                    if (sourceType === 'audio') {
                        forceAudio = true;
                        break;
                    }
                }
                
                // Желаемый режим
                let desiredSuffix = defaultSuffix;
                if (forceAudio) {
                    const targetVariant = moduleDef.variants.find(v => v.suffix === 'a');
                    if (targetVariant) desiredSuffix = 'a';
                }
                
                // Если изменилось — фиксируем
                if (moduleData._activeVariant !== desiredSuffix) {
                    moduleData._activeVariant = desiredSuffix;
                    changed = true;
                }
            }
        }
        
        if (iter > 1) {
            console.log(`[CsoundGenerator] _prepareVariants: стабилизировано за ${iter} итераций`);
        }
        
        // Лог переключённых
        let switched = 0;
        for (const moduleData of this.modules.values()) {
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[moduleData.typeId];
            if (!moduleDef?.variants || moduleDef.variants.length < 2) continue;
            const def = moduleDef.defaultSuffix || 'k';
            if (moduleData._activeVariant && moduleData._activeVariant !== def) {
                switched++;
            }
        }
        if (switched > 0) {
            console.log(`[CsoundGenerator] _prepareVariants: ${switched} module(s) switched from default`);
        }
    }

    _resolveSourceType(cable) {
        const fromJack = cable.fromJack;
        if (!fromJack) return 'audio';

        const t = fromJack.type || 'audio';

        // logic-семейство — как есть
        if (t === 'logic' || t === 'logicAudio') return t;

        // ⭐ Если джек источника уже 'audio' — доверяем цвету, не перепроверяем вариант.
        //    Иначе audio-выход источника с default 'k' читается как 'control',
        //    и получатель не переключается на 'a' (замкнутый круг при порядке Map).
        if (t === 'audio') return 'audio';

        // t === 'control' — проверяем, не audio ли источник по варианту
        const sourcePanel = fromJack.parentModule;
        if (!sourcePanel) return 'control';

        const sourceModuleData = [...this.modules.values()]
            .find(m => m.instanceId === sourcePanel.jsonId);

        if (sourceModuleData) {
            const sourceDef = this.system?.moduleFactory?.moduleRegistry?.[sourceModuleData.typeId];
            if (sourceDef?.variants && sourceDef.variants.length > 1) {
                const active = sourceModuleData._activeVariant || sourceDef.defaultSuffix || 'k';
                return active === 'a' ? 'audio' : 'control';
            }
        }
        return 'control';
    }

/**
 * Найти кабель, подключенный к порту (входу)
 */
    _findCableForPort(moduleId, componentId, direction) {
        const targetId = parseInt(componentId);
        
        for (const cable of this._activeCables) {
            const jack = direction === 'input' ? cable.toJack : cable.fromJack;
            if (!jack) continue;
            
            let parentId = jack.parentModule?.jsonId || jack.parentModule?.moduleId;
            if (!parentId && jack.module) {
                parentId = jack.module.jsonId || jack.module.moduleId;
            }
            if (!parentId && jack.parent) {
                parentId = jack.parent.jsonId || jack.parent.moduleId;
            }
            
            if (parentId !== moduleId) continue;
            
            // ⭐ Сравниваем по ID компонента
            if (parseInt(jack.id) === targetId) {
                return cable;
            }
        }
        return null;
    }

    addModule(moduleData) {
        const { 
            typeId,           // ключ в moduleRegistry (уже не numericTypeId)
            instanceId,       
            instanceName,     
            layer,            
            parameters = [],  
            mode = [],        
            defaultParams = [],
            defaultMode = [], 
            inlets = 1,       
            outlets = 1,   
            isUser = false  
        } = moduleData;

        // ⭐ Библиотека модуля — из definition (проставляется ModuleFactory.loadModule).
        //    Fallback 'user' для старых регистраций (preloadStatuses в DEV и т.п.)
        const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[typeId];
        const lib = moduleDef?.library || (isUser ? 'user' : 'user');

        // ⭐ UDO-путь: "library/<lib>/<Name>.txt"
        const filename = `library/${lib}/${typeId}.txt`;        

        if (!this.includes.has(filename)) {
            this.includes.add(filename);
        }
        // Сохраняем модуль с правильным typeId
        const moduleKey = `${instanceName}_${instanceId}`;
        this.modules.set(moduleKey, {
            typeId,
            instanceId,
            instanceName,
            layer,
            parameters,
            mode,
            defaultParams,
            defaultMode,
            inlets,
            outlets,
            isUser,
            udoPath: filename,
        });
    }
    
    removeModule(instanceId, instanceName, typeId, layer) {
        const moduleKey = `${instanceName}_${instanceId}`;
        
        if (!this.modules.has(moduleKey)) {
            this.log(`⚠️ Module not found: ${moduleKey}`, 'dim');
            return false;
        }
        
        // ⭐ Получаем udoPath ДО удаления
        const removedModule = this.modules.get(moduleKey);
        const udoPath = removedModule?.udoPath;
        
        this.modules.delete(moduleKey);
        this.log(`🗑️ Removed module: ${moduleKey}`);
        
        // ⭐ Проверяем, используется ли ещё этот UDO
        const pathStillUsed = Array.from(this.modules.values())
            .some(m => m.udoPath === udoPath);
        
        if (!pathStillUsed && udoPath) {
            this.includes.delete(udoPath);
            this.log(`📄 Removed include: ${udoPath}`);
        }
        
        return true;
    }
    
    async generateFullCsd() {
        const orc = await this.generateOrc();
        return `<CsoundSynthesizer>
    <CsOptions>
    -odac -d -m16
    </CsOptions>
    <CsInstruments>
    ${orc}
    </CsInstruments>
    <CsScore>
    i2 0 [60*60*24*7]
    i5 0 [60*60*24*7]
    i6 0 [60*60*24*7] ${this._numVoices || 1}
    </CsScore>
    </CsoundSynthesizer>`;
    }
    
    formatModuleLine(module, voiceId = 0, layer = 'voice') {
        const {
            instanceName,
            instanceId,
            parameters = [],
            mode = [],
            defaultParams = [],
            defaultMode = [],
            inlets,
            outlets,
            typeId,
            numericTypeId
        } = module;

        const panel = this.getPanelById(instanceId);
        const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[typeId];

        // ⭐ Имя модуля (opcode)
        let moduleName = typeId;
        if (moduleDef && moduleDef.type) {
            moduleName = moduleDef.type;
        }

        // ⭐ Суффикс добавляем при наличии defaultSuffix, даже если варианта одна:
        //    opcode в UDO может называться <type>_<suffix> (например TestOsc_k).
        if (moduleDef?.variants?.length > 0 && moduleDef.defaultSuffix) {
            const suffix = module._activeVariant || moduleDef.defaultSuffix;
            moduleName = `${moduleDef.type}_${suffix}`;
        }

        const inputIds = moduleDef?.inputs || [];
        const outputIds = moduleDef?.outputs || [];

        // ⭐ 1. inletBuses — { bus, type } для каждого входа
        const inletBuses = inputIds.map(id => {
            const cable = this._findCableForPort(instanceId, id, 'input');
            if (!cable) return { bus: 1, type: 'control' }; // fallback: служебная control-шина

            const sourceBus = this._cableBusMap[cable.id];
            if (sourceBus === undefined) return { bus: 1, type: 'control' };

            const convKey = `${cable.id}_${id}`;
            const conv = this._converterBuses[convKey];
            if (conv) {
                // conv.bus — это шина результата конвертера.
                // K2A: control → audio, значит результат audio.
                // A2K: audio → control, значит результат control.
                const resultType = (conv.type === 'K2A') ? 'audio' : 'control';
                return { bus: conv.bus, type: resultType };
            }

            // Без конвертера — тип шины = тип источника (audio/control)
            const cableType = this._getCableType(cable);
            return { bus: sourceBus, type: cableType };
        });

        // ⭐ 2. outletBuses — { bus, type } для каждого выхода
        const outletBuses = outputIds.map((id, idx) => {
            // Тип шины = тип выходного джека (audio/control)
            const outComp = panel?.components.find(c => String(c.id) === String(id));
            const outType = this._normalizeJackType(outComp);

            const cables = this._findCablesForOutput(instanceId, id);
            if (cables.length > 0) {
                const busNumber = this._cableBusMap[cables[0].id];
                if (busNumber !== undefined) return { bus: busNumber, type: outType };
            }
            return { bus: 0, type: outType };
        });

        // ⭐ 3. Индикаторы: LED и MiniVU
        const leds = (panel?.components || []).filter(c => c.constructor.name === 'LED');
        const mvus = (panel?.components || []).filter(c => c.constructor.name === 'MiniVU');

        // Карта tap-точек: ключ = `${dir}:${componentId}` → { bus, type, a2kBus }
        // dir = 'output' | 'input'
        const taps = new Map();

        // 3a. Обрабатываем Output-индикаторы: гарантируем tap-шину
        const handleOutputTap = (srcComp, srcIndex) => {
            const key = `output:${srcComp.id}`;
            if (taps.has(key)) return taps.get(key);

            const outType = this._normalizeJackType(srcComp);
            let busInfo = outletBuses[srcIndex];

            if (!busInfo || busInfo.bus === 0) {
                // Нет кабеля — выделяем tap-шину того же типа, что Output
                const busType = (outType === 'audio') ? 'audio' : 'control';
                const newBus = this._allocateBus(busType, layer);
                outletBuses[srcIndex] = { bus: newBus, type: busType };
                busInfo = outletBuses[srcIndex];
            }

            const tap = { bus: busInfo.bus, type: outType, a2kBus: null };
            taps.set(key, tap);
            return tap;
        };

        // 3b. Обрабатываем Input-индикаторы: берём inletBuses[srcIndex]
        //     Если кабеля нет (inletBuses = 1) — индикатор не генерируем.
        const handleInputTap = (srcComp, srcIndex) => {
            const key = `input:${srcComp.id}`;
            if (taps.has(key)) return taps.get(key);

            // Проверяем, есть ли реальный кабель на этот вход
            const cable = this._findCableForPort(instanceId, srcComp.id, 'input');
            if (!cable) return null; // нет кабеля — индикатор пропускаем

            const busInfo = inletBuses[srcIndex];
            if (!busInfo || busInfo.bus === 1) return null; // fallback-шина — пропускаем

            const inType = this._normalizeJackType(srcComp);
            const tap = { bus: busInfo.bus, type: inType, a2kBus: null };
            taps.set(key, tap);
            return tap;
        };

        // 3c. Регистрируем все tap-точки, на которые ссылаются индикаторы
        for (const ind of [...leds, ...mvus]) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src) continue;
            if (src.dir === 'output') handleOutputTap(src.comp, src.index);
            else handleInputTap(src.comp, src.index);
        }

        // 3d. Для LED на audio-tap выделяем A2K (один раз на точку)
        for (const ind of leds) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src) continue;
            const key = `${src.dir}:${src.comp.id}`;
            const tap = taps.get(key);
            if (!tap) continue;
            if (tap.type === 'audio' && tap.a2kBus === null) {
                tap.a2kBus = this._allocateBus('control', layer);
            }
            // control/logic → LED читает tap.bus напрямую
        }

        // ⭐ 4. chnget для параметров
        const hasParamsField = Array.isArray(moduleDef?.params);
        const paramIds = hasParamsField ? moduleDef.params : [];

        const chngetLines = [];
        const paramArgs = [];   // ⭐ объявлены ОДИН РАЗ до всех ветвей

        if (paramIds.length > 0) {
            // chnget-путь: новые модули с параметрами
            paramIds.forEach(compId => {
                const comp = panel?.components.find(
                    c => String(c.id) === String(compId)
                );
                if (!comp) {
                    console.warn(`  ⚠️ Param id=${compId} not found in panel`);
                    paramArgs.push('0');
                    return;
                }
                const channelName = `module_${instanceName}_${instanceId}_${compId}`;
                const varName = `k_${instanceName}_${instanceId}_${compId}`;
                chngetLines.push(`${varName} chnget "${channelName}"`);
                paramArgs.push(varName);
            });
        } else if (hasParamsField) {
            // ⭐ params: [] — явно нет параметров. НЕ fallback.
            // paramArgs остаётся [] — в вызов уйдут только inlets + outlets.
        } else {
            // legacy: у модуля нет поля params вообще
            const paramsToUse = parameters.length > 0 ? parameters : defaultParams;
            paramsToUse.forEach(p => paramArgs.push(String(p)));
        }

        // ⭐ 5. mode (как раньше)
        const modeArgs = [];
        const modeToUse = mode.length > 0 ? mode : defaultMode;
        modeToUse.forEach(m => modeArgs.push(String(m)));

        // ⭐ 6. Вызов opcode — номера шин через _busNumber
        // ⭐ если moduleDef.needsVoiceId — последним аргументом идёт voiceId
        const extraArgs = (moduleDef?.needsVoiceId === true)
            ? [String(voiceId)]
            : [];

        const allArgs = [
            ...paramArgs,
            ...modeArgs,
            ...inletBuses.map(b => String(this._busNumber(b.bus, b.type, voiceId, layer))),
            ...outletBuses.map(b => String(this._busNumber(b.bus, b.type, voiceId, layer))),
            ...extraArgs,
        ];
        const callLine = `${moduleName} ${allArgs.join(', ')}`;

        // ⭐ 7. Конвертеры — sourceBus и bus со сдвигом по типу
        const converterLines = [];
        for (const id of inputIds) {
            const cable = this._findCableForPort(instanceId, id, 'input');
            if (!cable) continue;
            const convKey = `${cable.id}_${id}`;
            const conv = this._converterBuses[convKey];
            if (!conv) continue;
            // K2A: source = control, result = audio
            // A2K: source = audio,   result = control
            const srcType    = (conv.type === 'K2A') ? 'control' : 'audio';
            const resultType = (conv.type === 'K2A') ? 'audio'   : 'control';
            const srcBus    = this._busNumber(conv.sourceBus, srcType,    voiceId, layer);
            const resultBus = this._busNumber(conv.bus,       resultType, voiceId, layer);
            converterLines.push(`${conv.type} ${srcBus}, ${resultBus}`);
        }

        // ⭐ 8. A2K для LED на Input (до callLine — сигнал уже в inletBuses)
        const tapA2KInputLines = [];
        for (const ind of leds) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src || src.dir !== 'input') continue;
            const tap = taps.get(`input:${src.comp.id}`);
            if (!tap || tap.type !== 'audio' || tap.a2kBus === null) continue;
            const srcBus = this._busNumber(tap.bus, 'audio', voiceId, layer);
            const dstBus = this._busNumber(tap.a2kBus, 'control', voiceId, layer);
            const line = `A2K ${srcBus}, ${dstBus}`;
            if (!tapA2KInputLines.includes(line)) {
                tapA2KInputLines.push(line);
            }
        }

        // ⭐ 9. A2K для LED на Output (после callLine — opcode уже записал в tap.bus)
        const tapA2KOutputLines = [];
        for (const ind of leds) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src || src.dir !== 'output') continue;
            const tap = taps.get(`output:${src.comp.id}`);
            if (!tap || tap.type !== 'audio' || tap.a2kBus === null) continue;
            const srcBus = this._busNumber(tap.bus, 'audio', voiceId, layer);
            const dstBus = this._busNumber(tap.a2kBus, 'control', voiceId, layer);
            const line = `A2K ${srcBus}, ${dstBus}`;
            if (!tapA2KOutputLines.includes(line)) {
                tapA2KOutputLines.push(line);
            }
        }

        // ⭐ 10. Строки LED
        const ledLines = [];
        for (const led of leds) {
            const src = this._resolveIndicatorSource(panel, led, inputIds, outputIds);
            if (!src) continue;
            const tap = taps.get(`${src.dir}:${src.comp.id}`);
            if (!tap) continue;

            let bus;
            if (tap.type === 'audio') {
                if (tap.a2kBus === null) continue;
                // a2kBus — control-шина (результат A2K)
                bus = this._busNumber(tap.a2kBus, 'control', voiceId, layer);
            } else {
                // control-шина напрямую
                bus = this._busNumber(tap.bus, 'control', voiceId, layer);
            }

            const channelName = `led_${instanceName}_${instanceId}_${led.id}`;
            const ledType = led.ledType || 'rms';
            ledLines.push(`led_${ledType} ${bus}, "${channelName}"`);
        }

        // ⭐ 11. Строки MiniVU (только audio)
        const mvuLines = [];
        for (const mvu of mvus) {
            const src = this._resolveIndicatorSource(panel, mvu, inputIds, outputIds);
            if (!src) continue;
            const tap = taps.get(`${src.dir}:${src.comp.id}`);
            if (!tap) continue;

            if (tap.type !== 'audio') {
                console.warn(
                    `[CsoundGenerator] MiniVU id=${mvu.id} (module ${instanceName}/${instanceId}) ` +
                    `hangs on ${tap.type} ${src.dir}, MiniVU only supports audio — skipped`
                );
                continue;
            }

            const channelName = `mvu_${instanceName}_${instanceId}_${mvu.id}`;
            const bus = this._busNumber(tap.bus, 'audio', voiceId, layer);   // MiniVU — только audio
            mvuLines.push(`mVU_rms ${bus}, "${channelName}"`);
        }

        // ⭐ 12. Финальная сборка
        // LED/MiniVU — только для voice 0 (индикаторы не нужны в остальных голосах)
        const finalLedLines = (voiceId === 0) ? ledLines : [];
        const finalMvuLines = (voiceId === 0) ? mvuLines : [];

        const result = [
            ...chngetLines,
            ...converterLines,
            ...tapA2KInputLines,
            callLine,
            ...tapA2KOutputLines,
            ...finalLedLines,
            ...finalMvuLines,
        ].join('\n');

        return result;
    }


    _parseVariants(udoText) {
        if (!udoText) return null;
        
        const lines = udoText.split('\n');
        const variants = [];
        let defaultSuffix = null;
        let strictMask = null;
        let pending = null;
        
        // ⭐ «Предварительные» теги — до ;@ ins
        let preSuffix = null;
        let preIsDefault = false;
        
        for (const line of lines) {
            const stripped = line.trim();
            
            // ;@ ins k k a k
            const mIns = stripped.match(/^;\s*@\s*ins\s+(.+)$/);
            if (mIns) {
                pending = {
                    ins: mIns[1].trim().split(/\s+/),
                    outs: null,
                    suffix: preSuffix,         // ⭐ подхватываем
                    opcodeName: null,
                    isDefault: preIsDefault,   // ⭐ подхватываем
                };
                if (preIsDefault && preSuffix) {
                    defaultSuffix = preSuffix;
                }
                // Сброс pre
                preSuffix = null;
                preIsDefault = false;
                continue;
            }
            
            // ;@ outs k
            const mOuts = stripped.match(/^;\s*@\s*outs\s+(.+)$/);
            if (mOuts && pending) {
                pending.outs = mOuts[1].trim().split(/\s+/);
                continue;
            }
            
            // ;@ variant k [default]
            const mVar = stripped.match(/^;\s*@\s*variant\s+(\S+)(?:\s+(default))?\s*$/);
            if (mVar) {
                const suffix = mVar[1];
                const isDefault = !!mVar[2];
                if (pending) {
                    pending.suffix = suffix;
                    pending.isDefault = isDefault;
                    if (isDefault) defaultSuffix = suffix;
                } else {
                    // ⭐ запоминаем до ;@ ins
                    preSuffix = suffix;
                    preIsDefault = isDefault;
                }
                continue;
            }
            
            // ;@ strict 0 0 1 0
            const mStrict = stripped.match(/^;\s*@\s*strict\s+(.+)$/);
            if (mStrict) {
                strictMask = mStrict[1].trim().split(/\s+/).map(x => parseInt(x) || 0);
                continue;
            }
            
            // opcode Foo_k, 0, kkkk
            const mOp = stripped.match(/^opcode\s+(\w+)\s*,/);
            if (mOp && pending) {
                pending.opcodeName = mOp[1];
                variants.push(pending);
                pending = null;
                continue;
            }
        }
        
        if (variants.length === 0) {
            return null;
        }
        
        if (!defaultSuffix && variants.length > 0) {
            defaultSuffix = variants[0].suffix || 'k';
        }
        
        if (!strictMask) {
            const n = variants[0]?.ins?.length || 0;
            strictMask = new Array(n).fill(0);
        }
        
        return {
            defaultSuffix,
            strict: strictMask,
            variants,
        };
    }


    _findCablesForOutput(moduleId, componentId) {
        const targetId = parseInt(componentId);
        const result = [];
        
        for (const cable of this._activeCables) {
            const jack = cable.fromJack;
            if (!jack) continue;
            
            let parentId = jack.parentModule?.jsonId || jack.parentModule?.moduleId;
            if (!parentId && jack.module) {
                parentId = jack.module.jsonId || jack.module.moduleId;
            }
            if (!parentId && jack.parent) {
                parentId = jack.parent.jsonId || jack.parent.moduleId;
            }
            
            if (parentId !== moduleId) continue;
            
            if (parseInt(jack.id) === targetId) {
                result.push(cable);
            }
        }
        
        return result;
    }

    getPanelById(instanceId) {
        if (this.system) {
            return this.system.components.find(
                c => c.jsonId === instanceId && c.constructor.name === 'Panel'
            );
        }
        return null;
    }

    async showFullCsd() {
        console.log('\n' + '='.repeat(60));
        console.log('🎵 FULL CSD FILE:');
        console.log('='.repeat(60));
        const csd = await this.generateFullCsd();
        console.log(csd);
        console.log('='.repeat(60) + '\n');
    }


    // В CsoundGenerator
    getLedChannelName(instanceName, instanceId, ledId) {
        return `led_${instanceName}_${instanceId}_${ledId}`;
    }
  
    log(message, style = 'normal') {
        const styles = {
            normal: 'color: #8a8a8a',
            dim: 'color: #666; font-style: italic',
            add: 'color: #8bc34a; font-weight: bold',
            remove: 'color: #ff6b6b; font-weight: bold'
        };
        //console.log(`%c[CsoundGenerator] ${message}`, styles[style] || styles.normal);
    }
    
    reset() {
        this.includes.clear();
        for (const udo of BASE_UDOS) this.includes.add(udo);
        this.modules.clear();
        this._activeCables = [];
        this._cableBusMap = {};
        this._availableAudioBuses = [];     
        this._availableControlBuses = [];   
        this._availableAudioFxBuses = [];
        this._availableControlFxBuses = [];
        this._audioBusCounter = 2;
        this._controlBusCounter = 2;
        this._audioFxBusCounter = 2;
        this._controlFxBusCounter = 2;
        this._audioBusCount = 2;
        this._controlBusCount = 2;
        this._audioFxBusCount = 2;
        this._controlFxBusCount = 2;
        this._scopeTables.clear();
        this._scopeTableCounter = 9000;
        this.log('🔄 Reset'); 
    }

    // ⭐ РЕГИСТРАЦИЯ ПОЛЬЗОВАТЕЛЬСКОГО МОДУЛЯ
    registerUserModule(name, data) {
        this.userModules[name] = data;
    }


    // ⭐ ВСПОМОГАТЕЛЬНЫЕ МЕТОДЫ ДЛЯ ПАРСИНГА
    _extractDisplayName(code) {
        const match = code.match(/displayName:\s*['"]([^'"]+)['"]/);
        return match ? match[1] : null;
    }

    _extractGridHeight(code) {
        const match = code.match(/gridHeight:\s*(\d+)/);
        return match ? parseInt(match[1]) : null;
    }

    _extractInputs(code) {
        const match = code.match(/inputs:\s*\[([^\]]*)\]/);
        if (!match) return null;
        return match[1].split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    }

    _extractOutputs(code) {
        const match = code.match(/outputs:\s*\[([^\]]*)\]/);
        if (!match) return null;
        return match[1].split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    }

    /**
     * Выделить новую шину указанного типа и обновить счётчики.
     * @param {'audio'|'control'} type
     * @returns {number} номер шины
     */
    _allocateBus(type, layer = 'voice') {
        if (layer === 'fx') {
            if (type === 'audio') {
                const bus = this._audioFxBusCounter++;
                this._audioFxBusCount = this._audioFxBusCounter;
                return bus;
            }
            const bus = this._controlFxBusCounter++;
            this._controlFxBusCount = this._controlFxBusCounter;
            return bus;
        }
        if (type === 'audio') {
            const bus = this._audioBusCounter++;
            this._audioBusCount = this._audioBusCounter;
            return bus;
        }
        const bus = this._controlBusCounter++;
        this._controlBusCount = this._controlBusCounter;
        return bus;
    }

    /**
     * Convert a local bus number to the absolute zak bus.
     * @param {number} localBus — bus number within one voice
     * @param {'audio'|'control'} type
     * @param {number} voiceId
     * @returns {number}
     */
    _busNumber(localBus, type, voiceId = 0, layer = 'voice') {
        // Global system buses — never scaled
        if (localBus === 0 || localBus === 1) return localBus;

        const OFFSET = 2;
        const V = this._numVoices || 1;

        if (layer === 'fx') {
            // FX range starts after all voice buses
            const base = (type === 'audio')
                ? OFFSET + V * (this._audioBusCount - 2)
                : OFFSET + V * (this._controlBusCount - 2);
            return base + (localBus - 2);
        }

        // Voice range
        return (type === 'audio')
            ? OFFSET + voiceId * (this._audioBusCount - 2) + (localBus - 2)
            : OFFSET + voiceId * (this._controlBusCount - 2) + (localBus - 2);
    }

    _normalizeJackType(jack) {
        const t = jack?.type || 'audio';
        if (t === 'audio' || t === 'logicAudio') return 'audio';
        if (t === 'control' || t === 'logic') return 'control';
        return 'audio';
    }

    /**
     * Найти компонент-источник для индикатора (LED/MiniVU) в панели.
     * Возвращает { comp, dir, index } или null.
     *  - dir = 'output' → index = позиция в outputIds
     *  - dir = 'input'  → index = позиция в inputIds
     */
    _resolveIndicatorSource(panel, indicator, inputIds, outputIds) {
        if (indicator.sourceComponentId === null || indicator.sourceComponentId === undefined) {
            return null;
        }
        const src = panel.components.find(
            c => String(c.id) === String(indicator.sourceComponentId)
        );
        if (!src) return null;

        const name = src.constructor.name;
        if (name === 'Output') {
            const idx = outputIds.indexOf(parseInt(src.id));
            if (idx === -1) return null;
            return { comp: src, dir: 'output', index: idx };
        }
        if (name === 'Input') {
            const idx = inputIds.indexOf(parseInt(src.id));
            if (idx === -1) return null;
            return { comp: src, dir: 'input', index: idx };
        }
        return null; // LED/MiniVU нельзя вешать на другие компоненты
    }


}