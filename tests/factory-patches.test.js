// tests/factory-patches.test.js
import { describe, it, expect, beforeAll } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PATCHES_DIR = join(ROOT, 'public', 'patches');
const LIBRARIES_DIR = join(ROOT, 'public', 'libraries');

// Синхронно читаем список файлов, чтобы describe.each сработал корректно
let patchFiles = [];
try {
    const allFiles = readdirSync(PATCHES_DIR);
    patchFiles = allFiles.filter(f => f.toLowerCase().endsWith('.json') && f.toLowerCase() !== 'factory.json');
    console.log(`[DEBUG] Found patch files:`, patchFiles);
} catch (e) {
    console.warn(`⚠️ Could not read patches directory ${PATCHES_DIR}:`, e.message);
}

let librariesIndex = null;
let libraryData = null;
let factoryJson = null;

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
        console.warn(`⚠️ Could not load module ${lib}/${name}:`, e.message);
        return null;
    }
}

beforeAll(async () => {
    const libsIndexPath = join(LIBRARIES_DIR, '_index.json');
    try {
        librariesIndex = JSON.parse(readFileSync(libsIndexPath, 'utf-8'));
    } catch (e) {
        console.warn(`⚠️ Could not load libraries index:`, e.message);
        librariesIndex = { libraries: [] };
    }

    libraryData = {};
    for (const libName of librariesIndex.libraries || []) {
        const libIndexPath = join(LIBRARIES_DIR, libName, '_index.json');
        let libIndex;
        try {
            libIndex = JSON.parse(readFileSync(libIndexPath, 'utf-8'));
        } catch (e) {
            console.warn(`⚠️ Could not load library index for ${libName}:`, e.message);
            continue;
        }

        const definitions = {};
        for (const modEntry of libIndex.modules || []) {
            const def = await loadModuleDefinition(libName, modEntry.name);
            if (def) {
                definitions[modEntry.name] = { meta: modEntry, definition: def };
            }
        }
        libraryData[libName] = { index: libIndex, definitions };
    }

    const factoryPath = join(PATCHES_DIR, 'factory.json');
    try {
        factoryJson = JSON.parse(readFileSync(factoryPath, 'utf-8'));
    } catch (e) {
        console.warn(`⚠️ Could not load factory.json:`, e.message);
        factoryJson = null;
    }
});

describe('factory.json', () => {
    it('exists and is valid JSON', () => {
        expect(factoryJson).not.toBeNull();
    });

    it('has a files array', () => {
        const files = factoryJson?.files || factoryJson?.patches || [];
        expect(Array.isArray(files)).toBe(true);
        expect(files.length).toBeGreaterThan(0);
    });

    it('every listed file exists in public/patches/', () => {
        const files = factoryJson?.files || factoryJson?.patches || [];
        for (const entry of files) {
            const filename = typeof entry === 'string' ? entry : entry.file;
            expect(patchFiles, `factory.json lists "${filename}" but file not found`).toContain(filename);
        }
    });

    it('every patch file in public/patches/ is listed in factory.json', () => {
        const files = factoryJson?.files || factoryJson?.patches || [];
        const listed = new Set(files.map(e => typeof e === 'string' ? e : e.file));
        for (const patchFile of patchFiles) {
            expect(listed.has(patchFile), `Patch "${patchFile}" exists but is not listed in factory.json`).toBe(true);
        }
    });
});

const patchesToTest = patchFiles.length > 0 ? patchFiles : ['__no_patches__'];

describe.each(patchesToTest)('patch: %s', (patchFile) => {
    if (patchFile === '__no_patches__') {
        it.skip('no patches found in public/patches/');
        return;
    }

    let patch;

    beforeAll(() => {
        const content = readFileSync(join(PATCHES_DIR, patchFile), 'utf-8');
        patch = JSON.parse(content);
    });

    it('is valid JSON with modules and cables', () => {
        expect(patch).toBeDefined();
        expect(Array.isArray(patch.modules)).toBe(true);
        expect(Array.isArray(patch.cables)).toBe(true);
    });

    it('every module exists in its library with stable/passable status', () => {
        for (const mod of patch.modules) {
            const libName = mod.library;
            expect(libraryData[libName], `Module "${mod.name}" references unknown library "${libName}"`).toBeDefined();

            const lib = libraryData[libName];
            const modData = lib.definitions[mod.name];
            expect(modData, `Module "${mod.name}" not found in library "${libName}"`).toBeDefined();

            const status = modData.meta.status;
            expect(
                ['stable', 'passable'].includes(status),
                `Module "${mod.name}" has status "${status}" (must be stable or passable to ship)`
            ).toBe(true);
        }
    });

    it('every cable refers to existing modules', () => {
        const moduleIds = new Set(patch.modules.map(m => m.id));
        for (const cable of patch.cables) {
            expect(moduleIds.has(cable.from?.id), `Cable references unknown module id ${cable.from?.id}`).toBe(true);
            expect(moduleIds.has(cable.to?.id), `Cable references unknown module id ${cable.to?.id}`).toBe(true);
        }
    });

    it('every cable refers to valid jacks (ConnectorIndex)', () => {
        const moduleMap = new Map();
        for (const mod of patch.modules) {
            const lib = libraryData[mod.library];
            if (!lib) continue;
            const modData = lib.definitions[mod.name];
            if (!modData) continue;
            moduleMap.set(mod.id, { def: modData.definition, entry: mod });
        }

        for (const cable of patch.cables) {
            const fromMod = moduleMap.get(cable.from?.id);
            const toMod = moduleMap.get(cable.to?.id);
            if (!fromMod || !toMod) continue;

            const fromPin = cable.from?.pin;
            const fromJack = cable.from?.jack;
            if (fromPin === 'out') {
                const outputsCount = fromMod.def.outputs?.length ?? 0;
                expect(
                    typeof fromJack === 'number' && fromJack >= 0 && fromJack < outputsCount,
                    `Cable from ${fromMod.entry.name}[id=${fromMod.entry.id}] jack ${fromJack} (pin=out) — module has ${outputsCount} outputs`
                ).toBe(true);
            } else if (fromPin === 'in') {
                const inputsCount = fromMod.def.inputs?.length ?? 0;
                expect(
                    typeof fromJack === 'number' && fromJack >= 0 && fromJack < inputsCount,
                    `Cable from ${fromMod.entry.name}[id=${fromMod.entry.id}] jack ${fromJack} (pin=in) — module has ${inputsCount} inputs`
                ).toBe(true);
            }

            const toPin = cable.to?.pin;
            const toJack = cable.to?.jack;
            if (toPin === 'in') {
                const inputsCount = toMod.def.inputs?.length ?? 0;
                expect(
                    typeof toJack === 'number' && toJack >= 0 && toJack < inputsCount,
                    `Cable to ${toMod.entry.name}[id=${toMod.entry.id}] jack ${toJack} (pin=in) — module has ${inputsCount} inputs`
                ).toBe(true);
            } else if (toPin === 'out') {
                const outputsCount = toMod.def.outputs?.length ?? 0;
                expect(
                    typeof toJack === 'number' && toJack >= 0 && toJack < outputsCount,
                    `Cable to ${toMod.entry.name}[id=${toMod.entry.id}] jack ${toJack} (pin=out) — module has ${outputsCount} outputs`
                ).toBe(true);
            }
        }
    });
});