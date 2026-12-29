// src/patch/PatchSerializer.js
import { Panel } from '../components/Panel.js';
import { DEFAULT_THEME } from '../theme/defaults.js';

/**
 * Pure serializer: turns the current patch state into JSON.
 * No DOM, no file dialogs, no notifications.
 */
export class PatchSerializer {
    /**
     * @param {Object} opts
     * @param {Function} opts.getCurrentTheme — returns current Theme instance
     */
    constructor({ getCurrentTheme } = {}) {
        this._getCurrentTheme = getCurrentTheme;
    }

    /**
     * Build full patch JSON.
     */
    exportPatchToJson({
        filename,
        components,
        cables,
        stickers,
        wavetables,
        wavetableSize,
        moduleRegistry,
        generateJsonId,
        getComponentJsonId,
    }) {
        return {
            filename: filename || 'export.json',
            modules: this.collectModulesForExport({
                components,
                moduleRegistry,
                generateJsonId,
            }),
            cables: this.collectCablesForExport({
                cables,
                getComponentJsonId,
            }),
            stickers: (stickers || []).map(s => s.toJSON()),
            design: this.collectDesignForExport(),
            wavetables: {
                ftsize: wavetableSize,
                tables: [...(wavetables || new Map()).entries()]
                    .sort((a, b) => a[0] - b[0])
                    .map(([num, t]) => ({
                        num,
                        gen: t.gen,
                        params: t.params,
                        size: t.size,
                    })),
            },
            textpad: '',
        };
    }

    /**
     * Collect full theme settings for export.
     */
    collectDesignForExport() {
        const theme = this._getCurrentTheme?.();
        const s = theme?.settings || {};
        const d = DEFAULT_THEME;
        return {
            lcd: {
                color:           s.lcd?.color           ?? d.lcd.color,
                glow:            s.lcd?.glow            ?? d.lcd.glow,
                panelOpacity:    s.lcd?.panelOpacity    ?? d.lcd.panelOpacity,
                lineWeight:      s.lcd?.lineWeight      ?? d.lcd.lineWeight,
            },
            cables: {
                audioWidth:      s.cables?.audioWidth   ?? d.cables.audioWidth,
                controlWidth:    s.cables?.controlWidth ?? d.cables.controlWidth,
                glow:            s.cables?.glow         ?? d.cables.glow,
            },
            background: {
                image:           s.background?.image           ?? null,
                parallax:        s.background?.parallax        ?? true,
                parallaxStrength:s.background?.parallaxStrength ?? 20,
            },
            grid: {
                multX:           s.grid?.multX ?? 1,
                multY:           s.grid?.multY ?? 1,
                snap:            s.grid?.snap  ?? true,
                size:            s.grid?.size  ?? 4,
            },
        };
    }

    /**
     * Collect modules data for export.
     */
    collectModulesForExport({ components, moduleRegistry, generateJsonId }) {
        const panels = (components || []).filter(
            c => c && (c instanceof Panel || c.constructor?.name === 'Panel')
        );
        return panels.map(module => {
            const parameters = this.collectModuleParameters(module);
            const def = moduleRegistry?.[module.jsonName || module.type];
            const library = module.library || def?.library || null;
            return {
                name: module.jsonName || module.type || 'Unknown',
                library,
                id: module.jsonId || (generateJsonId ? generateJsonId(module) : 0),
                type: module.typeID || 0,
                parameters: JSON.stringify(parameters),
                modes: [],
                area: (module.layer || 'voice').toUpperCase(),
                hpos: module.gridX || 0,
                vpos: module.gridY || 0,
                customColor: module.customColor || null,
                midiMappings: this._collectMidiMappings(module),
            };
        });
    }

    /**
     * Collect MIDI mappings of a single module.
     */
    _collectMidiMappings(module) {
        const out = [];
        if (!module.components) return out;
        for (const comp of module.components) {
            if (!comp.midiMapping) continue;
            out.push({
                componentId: String(comp.id),
                cc: comp.midiMapping.cc,
                channel: comp.midiMapping.channel,
            });
        }
        return out;
    }

    /**
     * Collect parameters of a single module.
     */
    collectModuleParameters(module) {
        const params = [];
        const INTERACTIVE_TYPES = new Set([
            'Knob', 'Slider',
            'ButtonFlat', 'ButtonRadio', 'ButtonIncDec', 'ButtonText',
            'PartSelector', 'TextEdit',
        ]);
        (module.components || []).forEach(component => {
            const type = component.constructor?.name;
            if (!INTERACTIVE_TYPES.has(type)) return;
            if (component.parameterId === undefined) return;
            const index = component.parameterId;
            let value = 0;
            if (component.getValue) value = component.getValue();
            else if (component.value !== undefined) value = component.value;
            else if (component.currentValue !== undefined) value = component.currentValue;
            else if (component.selectedIndex !== undefined) value = component.selectedIndex;
            params[index] = value;
        });
        for (let i = 0; i < params.length; i++) {
            if (params[i] === undefined) params[i] = 0;
        }
        return params;
    }

    /**
     * Collect cables data for export.
     */
    collectCablesForExport({ cables, getComponentJsonId }) {
        return (cables || [])
            .map(cable => {
                const fromModule = cable.fromJack?.parentModule;
                const toModule = cable.toJack?.parentModule;
                if (!fromModule || !toModule) return null;
                const fromConnectorIndex = getComponentJsonId(cable.fromJack);
                const toConnectorIndex = getComponentJsonId(cable.toJack);
                const fromPin =
                    cable.fromJack.constructor?.name === 'Output' ? 'out' : 'in';
                const toPin =
                    cable.toJack.constructor?.name === 'Input' ? 'in' : 'out';
                return {
                    from: {
                        module: fromModule.jsonName || fromModule.type,
                        id: fromModule.jsonId,
                        jack: fromConnectorIndex,
                        pin: fromPin,
                    },
                    to: {
                        module: toModule.jsonName || toModule.type,
                        id: toModule.jsonId,
                        jack: toConnectorIndex,
                        pin: toPin,
                    },
                    color: cable.typeColor,
                    customColor: cable.visualColor,
                    type: 'out-in',
                    area: (fromModule.layer || 'voice').toUpperCase(),
                };
            })
            .filter(cable => cable !== null);
    }
}

/**
 * Get ConnectorIndex of a component (jack).
 * Pure utility — no side effects.
 */
export function getComponentJsonId(component) {
    if (!component ||
        component.ConnectorIndex === undefined ||
        component.ConnectorIndex === null) {
        console.warn(`Component has no ConnectorIndex:`, component);
        return 0;
    }
    return parseInt(component.ConnectorIndex) || 0;
}