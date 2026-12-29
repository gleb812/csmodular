// src/debug/consoleHelpers.js
import { Panel } from '../components/Panel.js';

/**
 * Install debug helpers on the window object for console use.
 * Must be called after ModularSystem is created.
 * @param {object} system - the ModularSystem instance
 */
export function installDebugHelpers(system) {
    window.debugModuleInfo = (index = 0) => {
        if (!system || !system.components[index]) {
            console.error('Module not found');
            return;
        }
        const module = system.components[index];
        console.log('=== DEBUG MODULE INFO ===');
        console.log('Module:', module);
        console.log('Title:', module.title);
        console.log('Type:', module.type);
        console.log('JSON Name:', module.jsonName);
        console.log('JSON ID:', module.jsonId);
        console.log('Module ID:', module.moduleId);
        console.log('Layer:', module.layer);
        if (system.moduleFactory) {
            const moduleType = module.jsonName || module.type;
            const definition = system.moduleFactory.moduleRegistry[moduleType];
            console.log('Definition:', definition);
            if (definition) {
                console.log('Definition keys:', Object.keys(definition));
                console.log('Has typeID?', 'typeID' in definition);
                console.log('Has type?', 'type' in definition);
            }
        }
    };

    window.debugAllModules = () => {
        if (!system) return;
        console.log('=== ALL MODULES ===');
        system.components.forEach((module, i) => {
            console.log(`[${i}] ${module.title || 'unnamed'}`, {
                type: module.type,
                jsonName: module.jsonName,
                jsonId: module.jsonId,
                moduleId: module.moduleId,
            });
        });
    };

    window.debugFactory = () => {
        if (!system?.moduleFactory?.moduleRegistry) return;
        console.log('=== MODULE FACTORY REGISTRY ===');
        const registry = system.moduleFactory.moduleRegistry;
        Object.keys(registry).forEach((key) => {
            const def = registry[key];
            console.log(`\n"${key}":`, {
                displayName: def.displayName,
                typeID: def.typeID,
                type: def.type,
                gridHeight: def.gridHeight,
                components: def.components?.length || 0,
            });
        });
    };

    window.debugSystem = () => {
        console.log('=== DEBUG COMMANDS ===');
        console.log('debugSystem() - show this message');
        console.log('debugState() - system state');
        console.log('debugModules() - list of modules');
        console.log('debugModuleMap() - detailed module map');
        console.log('debugCables() - list of cables');
    };

    window.debugState = () => {
        console.log('=== SYSTEM STATE ===');
        console.log(`Components: ${system.components.length}`);
        console.log(`Cables: ${system.patchManager.cables.length}`);

        console.log('\n=== LAYERS (from layerManager) ===');
        if (system.layerManager) {
            Object.entries(system.layerManager.layers).forEach(([name, layer]) => {
                console.log(`${name}: ${layer.modules.length} modules`);
            });
        }

        if (system.patchLoader?.moduleMap) {
            console.log('\n=== MODULE MAP (NEW STRUCTURE) ===');
            console.log(`Total in byId: ${Object.keys(system.patchLoader.moduleMap.byId || {}).length}`);
            console.log(`Voice layer: ${(system.patchLoader.moduleMap.byLayer?.voice || []).length}`);
            console.log(`FX layer: ${(system.patchLoader.moduleMap.byLayer?.fx || []).length}`);

            console.log('\n=== DETAILS ===');
            Object.entries(system.patchLoader.moduleMap.byId || {}).forEach(([id, module]) => {
                console.log(`  ${id}: ${module.jsonName || module.title} (layer: ${module.layer})`);
            });
        }

        console.log('\n=== INTEGRITY CHECK ===');
        const panels = system.components.filter(c => c instanceof Panel);
        console.log(`Panels in components: ${panels.length}`);
        panels.forEach((panel, i) => {
            console.log(`  [${i}] ${panel.title} (jsonId: ${panel.jsonId}, layer: ${panel.layer})`);
        });
    };

    window.debugModules = () => {
        console.log('=== MODULES ===');
        system.components.forEach((comp, i) => {
            if (comp instanceof Panel) {
                console.log(`[${i}] ${comp.title} (id: ${comp.moduleId}, jsonId: ${comp.jsonId})`);
            }
        });
    };

    window.debugModuleMap = () => {
        console.log('=== MODULE MAP DETAILED ===');
        if (!system.patchLoader?.moduleMap) {
            console.log('❌ moduleMap not available');
            return;
        }
        const map = system.patchLoader.moduleMap;
        console.log(`📊 By ID (${Object.keys(map.byId || {}).length}):`);
        Object.entries(map.byId || {}).forEach(([id, module]) => {
            console.log(`  ${id}: ${module.jsonName || module.title} (layer: ${module.layer})`);
        });
        console.log(`\n📊 By Layer Voice (${(map.byLayer?.voice || []).length}):`);
        (map.byLayer?.voice || []).forEach((module) => {
            console.log(`  ${module.jsonId}: ${module.jsonName || module.title}`);
        });
        console.log(`\n📊 By Layer FX (${(map.byLayer?.fx || []).length}):`);
        (map.byLayer?.fx || []).forEach((module) => {
            console.log(`  ${module.jsonId}: ${module.jsonName || module.title}`);
        });
    };

    window.debugCables = () => {
        console.log('=== CABLES ===');
        system.patchManager.cables.forEach((cable, i) => {
            const from = cable.fromJack?.parentModule?.title || 'unknown';
            const to = cable.toJack?.parentModule?.title || 'unknown';
            console.log(`[${i}] ${from} → ${to}`);
        });
    };
}