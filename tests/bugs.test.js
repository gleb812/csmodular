// tests/bugs.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import {
  Panel, Input, Output, LED, MiniVU,
  makeCable, makeModuleDef,
} from './setup/fakes.js';
import {
  createTestGenerator, registerModule, addModule, addCable, removeCable,
} from './setup/generator-helper.js';

describe('Bug A: bus drift in multi-voice', () => {
  let gen;

  beforeEach(() => {
    gen = createTestGenerator({ numVoices: 4 });
    registerModule(gen, makeModuleDef({
      typeId: 'LEV',
      params: [], inputs: [], outputs: ['10'],
    }));
    registerModule(gen, makeModuleDef({
      typeId: 'LFO2',
      params: [], inputs: [], outputs: ['20'],
    }));
    registerModule(gen, makeModuleDef({
      typeId: 'ADSR',
      params: [], inputs: ['30'], outputs: [],
    }));
  });

  it('LEV writes the same bus ADSR reads in every voice', async () => {
    const lev = new Panel({ typeId: 'LEV', layer: 'voice' });
    const levOut = new Output({ id: '10', type: 'control' });
    lev.addComponent(levOut);
    lev.addComponent(new LED({ id: '11', sourceComponentId: '10' }));

    const lfo = new Panel({ typeId: 'LFO2', layer: 'voice' });
    const lfoOut = new Output({ id: '20', type: 'control' });
    lfo.addComponent(lfoOut);
    lfo.addComponent(new LED({ id: '21', sourceComponentId: '20' }));

    const adsr = new Panel({ typeId: 'ADSR', layer: 'voice' });
    const adsrIn = new Input({ id: '30', type: 'control' });
    adsr.addComponent(adsrIn);

    addModule(gen, lev, { instanceName: 'LEV' });
    addModule(gen, lfo, { instanceName: 'LFO2' });
    addModule(gen, adsr, { instanceName: 'ADSR' });

    addCable(gen, makeCable({ fromJack: levOut, toJack: adsrIn, color: '#3b82f6' }));

    const orc = await gen.generateOrc();

    // \w* учитывает суффикс _k, который добавляет фейковый генератор UDO
    const levMatches = [...orc.matchAll(/\bLEV\w*\s+(\d+)/g)];
    const adsrMatches = [...orc.matchAll(/\bADSR\w*\s+(\d+)/g)];
    
    expect(levMatches.length, `Expected 4 LEV calls, got ${levMatches.length}\nORC snippet:\n${orc.substring(orc.indexOf('VOICE 0'), orc.indexOf('VOICE 0') + 800)}`).toBe(4);
    expect(adsrMatches.length, `Expected 4 ADSR calls, got ${adsrMatches.length}`).toBe(4);

    for (let v = 0; v < 4; v++) {
      const levBus = parseInt(levMatches[v][1]);
      const adsrBus = parseInt(adsrMatches[v][1]);
      expect(levBus, `voice ${v}: LEV bus ${levBus} != ADSR bus ${adsrBus}`).toBe(adsrBus);
    }
  });
});

describe('Bug B: FX bus leaks into voice pool', () => {
  let gen;

  beforeEach(() => {
    gen = createTestGenerator({ numVoices: 1 });
    registerModule(gen, makeModuleDef({
      typeId: 'Noise',
      params: [], inputs: [], outputs: ['10'],
    }));
    registerModule(gen, makeModuleDef({
      typeId: 'MOOG',
      params: [], inputs: ['20'], outputs: [],
    }));
  });

  it('two voice cables get different audio buses after FX cable is freed', async () => {
    const noise1 = new Panel({ typeId: 'Noise', layer: 'voice' });
    noise1.addComponent(new Output({ id: '10', type: 'audio' }));
    const moog1 = new Panel({ typeId: 'MOOG', layer: 'voice' });
    moog1.addComponent(new Input({ id: '20', type: 'audio' }));

    const noise2 = new Panel({ typeId: 'Noise', layer: 'voice' });
    noise2.addComponent(new Output({ id: '10', type: 'audio' }));
    const moog2 = new Panel({ typeId: 'MOOG', layer: 'voice' });
    moog2.addComponent(new Input({ id: '20', type: 'audio' }));

    const noiseFx = new Panel({ typeId: 'Noise', layer: 'fx' });
    noiseFx.addComponent(new Output({ id: '10', type: 'audio' }));
    const moogFx = new Panel({ typeId: 'MOOG', layer: 'fx' });
    moogFx.addComponent(new Input({ id: '20', type: 'audio' }));

    addModule(gen, noise1, { instanceName: 'Noise1' });
    addModule(gen, moog1, { instanceName: 'Moog1' });
    addModule(gen, noise2, { instanceName: 'Noise2' });
    addModule(gen, moog2, { instanceName: 'Moog2' });
    addModule(gen, noiseFx, { instanceName: 'NoiseFx' });
    addModule(gen, moogFx, { instanceName: 'MoogFx' });

    const fxCable = makeCable({ fromJack: noiseFx.components[0], toJack: moogFx.components[0], color: '#ef4444' });
    addCable(gen, fxCable);
    removeCable(gen, fxCable);

    addCable(gen, makeCable({ fromJack: noise1.components[0], toJack: moog1.components[0], color: '#ef4444' }));
    addCable(gen, makeCable({ fromJack: noise2.components[0], toJack: moog2.components[0], color: '#ef4444' }));

    const orc = await gen.generateOrc();

    // \w* учитывает суффикс _k
    const noiseMatches = [...orc.matchAll(/\bNoise\w*\s+(\d+)/g)];
    const connectedNoiseBuses = noiseMatches.map(m => parseInt(m[1])).filter(b => b > 1);
    
    expect(connectedNoiseBuses.length, `Expected 2 connected Noise calls, got ${connectedNoiseBuses.length}\nORC snippet:\n${orc.substring(orc.indexOf('VOICE 0'), orc.indexOf('VOICE 0') + 600)}`).toBe(2);
    
    const bus1 = connectedNoiseBuses[0];
    const bus2 = connectedNoiseBuses[1];
    expect(bus1, `Both connected Noise modules got the same bus ${bus1}`).not.toBe(bus2);
  });
});

describe('Bug C: converter buses leak across generateOrc() calls', () => {
  let gen;

  beforeEach(() => {
    gen = createTestGenerator({ numVoices: 4 });
    registerModule(gen, makeModuleDef({
      typeId: 'SeqCtrl',
      params: [], inputs: [], outputs: ['10'],
    }));
    registerModule(gen, makeModuleDef({
      typeId: 'VCO',
      params: [], inputs: ['20'], outputs: [],
    }));
  });

  it('zakinit audio size stays constant across 5 generateOrc() calls', async () => {
    const seq = new Panel({ typeId: 'SeqCtrl', layer: 'voice' });
    seq.addComponent(new Output({ id: '10', type: 'control' }));

    const vco = new Panel({ typeId: 'VCO', layer: 'voice' });
    vco.addComponent(new Input({ id: '20', type: 'audio' }));

    addModule(gen, seq, { instanceName: 'Seq' });
    addModule(gen, vco, { instanceName: 'VCO' });

    addCable(gen, makeCable({ fromJack: seq.components[0], toJack: vco.components[0], color: '#3b82f6' }));

    const zakinitRegex = /zakinit\s+(\d+)\s*,\s*(\d+)/;
    const sizes = [];

    for (let i = 0; i < 5; i++) {
      const orc = await gen.generateOrc();
      const m = orc.match(zakinitRegex);
      expect(m, `zakinit not found in ORC call ${i}`).not.toBeNull();
      sizes.push(parseInt(m[1]));
    }

    const first = sizes[0];
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i], `zakinit audio size changed: ${sizes.join(' → ')}`).toBe(first);
    }
  });
});