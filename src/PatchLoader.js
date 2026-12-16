// src/PatchLoader.js
import { PANEL_GRID_WIDTH } from './constants.js';
import { createFileInput, triggerFileInput } from './utils/fileInput.js';
import { Sticker } from './stickers/Sticker.js';
import { libraryStore } from './api/index.js';
import { Panel } from './components/Panel.js';
import { getCurrentTheme, setCurrentTheme } from './theme/currentTheme.js';
import { Theme } from './theme/Theme.js';
import { DEFAULT_THEME } from './theme/defaults.js';
const DEBUG_LOAD = false;
const dlog = (...a) => { if (DEBUG_LOAD) dlog(...a); };
export class PatchLoader {
    constructor(system) {
        this.system = system;
        this.moduleFactory = system.moduleFactory;
        this.patchManager = system.patchManager;
        this.moduleMap = {
            byId: {},        // Основная карта по ID: { [id]: module }
            byLayer: {       // Карта по слоям
                voice: [],
                fx: []
            }
        };
    }


    // === ЗАГРУЗКА ПАТЧЕЙ ===
    
    async loadPatch(patchData, opts = {}) {
        if (!patchData || typeof patchData !== 'object') {
            console.error('❌ Patch data is not an object:', patchData);
            throw new Error('Invalid patch data format');
        }

        if (!patchData.modules || !Array.isArray(patchData.modules)) {
            console.error('❌ No modules array found in patch data');
            throw new Error('Patch data missing modules array');
        }

        const onProgress = (typeof opts.onProgress === 'function') ? opts.onProgress : null;
        const total = patchData.modules.length;
        let done = 0;
        const tick = (label) => {
            if (!onProgress) return;
            onProgress(total ? done / total : 0, label);
        };

        if (patchData.design) {
            this.applyDesignFromPatch(patchData.design);
        }

        // ⭐ Wavetables
        this.system.wavetables.clear();
        if (patchData.wavetables && typeof patchData.wavetables === 'object') {
            if (Number.isInteger(patchData.wavetables.ftsize)) {
                this.system.setWavetableSize(patchData.wavetables.ftsize);
            }
            for (const t of (patchData.wavetables.tables || [])) {
                if (!Number.isInteger(t.num) || !Number.isInteger(t.gen)) continue;
                this.system.addWavetable(t.num, t.gen, t.params || [], t.size || 0);
            }
        } else {
            // ⭐ старый патч без wavetables — дефолтная синусоида
            this.system.wavetables.set(1000, { gen: 10, params: [1], size: 0 });
        }

        dlog(`📦 Found ${patchData.modules.length} modules, ...`);

        this.clearCurrentPatch();

        // ⭐ Предварительный проход: ищем самый нижний Voice
        let maxVoiceY = 0;
        for (const moduleDef of patchData.modules) {
            const isVoice = (moduleDef.area || 'VOICE').toUpperCase() !== 'FX';
            if (isVoice) {
                const bottom = (moduleDef.vpos || 0) + 2;
                if (bottom > maxVoiceY) maxVoiceY = bottom;
            }
        }

        // ⭐ Куда класть FX: после самого нижнего Voice + gap
        const FX_START_Y = maxVoiceY + 10;
        this._fxStartY = FX_START_Y;

        // Шаг 1: Загружаем модули
        const moduleLoadResults = [];
        for (let i = 0; i < patchData.modules.length; i++) {
            const moduleDef = patchData.modules[i];
            dlog(`\n📦 Module ${i + 1}/${patchData.modules.length}:`, {
                name: moduleDef.name,
                id: moduleDef.id,
                area: moduleDef.area,
                hpos: moduleDef.hpos,
                vpos: moduleDef.vpos
            });

            try {
                const startTime = performance.now();
                const module = await this.createModuleFromDef(moduleDef);
                const endTime = performance.now();

                moduleLoadResults.push({
                    success: !!module,
                    name: moduleDef.name,
                    id: moduleDef.id,
                    time: endTime - startTime
                });
            } catch (error) {
                console.error(`💥 Error creating module ${moduleDef.name}:`, error);
                moduleLoadResults.push({
                    success: false,
                    name: moduleDef.name,
                    error: error.message
                });
            }

            // ⭐ progress tick (module done, success or fail)
            done++;
            tick(`Module ${done}/${total}: ${moduleDef.name}`);
        }

        // Отчет о загрузке модулей
        dlog('\n📊 MODULE LOAD REPORT:');
        const successful = moduleLoadResults.filter(r => r.success).length;
        const failed = moduleLoadResults.filter(r => !r.success).length;
        dlog(`✅ Successful: ${successful}, ❌ Failed: ${failed}`);

        // Шаг 2: Создаем кабели
        if (patchData.cables && patchData.cables.length > 0) {
            if (onProgress) onProgress(0.99, 'Connecting cables…');
            dlog(`\n🔌 Creating ${patchData.cables.length} cables...`);
            this.createCables(patchData.cables);
        } else {
            dlog('📭 No cables to create');
        }

        // ⭐ Шаг 3: Стикеры
        if (Array.isArray(patchData.stickers) && patchData.stickers.length > 0) {
            if (onProgress) onProgress(0.99, 'Loading stickers…');
            dlog(`\n📌 Loading ${patchData.stickers.length} stickers...`);
            this.loadStickers(patchData.stickers);
        }

        // ⭐ Шаг 4: применить варианты ко всем модулям
        if (this.system.recomputeVariantUI) {
            if (onProgress) onProgress(0.99, 'Applying variants…');
            try {
                await this.system.recomputeVariantUI();
            } catch (e) {
                console.warn('[PatchLoader] recomputeVariantUI failed:', e);
            }
        }

        // ⭐ Сбрасываем viewport, чтобы модули были видны сразу
        if (typeof this.system.resetZoom === 'function') {
            this.system.resetZoom();
        }
        this.system.forceRedraw?.();
        this.system.minimap?._markDirty?.();

        // ⭐ Пересобираем ORC, если Csound запущен
        if (this.system.csoundEngine?.state === 'running') {
            this.system._recompileDebounced?.();
        }

        // ⭐ финальный тик
        if (onProgress) onProgress(1, 'Ready');

        return this.moduleMap;
    }

    /**
     * Применить дизайн из патча. Merge с текущей темой:
     * чего нет в patchData.design — берётся из текущей темы пользователя.
     * В localStorage НЕ пишем — дизайн патча живёт только в сессии.
     */
    applyDesignFromPatch(design) {
        if (!design || typeof design !== 'object') return;

        const current = getCurrentTheme().settings;

        // Глубокая копия текущей темы, чтобы не мутировать оригинал
        const merged = JSON.parse(JSON.stringify(current));

        // preset — всегда lcd в публичной версии
        merged.preset = 'lcd';

        // Merge каждой секции: поля патча переопределяют текущие
        for (const section of ['lcd', 'cables', 'background', 'grid']) {
            if (!design[section] || typeof design[section] !== 'object') continue;
            merged[section] = merged[section] || {};
            for (const [k, v] of Object.entries(design[section])) {
                if (v !== undefined) merged[section][k] = v;
            }
        }

        // Применяем без save() — иначе затрём личную тему в localStorage
        setCurrentTheme(new Theme(merged));

        // Перерисовать всё, что зависит от темы
        this.system.applyGridFromTheme?.();
        this.system.applyBackgroundFromTheme?.();
        this.system.forceRedraw?.();

        // Обновить BottomBar и прочие подписчики (DesignSettingsPanel слушает)
        document.dispatchEvent(new CustomEvent('csmodular:theme-changed'));

        dlog('[PatchLoader] design applied from patch');
    }

    loadStickers(stickersData) {
        if (!Array.isArray(stickersData)) return;
        this.system.stickers = stickersData.map(data => new Sticker(data));
        this.system.forceRedraw();
        dlog(`✅ Loaded ${this.system.stickers.length} stickers`);
    }


    clearCurrentPatch() {
        // Удаляем все модули из системы
        const modulesToRemove = this.system.components.filter(comp => 
            comp instanceof Panel
        );
        
        modulesToRemove.forEach(module => {
            this.system.removeModule(module, { silent: true });
        });
        
        // Очищаем кабели
        this.patchManager.clear();

        // ⭐ Очищаем стикеры
        if (this.system) {
            this.system.stickers = [];
            this.system.selectedSticker = null;
        }
 
        // Сбрасываем moduleMap
        this.moduleMap = {
            byId: {},
            byLayer: {
                voice: [],
                fx: []
            }
        };
        this.system.minimap?._markDirty?.();
    }
    
    // === СОЗДАНИЕ МОДУЛЕЙ ===
    
    async createModuleFromDef(moduleDef) {
        
        const moduleName = moduleDef.name;
        const moduleLibrary = moduleDef.library || null;  
        const moduleId = moduleDef.id;
        const area = moduleDef.area;
        const hpos = moduleDef.hpos || 0;
        let vpos = moduleDef.vpos || 0;  
        
        // Проверяем валидность данных
        if (!moduleName) {
            console.error('❌ Module name is missing');
            return null;
        }
        
        // Конвертируем area в layer
        const layerName = area.toUpperCase() === 'FX' ? 'fx' : 'voice';

        // ⭐ Для FX: сдвигаем Y, чтобы модуль был ниже всех Voice
        if (layerName === 'fx') {
            const fxStartY = this._fxStartY || 0;
            vpos = fxStartY + vpos;   // оригинальный vpos FX — это offset внутри FX-зоны
        }

        await this.ensureModuleLoaded(moduleName, moduleLibrary);
        
        // Находим позицию
        const position = this.findModulePosition(layerName, hpos, vpos);
        
        // Создаем модуль
        const module = this.moduleFactory.createModule(moduleName, position.x, position.y, layerName);
        
        if (!module) {
            console.error(`❌ ModuleFactory failed to create module ${moduleName}`);
            dlog('ModuleFactory registry keys:', Object.keys(this.moduleFactory.moduleRegistry));
            return null;
        }
        
        // Устанавливаем слой явно (на всякий случай)
        module.layer = layerName;
        
        // Настраиваем модуль
        this.configureModule(module, moduleDef, moduleId);
        
        dlog(`✅ Module ${moduleName} created successfully`);
        return module;
    }
    
    ensureModuleLoaded(moduleName, preferredLib = null) {
        if (this.moduleFactory.moduleRegistry[moduleName]) {
            return Promise.resolve(true);
        }
        return this.loadModuleFile(moduleName, preferredLib);
    }

    async loadModuleFile(moduleName, lib = null) {
        try {
            // ⭐ 1. Если патч требует конкретную библиотеку
            if (lib) {
                // Проверим, установлена ли библиотека
                const libs = await libraryStore.listLibraries();
                const libExists = libs.some(l => l.name === lib);
                if (!libExists) {
                    throw new Error(
                        `Patch requires library "${lib}" — not installed. ` +
                        `Install it or remove the module.`
                    );
                }

                // Пробуем загрузить
                if (await this.moduleFactory.loadModule(lib, moduleName)) {
                    // ⭐ Проверим, что registry реально взял из lib
                    const registered = this.moduleFactory.moduleRegistry[moduleName];
                    if (registered && registered.library !== lib) {
                        // Коллизия: type уже был загружен из другой библиотеки
                        throw new Error(
                            `Module "${moduleName}" from library "${lib}" conflicts with ` +
                            `already-loaded "${registered.library}/${moduleName}" ` +
                            `(Csound opcode "${moduleName}" is global — only one can be loaded). ` +
                            `Remove the conflicting module or use a different type.`
                        );
                    }
                    return true;
                }

                throw new Error(
                    `Module "${moduleName}" not found in library "${lib}" ` +
                    `(library is installed, but module is missing).`
                );
            }

            // ⭐ 2. Без library в патче (v1) — старый fallback
            if (await this.moduleFactory.loadModule('user', moduleName)) {
                return true;
            }
            const all = await libraryStore.listLibraries();
            for (const entry of all) {
                if (await this.moduleFactory.loadModule(entry.name, moduleName)) {
                    console.warn(
                        `[PatchLoader] "${moduleName}" loaded from fallback "${entry.name}" ` +
                        `(patch has no "library" field — legacy v1)`
                    );
                    return true;
                }
            }

            throw new Error(
                `Module "${moduleName}" not found in any installed library.`
            );
        } catch (error) {
            console.error(`❌ Failed to load module ${moduleName}:`, error);
            throw error;
        }
    }
    
    findModulePosition(layerName, preferredX, preferredY) {
        if (this.system.isGridCellFree(layerName, preferredX, preferredY, PANEL_GRID_WIDTH, 1)) {
            return { x: preferredX, y: preferredY };
        }
        
        const freeSpace = this.system.findFreeSpace(layerName, PANEL_GRID_WIDTH, 1, preferredX, preferredY);
        if (freeSpace) {
            dlog(`Position occupied, moving to [${freeSpace.gridX}, ${freeSpace.gridY}]`);
            return freeSpace;
        }
        
        return { x: preferredX, y: preferredY };
    }
    
    configureModule(module, moduleDef, moduleId) {
        
        module.jsonId = moduleId;
        module.jsonName = moduleDef.name;
        module.parentSystem = this.system;
        
        const registryDef = this.system.moduleFactory.moduleRegistry[moduleDef.name];
        module.library = moduleDef.library || registryDef?.library || null;
        const typeId = registryDef?.type || moduleDef.name;
        if (this.system.csoundGen) {
            this.system.csoundGen.addModule({
                typeId,
                instanceId: moduleId,
                instanceName: moduleDef.name,
                layer: module.layer,
                parameters: this._parseParameters(moduleDef.parameters),
                mode: this._parseModes(moduleDef.modes),
                defaultParams: registryDef?.defaultParams || [0],
                defaultMode: registryDef?.mode || [],
                inlets: registryDef?.inputs || 1,
                outlets: registryDef?.outputs || 1,
                isUser: registryDef?.isUser === true,
            });
        }

        if (this.system.layerManager && this.system.layerManager.layers[module.layer]) {
            this.system.layerManager.layers[module.layer].modules.push(module);
        } else {
            // Fallback для совместимости
            this.system.layers[module.layer].modules.push(module);
        }
        
        // Добавляем в общий массив components
        this.system.components.push(module);
        
        // Сохраняем в moduleMap
        this.moduleMap.byId[moduleId] = module;
        this.moduleMap.byLayer[module.layer].push(module);

        // Устанавливаем parentModule для ВСЕХ компонентов
        let parentModuleSetCount = 0;
        
        module.components.forEach((component) => {
            // ВАЖНО: Используем setParentModule из BaseJack
            if (component.setParentModule) {
                component.setParentModule(module);
                parentModuleSetCount++;
            }
            
            // Устанавливаем parameterId из id компонента
            if (component.id !== undefined) {
                component.parameterId = parseInt(component.id) || 0;
            }
        });

        // ⭐ Пересоздаём csoundChannel с правильным jsonId.
        // ModuleFactory создал канал с panel.moduleId (внутренний счётчик),
        // а CsoundGenerator.formatModuleLine использует module.jsonId (из патча).
        module.components.forEach((component) => {
            if (component.csoundChannel && component.id !== undefined) {
                component.csoundChannel =
                    `module_${moduleDef.name}_${moduleId}_${component.id}`;
            }
        });

        // ⭐ Применяем сохранённые параметры (Knob/Slider/Button*)
        if (moduleDef.parameters) {
            this.applyParameters(module, moduleDef.parameters);
        }

        // ⭐ MIDI-маппинги
        if (Array.isArray(moduleDef.midiMappings)) {
            for (const m of moduleDef.midiMappings) {
                const comp = module.components.find(
                    c => String(c.id) === String(m.componentId),
                );
                if (!comp) continue;
                comp.midiMapping = { cc: m.cc, channel: m.channel };
            }
        }

        if (moduleDef.customColor) {
            // ⭐ Новый формат: отдельное поле
            module.customColor = moduleDef.customColor;
            //dlog(`🎨 Loaded color from customColor field: ${moduleDef.customColor}`);
        } else if (moduleDef.parameters) {
            // Fallback: старый формат — цвет в конце parameters
            try {
                const parameters = JSON.parse(moduleDef.parameters);
                const lastParam = parameters[parameters.length - 1];
                // ⭐ Принимаем hex, hsl, rgb
                if (typeof lastParam === 'string' && (
                    lastParam.startsWith('#') ||
                    lastParam.startsWith('hsl') ||
                    lastParam.startsWith('rgb')
                )) {
                    module.customColor = lastParam;
                    //dlog(`🎨 Loaded color from parameters: ${lastParam}`);
                }
            } catch (error) {}
        }

        // ⭐ Регистрируем LED/MiniVU-каналы (как в main.addNewModuleAtPosition)
        if (this.system.csoundEngine && module.components) {
            const leds = module.components.filter(c => c.constructor.name === 'LED');
            leds.forEach(led => {
                if (led.sourceComponentId === null || led.sourceComponentId === undefined) return;
                const channelName = `led_${moduleDef.name}_${moduleId}_${led.id}`;
                led.sourceChannel = channelName;
                this.system.csoundEngine.registerLedChannel(channelName);
            });

            const mvus = module.components.filter(c => c.constructor.name === 'MiniVU');
            mvus.forEach(mvu => {
                if (mvu.sourceComponentId === null || mvu.sourceComponentId === undefined) return;
                const channelName = `mvu_${moduleDef.name}_${moduleId}_${mvu.id}`;
                mvu.sourceChannel = channelName;
                this.system.csoundEngine.registerLedChannel(channelName);
            });
        }

    }

    _parseParameters(raw) {
        if (!raw) return [];
        try {
            const arr = JSON.parse(raw);
            return Array.isArray(arr) ? arr : [];
        } catch { return []; }
    }

    _parseModes(raw) {
        if (!raw) return [];
        try {
            const arr = JSON.parse(raw);
            return Array.isArray(arr) ? arr : [];
        } catch { return []; }
    }


    applyParameters(module, parametersString) {
        try {
            const parameters = JSON.parse(parametersString);
            module.components.forEach(component => {
                if (component.parameterId !== undefined) {
                    const paramIndex = component.parameterId;
                    if (paramIndex >= 0 && paramIndex < parameters.length) {
                        const value = parameters[paramIndex];
                        if (component.setValue) component.setValue(value);
                        else if (component.value !== undefined) component.value = value;
                    }
                }
            });
        } catch (error) {
            console.error('Failed to parse parameters:', error);
        }
    }
    
    // === СОЗДАНИЕ КАБЕЛЕЙ ===
    
    createCables(cablesData) {
        let success = 0;
        let fail = 0;
        
        for (const cableDef of cablesData) {
            try {
                const created = this.createCable(cableDef);
                if (created) success++;
                else fail++;
            } catch (error) {
                console.error('Error creating cable:', error);
                fail++;
            }
        }
        
        dlog(`Cables: ${success} created, ${fail} failed`);
    }

    debugModuleMap() {
        console.log('\n--- DETAILED BY ID ---');
        Object.entries(this.moduleMap.byId).forEach(([id, module]) => {
            console.log(`  ${id}: ${module.jsonName || module.title} (layer: ${module.layer})`);
        });

        console.log('\n--- DETAILED BY LAYER ---');
        console.log('Voice:');
        this.moduleMap.byLayer.voice.forEach(module => {
            console.log(`  ${module.jsonId}: ${module.jsonName || module.title}`);
        });

        console.log('\nFX:');
        this.moduleMap.byLayer.fx.forEach(module => {
            console.log(`  ${module.jsonId}: ${module.jsonName || module.title}`);
        });
    }

    /**
     * Jack components of a module in the given direction, sorted by id.
     * Single source of jack ordering for createCable.
     * @param {Panel} module
     * @param {'in'|'out'} direction
     * @returns {Array<Input|Output>}
     */
    _sortedJacks(module, direction) {
        const targetType = direction === 'out' ? 'Output' : 'Input';
        const jacks = (module.components || []).filter(
            c => c.constructor?.name === targetType
        );
        // ⭐ Sort by ConnectorIndex (positional index in definition.inputs/outputs).
        //    Fallback to id for legacy modules without ConnectorIndex.
        jacks.sort((a, b) => {
            const ai = a.ConnectorIndex;
            const bi = b.ConnectorIndex;
            if (ai !== undefined && bi !== undefined) return ai - bi;
            // Legacy fallback: sort by id
            return parseInt(a.id || a.originalID || '0') -
                   parseInt(b.id || b.originalID || '0');
        });
        return jacks;
    }

    findJackByPin(module, connectorIndex, pin) {
        const sortedJacks = this._sortedJacks(module, pin);
        const targetIndex = parseInt(connectorIndex);

        if (targetIndex >= 0 && targetIndex < sortedJacks.length) {
            const foundJack = sortedJacks[targetIndex];
            if (!foundJack.parentModule) {
                foundJack.parentModule = module;
                foundJack.module = module;
            }
            return foundJack;
        }

        console.error(
            `❌ Jack index ${targetIndex} out of range 0..${sortedJacks.length - 1}`
        );
        return null;
    }

    createCable(cableDef) {
        dlog(`🔗 createCable:`, {
            fromId: cableDef.from?.id,
            toId: cableDef.to?.id,
            fromJack: cableDef.from?.jack,
            toJack: cableDef.to?.jack
        });
        
        const fromModuleId = cableDef.from.id;
        const toModuleId = cableDef.to.id;
        const fromConnectorIndex = cableDef.from.jack;
        const toConnectorIndex = cableDef.to.jack;
        const fromPin = cableDef.from.pin;
        const toPin = cableDef.to.pin;
        
        // Ищем модули в исправленной структуре

        
        const fromModule = this.moduleMap.byId[fromModuleId];
        const toModule = this.moduleMap.byId[toModuleId];
        
        if (!fromModule || !toModule) {
            console.error(`❌ Modules not found in moduleMap!`);
            console.error(`   fromModuleId ${fromModuleId}:`, !!fromModule);
            console.error(`   toModuleId ${toModuleId}:`, !!toModule);
            
            // Покажем какие модули есть
            Object.entries(this.moduleMap.byId).forEach(([id, module]) => {
                dlog(`     ${id}: ${module.jsonName || module.title} (layer: ${module.layer})`);
            });
            
            return false;
        }
        
        // Проверяем, что модули в одном слое
        if (fromModule.layer !== toModule.layer) {
            console.error(`❌ Cross-layer cable not allowed: ${fromModule.layer} ↔ ${toModule.layer}`);
            return false;
        }

        // Ищем джеки (теперь с подробным логированием внутри)
        const fromJack = this.findJackByPin(fromModule, fromConnectorIndex, fromPin);
        const toJack = this.findJackByPin(toModule, toConnectorIndex, toPin);
        
        if (!fromJack || !toJack) {
            console.error('❌ Failed to find jacks');
            console.error(`   fromJack:`, !!fromJack);
            console.error(`   toJack:`, !!toJack);
            return false;
        }
        
        // Создаем кабель
        const cable = this.patchManager.addCable(fromJack, toJack);
        
        if (cable) {
            // Если есть customColor - устанавливаем
            if (cableDef.customColor) {
                cable.setVisualColor(cableDef.customColor);
            }
            return true;
        } else {
            console.error(`❌ PatchManager failed to create cable`);
            return false;
        }
    }
    

    // === УТИЛИТЫ ===
    
    mapColor(colorName) {
        const colorMap = {
            'red': '#ff0000',
            'green': '#00ff00',
            'blue': '#0000ff',
            'yellow': '#ffff00',
            'orange': '#ffa500',
            'purple': '#800080',
            'cyan': '#00ffff',
            'magenta': '#ff00ff'
        };
        
        return colorMap[(colorName || 'red').toLowerCase()] || colorMap.red;
    }
    
    // === ЗАГРУЗКА ФАЙЛОВ JSON ===

    /**
     * Load a builtin patch from public/patches/<name>.json.
     * Works both in web (fetch from served public/) and Tauri
     * (public/ is bundled into the app).
     * @param {string} name — patch name without .json
     * @returns {Promise<{success: boolean, filename?: string, error?: string}>}
     */
    async loadBuiltinPatch(name, opts = {}) {
        try {
            const res = await fetch(`/patches/${name}.json`);
            if (!res.ok) {
                throw new Error(`HTTP ${res.status} for /patches/${name}.json`);
            }
            const text = await res.text();

            if (/^\s*<(!doctype|html)/i.test(text)) {
                throw new Error(`/patches/${name}.json returned HTML (SPA fallback)`);
            }

            const patchData = JSON.parse(text);
            this.system.undoManager?.clear();
            await this.loadPatch(patchData, opts);   // ⭐ проброс

            return { success: true, filename: `${name}.json`, data: patchData };
        } catch (error) {
            console.error(`[PatchLoader] loadBuiltinPatch("${name}") failed:`, error);
            return { success: false, error: error.message };
        }
    }

    async loadPatchFromFile() {
        return new Promise((resolve) => {
            const input = createFileInput();

            triggerFileInput(input, async (file) => {
                try {
                    this.system.undoManager?.clear();
                    const text = await file.text();
                    const patchData = JSON.parse(text);

                    await this.loadPatch(patchData);
                    resolve({ success: true, filename: file.name, data: patchData });

                } catch (error) {
                    resolve({ success: false, error: error.message });
                }
            });
        });
    }

}