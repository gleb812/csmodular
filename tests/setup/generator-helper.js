// tests/setup/generator-helper.js
import { vi } from 'vitest';
import { CsoundGenerator } from '../../src/csound/CsoundGenerator.js';
import { resetFakes } from './fakes.js';

vi.mock('../../src/api/index.js', () => ({
  libraryStore: {
    loadUdo: vi.fn(async () => null),
  },
}));

const FAKE_LED_UDOS = {
  'led_rms.txt': `opcode led_rms, 0, kS\n    kin, sch xin\nendop`,
  'mVU_rms.txt': `opcode mVU_rms, 0, aS\n    ain, sch xin\nendop`,
};

export function createTestGenerator({ numVoices = 1 } = {}) {
  resetFakes();

  const gen = new CsoundGenerator();
  gen._numVoices = numVoices;

  gen.system = {
    components: [],
    moduleFactory: { moduleRegistry: {} },
    wavetables: new Map(),
    wavetableSize: 4096,
    csoundEngine: { audioOptions: { ksmps: 4 } },
    mappingTables: { getCount: () => 0, get: () => null },
  };

  gen._loadUdoByPathUncached = vi.fn(async (path) => {
    if (FAKE_LED_UDOS[path]) return FAKE_LED_UDOS[path];
    
    // Динамически генерируем UDO с именем, совпадающим с именем файла (без .txt)
    // Это гарантирует, что CsoundGenerator будет использовать правильное имя opcode
    const nameMatch = path.match(/\/([^/]+)\.txt$/);
    const name = nameMatch ? nameMatch[1] : 'FakeModule';
    
    return `;@ ins k\n;@ outs a\nopcode ${name}_k, 0, ka\n    kIn, aOut xin\n    aOut = a(kIn)\nendop\n`;
  });

  global.fetch = vi.fn(async () => ({
    ok: true,
    text: async () => '; fake udo',
  }));

  return gen;
}

export function registerModule(gen, def) {
  gen.system.moduleFactory.moduleRegistry[def.typeId] = def;
}

export function addModule(gen, panel, opts = {}) {
  const def = gen.system.moduleFactory.moduleRegistry[panel.typeId];
  if (!def) throw new Error(`Module ${panel.typeId} not registered`);

  gen.system.components.push(panel);

  const moduleData = {
    typeId: panel.typeId,
    instanceId: panel.jsonId,
    instanceName: opts.instanceName ?? panel.typeId,
    layer: panel.layer,
    parameters: opts.parameters ?? [],
    mode: opts.mode ?? [],
    defaultParams: opts.defaultParams ?? [],
    defaultMode: opts.defaultMode ?? [],
    inlets: def.inputs?.length ?? 0,
    outlets: def.outputs?.length ?? 0,
    isUser: false,
  };

  gen.addModule(moduleData);
  return `${moduleData.instanceName}_${moduleData.instanceId}`;
}

export function addCable(gen, cable) {
  gen.addCable(cable);
}

export function removeCable(gen, cable) {
  gen.removeCable(cable);
}