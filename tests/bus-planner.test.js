// tests/bus-planner.test.js
import { describe, it, expect } from 'vitest';
import { planBuses } from '../src/csound/BusPlanner.js';

describe('BusPlanner', () => {
  it('allocates unique buses for different cables and shares for same output', () => {
    const modules = [
      { key: 'M1', layer: 'voice', inputs: [], outputs: [{ id: '1', rate: 'audio' }], indicators: [] },
      { key: 'M2', layer: 'voice', inputs: [{ id: '1', rate: 'audio' }], outputs: [], indicators: [] },
      { key: 'M3', layer: 'voice', inputs: [{ id: '1', rate: 'audio' }], outputs: [], indicators: [] },
    ];
    const cables = [
      { id: 'c1', layer: 'voice', fromKey: 'M1', fromJackId: '1', toKey: 'M2', toJackId: '1', rate: 'audio' },
      { id: 'c2', layer: 'voice', fromKey: 'M1', fromJackId: '1', toKey: 'M3', toJackId: '1', rate: 'audio' },
    ];

    const plan = planBuses({ modules, cables, numVoices: 1 });

    expect(plan.cableBus('c1')).toBe(2);
    expect(plan.cableBus('c2')).toBe(2); // Same output jack -> same bus
    expect(plan.zakSize().audio).toBe(3); // 2 (reserved) + 1 (allocated)
  });

  it('handles K2A and A2K converters independently', () => {
    const modules = [
      { key: 'M1', layer: 'voice', inputs: [], outputs: [{ id: '1', rate: 'control' }], indicators: [] },
      { key: 'M2', layer: 'voice', inputs: [{ id: '1', rate: 'audio' }], outputs: [], indicators: [] },
    ];
    const cables = [
      { id: 'c1', layer: 'voice', fromKey: 'M1', fromJackId: '1', toKey: 'M2', toJackId: '1', rate: 'control' },
    ];

    const plan = planBuses({ modules, cables, numVoices: 1 });

    expect(plan.cableBus('c1')).toBe(2); // control bus
    const conv = plan.converter('c1', '1');
    expect(conv).not.toBeNull();
    expect(conv.type).toBe('K2A');
    expect(conv.sourceBus).toBe(2);
    expect(conv.bus).toBe(2); // audio bus starts at 2 independently

    expect(plan.zakSize().audio).toBe(3);
    expect(plan.zakSize().control).toBe(3);
  });

  it('allocates tap buses for unconnected outputs with indicators', () => {
    const modules = [
      { 
        key: 'M1', 
        layer: 'voice', 
        inputs: [], 
        outputs: [{ id: '1', rate: 'audio' }], 
        indicators: [{ kind: 'LED', dir: 'output', jackId: '1' }] 
      },
    ];
    const cables = [];

    const plan = planBuses({ modules, cables, numVoices: 1 });

    const tap = plan.tap('M1', 'output', '1');
    expect(tap).not.toBeNull();
    expect(tap.bus).toBe(2); // audio tap bus
    expect(tap.a2kBus).toBe(2); // control bus for A2K
    expect(tap.rate).toBe('audio');
  });

  it('calculates absolute buses correctly for multi-voice and FX', () => {
    const modules = [
      { key: 'M1', layer: 'voice', inputs: [], outputs: [{ id: '1', rate: 'audio' }], indicators: [] },
      { key: 'M2', layer: 'fx', inputs: [], outputs: [{ id: '1', rate: 'audio' }], indicators: [] },
    ];
    const cables = [
      { id: 'c1', layer: 'voice', fromKey: 'M1', fromJackId: '1', toKey: 'M1', toJackId: '1', rate: 'audio' },
      { id: 'c2', layer: 'fx', fromKey: 'M2', fromJackId: '1', toKey: 'M2', toJackId: '1', rate: 'audio' },
    ];

    const plan = planBuses({ modules, cables, numVoices: 4 });

    // Voice 0
    expect(plan.absolute(2, 'audio', 0, 'voice')).toBe(2);
    // Voice 1 (voiceAudioCount = 1)
    expect(plan.absolute(2, 'audio', 1, 'voice')).toBe(3);
    // Voice 3
    expect(plan.absolute(2, 'audio', 3, 'voice')).toBe(5);
    // FX (base = 2 + 4 * 1 = 6)
    expect(plan.absolute(2, 'audio', 0, 'fx')).toBe(6);

    expect(plan.zakSize().audio).toBe(7); // 2 + 4*1 + 1
  });

  it('throws on unplanned cable', () => {
    const plan = planBuses({ modules: [], cables: [], numVoices: 1 });
    expect(() => plan.cableBus('nonexistent')).toThrow('not planned');
  });

  it('keeps reserved buses 0 and 1 unchanged', () => {
    const plan = planBuses({ modules: [], cables: [], numVoices: 4 });
    expect(plan.absolute(0, 'audio', 2, 'voice')).toBe(0);
    expect(plan.absolute(1, 'control', 3, 'fx')).toBe(1);
  });
});