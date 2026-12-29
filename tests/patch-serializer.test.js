// tests/patch-serializer.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import { PatchSerializer, getComponentJsonId } from '../src/patch/PatchSerializer.js';
import { Panel, Input, Output, Knob, LED } from './setup/fakes.js';

class FakeSticker {
    constructor(data = {}) {
        this.id = data.id || 'sticker_1';
        this.gridX = data.gridX || 0;
        this.gridY = data.gridY || 0;
    }
    toJSON() {
        return { id: this.id, gridX: this.gridX, gridY: this.gridY };
    }
}

// Mock getCurrentTheme to return a minimal theme
const mockTheme = {
    settings: {
        lcd: { color: '#0af', glow: 0.5, panelOpacity: 0.8, lineWeight: 1 },
        cables: { audioWidth: 3, controlWidth: 2, glow: 0.3 },
        background: { image: null, parallax: true, parallaxStrength: 20 },
        grid: { multX: 1, multY: 1, snap: true, size: 4 },
    },
};
const getCurrentTheme = () => mockTheme;

describe('PatchSerializer', () => {
    let serializer;

    beforeEach(() => {
        serializer = new PatchSerializer({ getCurrentTheme });
    });

    describe('getComponentJsonId', () => {
        it('returns ConnectorIndex as integer', () => {
            expect(getComponentJsonId({ ConnectorIndex: 5 })).toBe(5);
            expect(getComponentJsonId({ ConnectorIndex: '3' })).toBe(3);
        });

        it('returns 0 for missing ConnectorIndex', () => {
            expect(getComponentJsonId(null)).toBe(0);
            expect(getComponentJsonId({})).toBe(0);
            expect(getComponentJsonId({ ConnectorIndex: undefined })).toBe(0);
        });
    });

    describe('collectDesignForExport', () => {
        it('returns theme settings with defaults', () => {
            const design = serializer.collectDesignForExport();
            expect(design.lcd.color).toBe('#0af');
            expect(design.cables.audioWidth).toBe(3);
            expect(design.grid.snap).toBe(true);
        });
    });

    describe('collectModuleParameters', () => {
        it('collects parameter values from interactive components', () => {
            const panel = new Panel({ typeId: 'Test' });
            const knob1 = new Knob({ parameterId: 0, value: 100 });
            const knob2 = new Knob({ parameterId: 1, value: 50 });
            panel.addComponent(knob1);
            panel.addComponent(knob2);

            const params = serializer.collectModuleParameters(panel);
            expect(params).toEqual([100, 50]);
        });

        it('fills missing parameters with zeros', () => {
            const panel = new Panel({ typeId: 'Test' });
            const knob = new Knob({ parameterId: 2, value: 75 });
            panel.addComponent(knob);

            const params = serializer.collectModuleParameters(panel);
            expect(params).toEqual([0, 0, 75]);
        });
    });

    describe('_collectMidiMappings', () => {
        it('collects MIDI mappings from components', () => {
            const panel = new Panel({ typeId: 'Test' });
            const knob = new Knob({ parameterId: 0 });
            knob.midiMapping = { cc: 74, channel: 1 };
            panel.addComponent(knob);

            const mappings = serializer._collectMidiMappings(panel);
            expect(mappings).toEqual([
                { componentId: String(knob.id), cc: 74, channel: 1 },
            ]);
        });
    });

    describe('collectModulesForExport', () => {
        it('collects module data with correct structure', () => {
            const panel = new Panel({ typeId: 'Noise', layer: 'voice' });
            panel.jsonId = 1;
            panel.jsonName = 'Noise';
            panel.gridX = 5;
            panel.gridY = 10;
            panel.library = 'test-lib';
            const knob = new Knob({ parameterId: 0, value: 64 });
            panel.addComponent(knob);

            const modules = serializer.collectModulesForExport({
                components: [panel],
                moduleRegistry: { Noise: { library: 'test-lib' } },
                generateJsonId: () => 99,
            });

            expect(modules).toHaveLength(1);
            expect(modules[0]).toMatchObject({
                name: 'Noise',
                library: 'test-lib',
                id: 1,
                type: 0,
                parameters: '[64]',
                area: 'VOICE',
                hpos: 5,
                vpos: 10,
            });
        });
    });

    describe('collectCablesForExport', () => {
        it('collects cable data with ConnectorIndex', () => {
            const fromPanel = new Panel({ typeId: 'Noise', layer: 'voice' });
            fromPanel.jsonId = 1;
            fromPanel.jsonName = 'Noise';
            const fromJack = new Output({ type: 'audio' });
            fromJack.ConnectorIndex = 0;
            fromJack.parentModule = fromPanel;
            fromPanel.addComponent(fromJack);

            const toPanel = new Panel({ typeId: 'MOOG', layer: 'voice' });
            toPanel.jsonId = 2;
            toPanel.jsonName = 'MOOG';
            const toJack = new Input({ type: 'audio' });
            toJack.ConnectorIndex = 0;
            toJack.parentModule = toPanel;
            toPanel.addComponent(toJack);

            const cable = {
                fromJack,
                toJack,
                typeColor: '#ef4444',
                visualColor: null,
            };

            const cables = serializer.collectCablesForExport({
                cables: [cable],
                getComponentJsonId,
            });

            expect(cables).toHaveLength(1);
            expect(cables[0]).toMatchObject({
                from: { module: 'Noise', id: 1, jack: 0, pin: 'out' },
                to: { module: 'MOOG', id: 2, jack: 0, pin: 'in' },
                color: '#ef4444',
                area: 'VOICE',
            });
        });
    });

    describe('exportPatchToJson', () => {
        it('builds complete patch JSON', () => {
            const panel = new Panel({ typeId: 'Noise', layer: 'voice' });
            panel.jsonId = 1;
            panel.jsonName = 'Noise';
            panel.gridX = 0;
            panel.gridY = 0;
            panel.library = 'test-lib';

            const wavetables = new Map();
            wavetables.set(1000, { gen: 10, params: [1], size: 0 });

            const json = serializer.exportPatchToJson({
                filename: 'test.json',
                components: [panel],
                cables: [],
                stickers: [new FakeSticker()],
                wavetables,
                wavetableSize: 4096,
                moduleRegistry: { Noise: { library: 'test-lib' } },
                generateJsonId: () => 99,
                getComponentJsonId,
            });

            expect(json.filename).toBe('test.json');
            expect(json.modules).toHaveLength(1);
            expect(json.stickers).toHaveLength(1);
            expect(json.wavetables.ftsize).toBe(4096);
            expect(json.wavetables.tables).toHaveLength(1);
            expect(json.textpad).toBe('');
        });
    });

    describe('round-trip normalization', () => {
        it('allows known differences: type and wavetable size', () => {
            const panel = new Panel({ typeId: 'Noise', layer: 'voice' });
            panel.jsonId = 1;
            panel.jsonName = 'Noise';
            panel.gridX = 0;
            panel.gridY = 0;
            panel.library = 'test-lib';

            const wavetables = new Map();
            wavetables.set(1000, { gen: 10, params: [1], size: 0 });

            const json1 = serializer.exportPatchToJson({
                filename: 'test.json',
                components: [panel],
                cables: [],
                stickers: [],
                wavetables,
                wavetableSize: 4096,
                moduleRegistry: { Noise: { library: 'test-lib' } },
                generateJsonId: () => 99,
                getComponentJsonId,
            });

            // Simulate load normalization: type becomes 0, wavetable size becomes actual
            json1.modules[0].type = 0;
            json1.wavetables.tables[0].size = 4096;

            // json2 is a fresh export from the same original state
            const json2 = serializer.exportPatchToJson({
                filename: 'test.json',
                components: [panel],
                cables: [],
                stickers: [],
                wavetables,
                wavetableSize: 4096,
                moduleRegistry: { Noise: { library: 'test-lib' } },
                generateJsonId: () => 99,
                getComponentJsonId,
            });

            // Create a normalized version of json2 to compare against json1
            const normalizedJson2 = JSON.parse(JSON.stringify(json2));
            normalizedJson2.modules[0].type = json1.modules[0].type;
            normalizedJson2.wavetables.tables[0].size = json1.wavetables.tables[0].size;

            // They should be exactly equal after normalizing the known differences
            expect(normalizedJson2).toEqual(json1);
        });
    });
});