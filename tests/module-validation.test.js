// tests/module-validation.test.js
//
// Static validation for every module in every library (Step B, static part).
// Checks file existence, opcode argument counts, component IDs, and mapping tables.

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const LIBRARIES_DIR = join(ROOT, 'public', 'libraries');
const TABLES_DIR = join(ROOT, 'public', 'csound', 'mapping_tables');

// 1. Load root libraries index synchronously
const libsIndexPath = join(LIBRARIES_DIR, '_index.json');
const librariesIndex = JSON.parse(readFileSync(libsIndexPath, 'utf-8'));

// 2. Load value_maps.json synchronously
const mapsPath = join(TABLES_DIR, 'value_maps.json');
const valueMaps = existsSync(mapsPath) ? JSON.parse(readFileSync(mapsPath, 'utf-8')) : {};

// 3. Collect all modules synchronously for describe.each
const allModules = [];
for (const libName of librariesIndex.libraries || []) {
    const libIndexPath = join(LIBRARIES_DIR, libName, '_index.json');
    if (!existsSync(libIndexPath)) continue;
    
    const libIndex = JSON.parse(readFileSync(libIndexPath, 'utf-8'));
    for (const modEntry of libIndex.modules || []) {
        allModules.push({
            libName,
            name: modEntry.name,
            status: modEntry.status,
            jsPath: join(LIBRARIES_DIR, libName, 'modules', `${modEntry.name}.js`),
            txtPath: join(LIBRARIES_DIR, libName, 'modules', `${modEntry.name}.txt`),
        });
    }
}

// --- Helper functions ---

async function loadModuleDefinition(lib, name) {
    const filePath = join(LIBRARIES_DIR, lib, 'modules', `${name}.js`);
    const fileUrl = pathToFileURL(filePath).href;
    try {
        const mod = await import(fileUrl);
        for (const key of Object.keys(mod)) {
            const def = mod[key];
            if (def && typeof def === 'object' && (def.components || def.inputs || def.outputs)) {
                return def;
            }
        }
        return null;
    } catch (e) {
        return null;
    }
}

function extractMapTables(udoText) {
    if (!udoText) return [];
    const names = [];
    for (const line of udoText.split('\n')) {
        const m = line.match(/;\s*@\s*map\s+(.+)$/);
        if (m) {
            const lineNames = m[1].trim().split(/\s+/);
            lineNames.forEach(n => { if (n) names.push(n); });
        }
    }
    return names;
}

function getExpectedArgCount(def) {
    let count = (def.params?.length || 0) + 
                (def.modes?.length || 0) + 
                (def.inputs?.length || 0) + 
                (def.outputs?.length || 0);
    if (def.needsVoiceId) count += 1;
    return count;
}

function getActualArgCount(udoText) {
    const match = udoText.match(/opcode\s+\w+\s*,\s*\d+\s*,\s*([a-zA-Z]*)/);
    if (match) return match[1].length;
    return -1;
}

// --- Tests ---

describe('Module Validation (Static)', () => {
    describe.each(allModules)('Module: $libName / $name', ({ libName, name, status, jsPath, txtPath }) => {
        
        it('files exist', () => {
            expect(existsSync(jsPath), `Module "${name}" has no .js file`).toBe(true);
            expect(existsSync(txtPath), `Module "${name}" has no .txt file`).toBe(true);
        });

        it('opcode arguments match definition', async () => {
            const udoText = readFileSync(txtPath, 'utf-8');
            const def = await loadModuleDefinition(libName, name);
            expect(def, `Module "${name}" could not be loaded`).not.toBeNull();

            const expectedArgs = getExpectedArgCount(def);
            const actualArgs = getActualArgCount(udoText);
            
            expect(
                actualArgs, 
                `Module "${name}" opcode arg count mismatch. Expected ${expectedArgs}, got ${actualArgs}. Check params, inputs, outputs, modes, and needsVoiceId.`
            ).toBe(expectedArgs);
        });

        it('component IDs are valid and unique', async () => {
            const def = await loadModuleDefinition(libName, name);
            expect(def).not.toBeNull();

            const compIds = new Set(def.components.map(c => String(c.id)));
            const allRefs = [...(def.params || []), ...(def.modes || []), ...(def.inputs || []), ...(def.outputs || [])];
            
            for (const ref of allRefs) {
                expect(compIds.has(String(ref)), `Module "${name}" references non-existent component ID: ${ref}`).toBe(true);
            }

            expect(
                def.components.length, 
                `Module "${name}" has duplicate component IDs`
            ).toBe(new Set(def.components.map(c => String(c.id))).size);
        });

        it('mapping tables exist in value_maps.json', () => {
            const udoText = readFileSync(txtPath, 'utf-8');
            const mapTables = extractMapTables(udoText);
            
            for (const table of mapTables) {
                expect(
                    valueMaps[table], 
                    `Module "${name}" uses mapping table "${table}" which is missing from value_maps.json`
                ).toBeDefined();
                expect(
                    Array.isArray(valueMaps[table]), 
                    `Module "${name}" mapping table "${table}" is not an array`
                ).toBe(true);
            }
        });
    });
});