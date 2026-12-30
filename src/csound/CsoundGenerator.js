// src/csound/CsoundGenerator.js
import { libraryStore } from '../api/index.js';
import { planBuses } from './BusPlanner.js';

const BASE_UDOS = ['led_rms.txt', 'mVU_rms.txt'];

export class CsoundGenerator {
    constructor() {
        this.includes = new Set();
        this.modules = new Map();
        this._activeCables = [];
        this._scopeTables = new Map();
        this._scopeTableCounter = 9000;
        this._udoTextCache = new Map();
        this._fetchStats = { count: 0, ms: 0, byPath: {} };
        this._numVoices = 8;
        
        for (const udo of BASE_UDOS) this.includes.add(udo);
    }

    async _loadUdoByPath(udoPath) {
        if (!udoPath) return null; 
        if (this._udoTextCache.has(udoPath)) return this._udoTextCache.get(udoPath); // Исправлено: было odPath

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
        const mLib = udoPath.match(/^library\/([^/]+)\/(.+)\.txt$/);
        if (mLib) {
            const [, lib, name] = mLib;
            try {
                const text = await libraryStore.loadUdo(lib, name);
                if (!text) console.warn(`⚠️ Library UDO not found: ${lib}/${name}`);
                return text;
            } catch (e) {
                console.warn(`⚠️ Failed to load library UDO: ${lib}/${name}`, e);
                return null;
            }
        }

        try {
            const response = await fetch(`/csound/modules/${udoPath}`);
            if (!response.ok) return null; 
            const text = await response.text();
            if (/<!DOCTYPE html>|<html/i.test(text.slice(0, 200))) {
                console.warn(`⚠️ Got HTML instead of UDO for ${udoPath} — file missing`);
                return null;
            }
            return text;
        } catch (e) {
            console.warn(`⚠️ Failed to load UDO: ${udoPath}`, e);
            return null;
        }
    }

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
        // 1. All asynchronous loading first
        await this._loadVariantsForModules();
        const mappingFtgens = await this._collectMappingFtgens();
        const includesList = Array.from(this.includes).sort();
        const udoTexts = await Promise.all(includesList.map(p => this._loadUdoByPath(p)));

        // 2. Synchronous section: no awaits from here on
        this._prepareVariants();

        // Build snapshot for BusPlanner
        const modulesSnapshot = [];
        for (const [key, mod] of this.modules) {
            const panel = this.getPanelById(mod.instanceId);
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[mod.typeId];
            
            const inputs = (moduleDef?.inputs || []).map(id => {
                const comp = panel?.components.find(c => String(c.id) === String(id));
                const rate = (comp?.type === 'audio' || comp?.type === 'logicAudio') ? 'audio' : 'control';
                return { id: String(id), rate };
            });

            const outputs = (moduleDef?.outputs || []).map(id => {
                const comp = panel?.components.find(c => String(c.id) === String(id));
                const rate = (comp?.type === 'audio' || comp?.type === 'logicAudio') ? 'audio' : 'control';
                return { id: String(id), rate };
            });

            const indicators = [];
            if (panel) {
                for (const comp of panel.components) {
                    if (comp.constructor.name === 'LED' || comp.constructor.name === 'MiniVU') {
                        const src = this._resolveIndicatorSource(panel, comp, moduleDef?.inputs || [], moduleDef?.outputs || []);
                        if (src) {
                            indicators.push({
                                kind: comp.constructor.name === 'LED' ? 'LED' : 'MiniVU',
                                dir: src.dir,
                                jackId: String(src.comp.id)
                            });
                        }
                    }
                }
            }

            modulesSnapshot.push({ key, layer: mod.layer, inputs, outputs, indicators });
        }

        const cablesSnapshot = this._activeCables.map(cable => {
            const fromPanel = cable.fromJack?.parentModule;
            const toPanel = cable.toJack?.parentModule;
            const fromMod = [...this.modules.values()].find(m => m.instanceId === fromPanel?.jsonId);
            const toMod = [...this.modules.values()].find(m => m.instanceId === toPanel?.jsonId);

            const sourceType = this._resolveSourceType(cable);
            const rate = (sourceType === 'audio' || sourceType === 'logicAudio') ? 'audio' : 'control';

            return {
                id: cable.id,
                layer: fromPanel?.layer || 'voice',
                fromKey: fromMod ? `${fromMod.instanceName}_${fromMod.instanceId}` : 'unknown',
                fromJackId: String(cable.fromJack?.id || ''),
                toKey: toMod ? `${toMod.instanceName}_${toMod.instanceId}` : 'unknown',
                toJackId: String(cable.toJack?.id || ''),
                rate
            };
        });

        const plan = planBuses({
            modules: modulesSnapshot,
            cables: cablesSnapshot,
            numVoices: this._numVoices || 1
        });
        
        this._currentPlan = plan;

        this._fetchStats = { count: 0, ms: 0, byPath: {} };
        const scopeCode = this._generateScopeCode(plan);
        const wtFtgens = this._collectWtFtgens();
        const wtDefaults = this._generateWtDefaults();

        const udoContents = udoTexts.map((content, i) => {
            if (content) return content;
            const filename = includesList[i];
            console.warn(`⚠️ UDO not available: ${filename}`);
            const opcodeName = filename.replace(/^.*\//, '').replace(/\.txt$/, '');
            return `; UDO ${filename} not found\nopcode ${opcodeName}, 0, 0\n; empty\nendop`;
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
        
        const numVoices = this._numVoices || 1;
        const voiceModuleList = Array.from(this.modules.values()).filter(m => m.layer === 'voice');

        let voiceInstrs = '';
        for (let v = 0; v < numVoices; v++) {
            const voiceModulesCode = voiceModuleList
                .map(m => this.formatModuleLine(m, v))
                .join('\n');
            const scopeTables = (v === 0) ? scopeCode.voiceTables : '; scope: voice 0 only';
            voiceInstrs += `
    ; ---------------------------------
    ; VOICE ${v}
    instr ${100 + v}
        ; --- voice modules ---
        ${voiceModulesCode || '; no voice modules'}
        ${scopeTables}
    endin
    `;
        }

        const fxModules = Array.from(this.modules.values())
            .filter(m => m.layer === 'fx')
            .map(m => this.formatModuleLine(m, 0, 'fx'))
            .join('\n');

        const zakinitString = this.getZakInitString(plan);
        const ksmps = this.system?.csoundEngine?.audioOptions?.ksmps ?? 4;

        return `
    sr = 48000
    ksmps = ${ksmps}
    nchnls = 2
    0dbfs = 1.0

    gkBPM init 120
    gkMVOL init 1
    gaFX1 init 0
    gaFX2 init 0
    gaL init 0
    gaR init 0

    opcode K2Y, k, k
        kin xin
        kout = (kin > 0 ? 1 : 0)
        xout kout
    endop

    opcode A2O, a, a
        ain xin
        kin = k(ain)
        kout = (kin > 0 ? 1 : 0)
        xout a(kout)
    endop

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
    giWindow ftgen 24, 0, 16384, 20, 6

    ;---------------------------------
    ; MAPPING TABLES
    ${mappingFtgens}
    ;---------------------------------
    ; WAVETABLES
    ${wtFtgens}
    ${wtDefaults}
    ;---------------------------------
    ; SCOPE TABLES
    ${scopeCode.ftgens}
    ;---------------------------------
    ; UDO section
    ${udoString}
    ;---------------------------------
    ; VOICE AREA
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
        aL = gaL * kMasterVol
        aR = gaR * kMasterVol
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

    _extractMappingTablesFromUdo(udoText) {
        if (!udoText) return [];
        const names = [];
        for (const line of udoText.split('\n')) {
            // ⭐ Захватываем ВСЁ после ;@ map до конца строки
            const m = line.match(/;\s*@\s*map\s+(.+)$/);
            if (m) {
                // Разбиваем полученную строку по пробелам и добавляем каждое имя
                const lineNames = m[1].trim().split(/\s+/);
                lineNames.forEach(n => {
                    if (n) names.push(n);
                });
            }
        }
        return names;
    }

    _generateWtDefaults() {
        const used = this.system?.wavetables || new Map();
        const lines = [];
        if (!used.has(1000)) {
            lines.push('giWt1000 ftgen 1000, 0, 4096, 10, 1');
        }
        for (let n = 1001; n <= 1127; n++) {
            if (!used.has(n)) {
                lines.push(`giWt${n} ftgen ${n}, 0, 4096, 2, 0, 0`);
            }
        }
        return lines.join('\n');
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
        
        console.log(`[MappingTables] Starting collection for ${this.modules.size} module(s)`);
        
        // 1. Для каждого модуля в патче — читаем его UDO-файл
        for (const moduleData of this.modules.values()) {
            const udoPath = moduleData.udoPath;
            if (!udoPath) continue;

            try {
                const udoText = await this._loadUdoByPath(udoPath);
                if (!udoText) {
                    console.warn(`[MappingTables] UDO not loaded: ${udoPath}`);
                    continue;
                }

                const names = this._extractMappingTablesFromUdo(udoText);
                if (names.length > 0) {
                    console.log(`[MappingTables] Module ${moduleData.typeId} (${udoPath}) uses tables:`, names);
                    names.forEach(n => usedNames.add(n));
                }
            } catch (e) {
                console.warn(`[MappingTables] ⚠️ Could not read UDO ${udoPath}:`, e);
            }
        }
        
        console.log('🔍 usedNames from UDO files:', [...usedNames]);
        
        if (usedNames.size === 0) {
            console.log('[MappingTables] No mapping tables in use');
            return '; no mapping tables in use';
        }
        
        // 2. Достаём сами таблицы
        const mappingTables = this.system?.mappingTables;
        if (!mappingTables || mappingTables.getCount() === 0) {
            console.warn('⚠️ MappingTables not loaded');
            return '; mapping tables not loaded';
        }
        
        console.log(`[MappingTables] Available tables in value_maps.json: ${mappingTables.getCount()}`);
        
        // 3. Генерируем ftgen
        const lines = [];
        let tableNumber = 2000;
        const sortedNames = [...usedNames].sort();
        
        for (const name of sortedNames) {
            const values = mappingTables.get(name);
            if (!values || !Array.isArray(values) || values.length === 0) {
                console.warn(`⚠️ Mapping table "${name}" empty or missing in value_maps.json`);
                continue;
            }
            
            const valuesStr = values.join(', ');
            lines.push(`gi${name} ftgen ${tableNumber}, 0, ${values.length}, -2, ${valuesStr}`);
            console.log(`📊 ftgen ${tableNumber} ← "${name}" (${values.length} values)`);
            tableNumber++;
        }
        
        if (lines.length === 0) {
            console.warn('[MappingTables] No tables generated (all requested tables missing in value_maps.json)');
        }
        
        return lines.length > 0 ? lines.join('\n') : '; no mapping tables generated';
    }

    addScopeTable(cable) {
        if (!cable) return null;
        if (this._scopeTables.has(cable.id)) {
            return this._scopeTables.get(cable.id).tableNum;
        }

        const isActive = this._activeCables.some(c => c.id === cable.id);
        if (!isActive) {
            console.warn(`[CsoundGenerator] addScopeTable: cable ${cable.id} is not active`);
            return null;
        }

        const tableNum = this._scopeTableCounter++;
        this._scopeTables.set(cable.id, { tableNum });
        console.log(`[CsoundGenerator] 📊 Scope table ${tableNum} ← cable ${cable.id.substring(0,8)}`);
        return tableNum;
    }

    removeScopeTable(cableId) {
        if (this._scopeTables.delete(cableId)) {
            console.log(`[CsoundGenerator] 📊 Removed scope table for cable ${cableId.substring(0,8)}`);
        }
    }

    getScopeTableNum(cableId) {
        return this._scopeTables.get(cableId)?.tableNum ?? null;
    }

    _generateScopeCode(plan) {
        if (this._scopeTables.size === 0) {
            return { ftgens: '; no scope tables', voiceTables: '', fxTables: '' };
        }

        const ftgenLines = [];
        const voiceLines = [];
        const fxLines = [];

        for (const [cableId, info] of this._scopeTables) {
            ftgenLines.push(`giScope_${info.tableNum} ftgen ${info.tableNum}, 0, 8192, 2, 0`);

            const cable = this._activeCables.find(c => c.id === cableId);
            if (!cable) continue;
            
            const layer = cable.fromJack?.parentModule?.layer || 'voice';
            const isAudio = this._getCableType(cable) === 'audio';
            const rate = isAudio ? 'audio' : 'control';

            let localBus;
            try {
                localBus = plan.cableBus(cableId);
            } catch (e) {
                console.warn(`[CsoundGenerator] Scope cable ${cableId} not in plan`);
                continue;
            }

            const absBus = plan.absolute(localBus, rate, 0, layer);
            const lines = [];

            lines.push(`aScopeIdx_${info.tableNum} phasor (sr / ksmps) / 4096`);

            if (isAudio) {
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
        this.log(`🔌 Added cable`);
    }

    removeCable(cable) {
        const index = this._activeCables.indexOf(cable);
        if (index > -1) {
            this._activeCables.splice(index, 1);
            this.removeScopeTable(cable.id);
            this.log(`🔌 Removed cable`);
        }
    }

    clearCables() {
        this._activeCables = [];
        this._scopeTables.clear();
        this.log(`🔌 All cables cleared`);
    }

    _getCableType(cable) {
        const sourceType = this._resolveSourceType(cable);
        if (sourceType === 'audio' || sourceType === 'logicAudio') return 'audio';
        if (sourceType === 'control' || sourceType === 'logic') return 'control';
         
        const destType = cable.toJack?.type;
        if (destType === 'audio' || destType === 'logicAudio') return 'audio';
        if (destType === 'control' || destType === 'logic') return 'control';
        
        const color = cable.getDisplayColor ? cable.getDisplayColor() : cable.color;
        const audioColors = ['#ef4444', '#ff0000', '#ff4444', '#ff6b6b', '#ff8800', '#ffa500', '#ff8c00', '#f97316'];
        const controlColors = ['#3b82f6', '#0000ff', '#4488ff', '#fde047', '#ffff00', '#ffd93d', '#ffdd57'];
        
        if (!color) return 'audio';
        const colorLower = color.toLowerCase();
        for (const c of audioColors) if (colorLower === c.toLowerCase()) return 'audio';
        for (const c of controlColors) if (colorLower === c.toLowerCase()) return 'control'; 
        
        return 'audio';
    }

    getZakInitString(plan) {
        if (!plan) return 'zakinit 2, 2';
        const sizes = plan.zakSize();
        return `zakinit ${sizes.audio}, ${sizes.control}`;
    }

    async _loadVariantsForModules() {
        if (!this._variantsCache) this._variantsCache = {};
        for (const moduleData of this.modules.values()) {
            const { typeId, udoPath } = moduleData;
            if (!udoPath || !typeId) continue;
            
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
         
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[typeId];
            if (moduleDef && variants) {
                moduleDef.variants = variants.variants;
                moduleDef.defaultSuffix = variants.defaultSuffix;
                moduleDef.strict = variants.strict;
            }
        }
    }

    _prepareVariants() {
        for (const moduleData of this.modules.values()) {
            const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[moduleData.typeId];
            if (!moduleDef?.variants || moduleDef.variants.length < 2) {
                moduleData._activeVariant = null;
                continue;
            }
            moduleData._activeVariant = moduleDef.defaultSuffix || 'k';
        }
         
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
                
                let forceAudio = false;
                for (let i = 0; i < inputIds.length; i++) {
                    if (strict[i] === 1) continue;
                    const inputId = inputIds[i];
                    const cable = this._findCableForPort(moduleData.instanceId, inputId, 'input');
                    if (!cable) continue;
                    
                    const sourceType = this._resolveSourceType(cable);
                    if (sourceType === 'audio') {
                        forceAudio = true;
                        break;
                    }
                }
                
                let desiredSuffix = defaultSuffix;
                if (forceAudio) {
                    const targetVariant = moduleDef.variants.find(v => v.suffix === 'a');
                    if (targetVariant) desiredSuffix = 'a';
                }
                
                if (moduleData._activeVariant !== desiredSuffix) {
                    moduleData._activeVariant = desiredSuffix;
                    changed = true;
                }
            }
        }
    }

    _resolveSourceType(cable) {
        const fromJack = cable.fromJack;
        if (!fromJack) return 'audio';

        const t = fromJack.type || 'audio';
        if (t === 'logic' || t === 'logicAudio') return t;
        if (t === 'audio') return 'audio';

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

    _findCableForPort(moduleId, componentId, direction) {
        const targetId = parseInt(componentId);
        for (const cable of this._activeCables) {
            const jack = direction === 'input' ? cable.toJack : cable.fromJack;
            if (!jack) continue;
            
            let parentId = jack.parentModule?.jsonId || jack.parentModule?.moduleId;
            if (!parentId && jack.module) parentId = jack.module.jsonId || jack.module.moduleId;
            if (!parentId && jack.parent) parentId = jack.parent.jsonId || jack.parent.moduleId;
            
            if (parentId !== moduleId) continue;
            if (parseInt(jack.id) === targetId) return cable;
        }
        return null;
    }

    addModule(moduleData) {
        const { typeId, instanceId, instanceName, layer, parameters = [], mode = [], defaultParams = [], defaultMode = [], inlets = 1, outlets = 1, isUser = false } = moduleData;

        const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[typeId];
        const lib = moduleDef?.library || (isUser ? 'user' : 'user');
        const filename = `library/${lib}/${typeId}.txt`;        

        if (!this.includes.has(filename)) {
            this.includes.add(filename);
        }
        
        const moduleKey = `${instanceName}_${instanceId}`;
        this.modules.set(moduleKey, {
            typeId, instanceId, instanceName, layer, parameters, mode, defaultParams, defaultMode, inlets, outlets, isUser, udoPath: filename,
        });
    }
    
    removeModule(instanceId, instanceName, typeId, layer) {
        const moduleKey = `${instanceName}_${instanceId}`;
        if (!this.modules.has(moduleKey)) {
            this.log(`⚠️ Module not found: ${moduleKey}`, 'dim');
            return false;
        }
        
        const removedModule = this.modules.get(moduleKey);
        const udoPath = removedModule?.udoPath;
        this.modules.delete(moduleKey);
        this.log(`🗑️ Removed module: ${moduleKey}`);
        
        const pathStillUsed = Array.from(this.modules.values()).some(m => m.udoPath === udoPath);
        if (!pathStillUsed && udoPath) {
            this.includes.delete(udoPath);
            this.log(`📄 Removed include: ${udoPath}`);
        }
        return true;
    }
    
    async generateFullCsd() {
        const orc = await this.generateOrc();
        return ` 
    -odac -d -m16
    ${orc}
    i2 0 [60*60*24*7]
    i5 0 [60*60*24*7]
    i6 0 [60*60*24*7] ${this._numVoices || 1}
    `;
    }
    
    formatModuleLine(module, voiceId = 0, layer = 'voice') {
        const plan = this._currentPlan;
        if (!plan) throw new Error('BusPlanner: plan not set before formatModuleLine');

        const { instanceName, instanceId, parameters = [], mode = [], defaultParams = [], defaultMode = [], inlets, outlets, typeId } = module;
        const panel = this.getPanelById(instanceId);
        const moduleDef = this.system?.moduleFactory?.moduleRegistry?.[typeId];
        const moduleKey = `${instanceName}_${instanceId}`;

        let moduleName = typeId;
        if (moduleDef && moduleDef.type) moduleName = moduleDef.type;
        if (moduleDef?.variants?.length > 0 && moduleDef.defaultSuffix) {
            const suffix = module._activeVariant || moduleDef.defaultSuffix;
            moduleName = `${moduleDef.type}_${suffix}`;
        }

        const inputIds = moduleDef?.inputs || [];
        const outputIds = moduleDef?.outputs || [];

        const inletBuses = inputIds.map(id => {
            const cable = this._findCableForPort(instanceId, id, 'input');
            if (!cable) return { bus: 1, type: 'control' };

            const localBus = plan.cableBus(cable.id);
            const conv = plan.converter(cable.id, String(id));
            
            if (conv) {
                const resultType = (conv.type === 'K2A') ? 'audio' : 'control';
                return { bus: conv.bus, type: resultType };
            }

            const cableType = this._getCableType(cable);
            return { bus: localBus, type: cableType };
        });

        const outletBuses = outputIds.map((id, idx) => {
            const outComp = panel?.components.find(c => String(c.id) === String(id));
            const outType = this._normalizeJackType(outComp);

            const cables = this._findCablesForOutput(instanceId, id);
            if (cables.length > 0) {
                const localBus = plan.cableBus(cables[0].id);
                return { bus: localBus, type: outType };
            }
            return { bus: 0, type: outType };
        });

        const leds = (panel?.components || []).filter(c => c.constructor.name === 'LED');
        const mvus = (panel?.components || []).filter(c => c.constructor.name === 'MiniVU');
        const taps = new Map();

        const handleOutputTap = (srcComp, srcIndex) => {
            const key = `output:${srcComp.id}`;
            if (taps.has(key)) return taps.get(key);
            const outType = this._normalizeJackType(srcComp);
            let busInfo = outletBuses[srcIndex];
            
            let tapBus = busInfo.bus;
            if (tapBus === 0) {
                const tap = plan.tap(moduleKey, 'output', String(srcComp.id));
                tapBus = tap ? tap.bus : 0;
            }
            
            let a2kBus = null;
            if (busInfo.type === 'audio' || outType === 'audio') {
                const tap = plan.tap(moduleKey, 'output', String(srcComp.id));
                a2kBus = tap ? tap.a2kBus : null;
            }

            const tapObj = { bus: tapBus, type: busInfo.type || outType, a2kBus };
            taps.set(key, tapObj);
            return tapObj;
        };

        const handleInputTap = (srcComp, srcIndex) => {
            const key = `input:${srcComp.id}`;
            if (taps.has(key)) return taps.get(key);
            const cable = this._findCableForPort(instanceId, srcComp.id, 'input');
            if (!cable) return null;
            
            const busInfo = inletBuses[srcIndex];
            if (!busInfo || busInfo.bus === 1) return null;

            const inType = this._normalizeJackType(srcComp);
            const tap = plan.tap(moduleKey, 'input', String(srcComp.id));
            const a2kBus = tap ? tap.a2kBus : null;

            const tapObj = { bus: busInfo.bus, type: inType, a2kBus };
            taps.set(key, tapObj);
            return tapObj;
        };

        for (const ind of [...leds, ...mvus]) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src) continue;
            if (src.dir === 'output') handleOutputTap(src.comp, src.index);
            else handleInputTap(src.comp, src.index);
        }

        const hasParamsField = Array.isArray(moduleDef?.params);
        const paramIds = hasParamsField ? moduleDef.params : [];
        const chngetLines = [];
        const paramArgs = [];

        if (paramIds.length > 0) {
            paramIds.forEach(compId => {
                const comp = panel?.components.find(c => String(c.id) === String(compId));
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
            // explicitly no params
        } else {
            const paramsToUse = parameters.length > 0 ? parameters : defaultParams;
            paramsToUse.forEach(p => paramArgs.push(String(p)));
        }

        const modeArgs = [];
        const modeToUse = mode.length > 0 ? mode : defaultMode;
        modeToUse.forEach(m => modeArgs.push(String(m)));

        const extraArgs = (moduleDef?.needsVoiceId === true) ? [String(voiceId)] : [];

        const allArgs = [
            ...paramArgs,
            ...modeArgs,
            ...inletBuses.map(b => String(plan.absolute(b.bus, b.type, voiceId, layer))),
            ...outletBuses.map(b => String(plan.absolute(b.bus, b.type, voiceId, layer))),
            ...extraArgs,
        ];
        const callLine = `${moduleName} ${allArgs.join(', ')}`;

        const converterLines = [];
        for (const id of inputIds) {
            const cable = this._findCableForPort(instanceId, id, 'input');
            if (!cable) continue;
            const conv = plan.converter(cable.id, String(id));
            if (!conv) continue;
            
            const srcType = (conv.type === 'K2A') ? 'control' : 'audio';
            const resultType = (conv.type === 'K2A') ? 'audio' : 'control';
            const srcBus = plan.absolute(conv.sourceBus, srcType, voiceId, layer);
            const resultBus = plan.absolute(conv.bus, resultType, voiceId, layer);
            converterLines.push(`${conv.type} ${srcBus}, ${resultBus}`);
        }

        const tapA2KInputLines = [];
        for (const ind of leds) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src || src.dir !== 'input') continue;
            const tap = taps.get(`input:${src.comp.id}`);
            if (!tap || tap.type !== 'audio' || tap.a2kBus === null) continue;
            const srcBus = plan.absolute(tap.bus, 'audio', voiceId, layer);
            const dstBus = plan.absolute(tap.a2kBus, 'control', voiceId, layer);
            const line = `A2K ${srcBus}, ${dstBus}`;
            if (!tapA2KInputLines.includes(line)) tapA2KInputLines.push(line);
        }

        const tapA2KOutputLines = [];
        for (const ind of leds) {
            const src = this._resolveIndicatorSource(panel, ind, inputIds, outputIds);
            if (!src || src.dir !== 'output') continue;
            const tap = taps.get(`output:${src.comp.id}`);
            if (!tap || tap.type !== 'audio' || tap.a2kBus === null) continue;
            const srcBus = plan.absolute(tap.bus, 'audio', voiceId, layer);
            const dstBus = plan.absolute(tap.a2kBus, 'control', voiceId, layer);
            const line = `A2K ${srcBus}, ${dstBus}`;
            if (!tapA2KOutputLines.includes(line)) tapA2KOutputLines.push(line);
        }

        const ledLines = [];
        for (const led of leds) {
            const src = this._resolveIndicatorSource(panel, led, inputIds, outputIds);
            if (!src) continue;
            const tap = taps.get(`${src.dir}:${src.comp.id}`);
            if (!tap) continue;

            let bus;
            if (tap.type === 'audio') {
                if (tap.a2kBus === null) continue;
                bus = plan.absolute(tap.a2kBus, 'control', voiceId, layer);
            } else {
                bus = plan.absolute(tap.bus, 'control', voiceId, layer);
            }

            const channelName = `led_${instanceName}_${instanceId}_${led.id}`;
            const ledType = led.ledType || 'rms';
            ledLines.push(`led_${ledType} ${bus}, "${channelName}"`);
        }

        const mvuLines = [];
        for (const mvu of mvus) {
            const src = this._resolveIndicatorSource(panel, mvu, inputIds, outputIds);
            if (!src) continue;
            const tap = taps.get(`${src.dir}:${src.comp.id}`);
            if (!tap) continue;

            if (tap.type !== 'audio') {
                console.warn(`[CsoundGenerator] MiniVU id=${mvu.id} hangs on ${tap.type} ${src.dir}, skipped`);
                continue;
            }

            const channelName = `mvu_${instanceName}_${instanceId}_${mvu.id}`;
            const bus = plan.absolute(tap.bus, 'audio', voiceId, layer);
            mvuLines.push(`mVU_rms ${bus}, "${channelName}"`);
        }

        const finalLedLines = (voiceId === 0) ? ledLines : [];
        const finalMvuLines = (voiceId === 0) ? mvuLines : [];

        return [
            ...chngetLines,
            ...converterLines,
            ...tapA2KInputLines,
            callLine,
            ...tapA2KOutputLines,
            ...finalLedLines,
            ...finalMvuLines,
        ].join('\n');
    }

    _parseVariants(udoText) {
        if (!udoText) return null;
        const lines = udoText.split('\n');
        const variants = [];
        let defaultSuffix = null;
        let strictMask = null;
        let pending = null;
        let preSuffix = null;
        let preIsDefault = false;
        
        for (const line of lines) {
            const stripped = line.trim();
            const mIns = stripped.match(/^;\s*@\s*ins\s+(.+)$/);
            if (mIns) {
                pending = { ins: mIns[1].trim().split(/\s+/), outs: null, suffix: preSuffix, opcodeName: null, isDefault: preIsDefault };
                if (preIsDefault && preSuffix) defaultSuffix = preSuffix;
                preSuffix = null; preIsDefault = false; 
                continue;
            }
            const mOuts = stripped.match(/^;\s*@\s*outs\s+(.+)$/);
            if (mOuts && pending) { pending.outs = mOuts[1].trim().split(/\s+/); continue; }
            const mVar = stripped.match(/^;\s*@\s*variant\s+(\S+)(?:\s+(default))?\s*$/);
            if (mVar) {
                const suffix = mVar[1];
                const isDefault = !!mVar[2];
                if (pending) { pending.suffix = suffix; pending.isDefault = isDefault; if (isDefault) defaultSuffix = suffix; }
                else { preSuffix = suffix; preIsDefault = isDefault; }
                continue;
            }
            const mStrict = stripped.match(/^;\s*@\s*strict\s+(.+)$/);
            if (mStrict) { strictMask = mStrict[1].trim().split(/\s+/).map(x => parseInt(x) || 0); continue; }
            const mOp = stripped.match(/^opcode\s+(\w+)\s*,/);
            if (mOp && pending) { pending.opcodeName = mOp[1]; variants.push(pending); pending = null; continue; }
        }
        if (variants.length === 0) return null;
        if (!defaultSuffix && variants.length > 0) defaultSuffix = variants[0].suffix || 'k';
        if (!strictMask) { const n = variants[0]?.ins?.length || 0; strictMask = new Array(n).fill(0); }
        return { defaultSuffix, strict: strictMask, variants };
    }

    _findCablesForOutput(moduleId, componentId) {
        const targetId = parseInt(componentId);
        const result = [];
        for (const cable of this._activeCables) {
            const jack = cable.fromJack;
            if (!jack) continue;
            let parentId = jack.parentModule?.jsonId || jack.parentModule?.moduleId;
            if (!parentId && jack.module) parentId = jack.module.jsonId || jack.module.moduleId;
            if (!parentId && jack.parent) parentId = jack.parent.jsonId || jack.parent.moduleId;
            if (parentId !== moduleId) continue;
            if (parseInt(jack.id) === targetId) result.push(cable);
        }
        return result;
    }

    getPanelById(instanceId) {
        if (this.system) {
            return this.system.components.find(c => c.jsonId === instanceId && c.constructor.name === 'Panel');
        }
        return null;
    }

    async showFullCsd() {
        console.log('\n' + '='.repeat(60));
        console.log('🎵  FULL CSD FILE:');
        console.log('='.repeat(60));
        const csd = await this.generateFullCsd();
        console.log(csd);
        console.log('='.repeat(60) + '\n');
    } 

    getLedChannelName(instanceName, instanceId, ledId) {
        return `led_${instanceName}_${instanceId}_${ledId}`;
    }
  
    log(message, style = 'normal') {
        const styles = { normal: 'color: #8a8a8a', dim: 'color: #666; font-style: italic', add: 'color: #8bc34a; font-weight: bold', remove: 'color: #ff6b6b; font-weight: bold' };
        // console.log(`%c[CsoundGenerator] ${message}`, styles[style] || styles.normal);
    }
    
    reset() {
        this.includes.clear();
        for (const udo of BASE_UDOS) this.includes.add(udo);
        this.modules.clear();
        this._activeCables = [];
        this._scopeTables.clear();
        this._scopeTableCounter = 9000;
        this.log('🔄 Reset'); 
    }

    registerUserModule(name, data) {
        this.userModules[name] = data;
    }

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

    _normalizeJackType(jack) {
        const t = jack?.type || 'audio';
        if (t === 'audio' || t === 'logicAudio') return 'audio';
        if (t === 'control' || t === 'logic') return 'control';
        return 'audio';
    }

    _resolveIndicatorSource(panel, indicator, inputIds, outputIds) {
        if (indicator.sourceComponentId === null || indicator.sourceComponentId === undefined) return null;
        const src = panel.components.find(c => String(c.id) === String(indicator.sourceComponentId));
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
        return null;
    }
}