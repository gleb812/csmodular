// src/csound/BusPlanner.js

/**
 * Pure bus planning for CsoundGenerator.
 * Allocates local buses for cables, converters, and indicator taps.
 * 
 * @param {Object} options
 * @param {Array} options.modules - Array of { key, layer, inputs: [{id, rate}], outputs: [{id, rate}], indicators: [{kind, dir, jackId}] }
 * @param {Array} options.cables - Array of { id, layer, fromKey, fromJackId, toKey, toJackId, rate }
 * @param {number} options.numVoices
 * @returns {BusPlan}
 */
export function planBuses({ modules, cables, numVoices }) {
  const plan = {
    cableBus: new Map(),
    converter: new Map(),
    tap: new Map(),
    
    voiceAudioLocal: 2,
    voiceControlLocal: 2,
    fxAudioLocal: 2,
    fxControlLocal: 2,
    
    numVoices,
  };

  const allocate = (layer, rate) => {
    if (layer === 'fx') {
      if (rate === 'audio') return plan.fxAudioLocal++;
      return plan.fxControlLocal++;
    }
    if (rate === 'audio') return plan.voiceAudioLocal++;
    return plan.voiceControlLocal++;
  };

  const outputToBus = new Map();

  // 1. Plan cables (shared outputs get the same bus)
  for (const cable of cables) {
    const outKey = `${cable.fromKey}:${cable.fromJackId}`;
    if (!outputToBus.has(outKey)) {
      const localBus = allocate(cable.layer, cable.rate);
      outputToBus.set(outKey, { localBus, rate: cable.rate });
    }
    const { localBus } = outputToBus.get(outKey);
    plan.cableBus.set(cable.id, localBus);
  }

  // Index module inputs/outputs for quick lookup
  const moduleInputs = new Map();
  const moduleOutputs = new Map();
  for (const mod of modules) {
    const inMap = new Map();
    for (const inp of mod.inputs || []) {
      inMap.set(String(inp.id), inp.rate);
    }
    moduleInputs.set(mod.key, inMap);

    const outMap = new Map();
    for (const out of mod.outputs || []) {
      outMap.set(String(out.id), out.rate);
    }
    moduleOutputs.set(mod.key, outMap);
  }

  // 2. Plan converters
  for (const cable of cables) {
    const inputRate = moduleInputs.get(cable.toKey)?.get(String(cable.toJackId)) || 'control';
    const sourceRate = cable.rate;

    if (sourceRate !== inputRate) {
      const convType = sourceRate === 'control' && inputRate === 'audio' ? 'K2A' :
                       sourceRate === 'audio' && inputRate === 'control' ? 'A2K' : null;
      
      if (convType) {
        const sourceBus = plan.cableBus.get(cable.id);
        const newBus = allocate(cable.layer, inputRate);
        plan.converter.set(`${cable.id}_${cable.toJackId}`, {
          type: convType,
          sourceBus,
          bus: newBus,
        });
      }
        }
      }

  // 3. Plan indicator taps
  for (const mod of modules) {
    for (const ind of mod.indicators || []) {
      const tapKey = `${mod.key}:${ind.dir}:${ind.jackId}`;
      if (plan.tap.has(tapKey)) continue;

      if (ind.dir === 'output') {
        const outRate = moduleOutputs.get(mod.key)?.get(String(ind.jackId)) || 'audio';
        const outKey = `${mod.key}:${ind.jackId}`;
        const busInfo = outputToBus.get(outKey);
        
        let tapBus;
        if (busInfo) {
          tapBus = busInfo.localBus;
        } else {
          tapBus = allocate(mod.layer, outRate);
        }
        
        let a2kBus = null;
        if (ind.kind === 'LED' && outRate === 'audio') {
          a2kBus = allocate(mod.layer, 'control');
        }

        plan.tap.set(tapKey, { bus: tapBus, rate: outRate, a2kBus });
      } else if (ind.dir === 'input') {
        const cable = cables.find(c => c.toKey === mod.key && String(c.toJackId) === String(ind.jackId));
        if (cable) {
          const inRate = moduleInputs.get(mod.key)?.get(String(ind.jackId)) || 'control';
          const conv = plan.converter.get(`${cable.id}_${ind.jackId}`);
          const tapBus = conv ? conv.bus : plan.cableBus.get(cable.id);
          
          let a2kBus = null;
          if (ind.kind === 'LED' && inRate === 'audio') {
            a2kBus = allocate(mod.layer, 'control');
          }
          
          plan.tap.set(tapKey, { bus: tapBus, rate: inRate, a2kBus });
        }
      }
    }
  }

  // 4. Return API
  return {
    cableBus: (cableId) => {
      const bus = plan.cableBus.get(cableId);
      if (bus === undefined) throw new Error(`BusPlanner: cable ${cableId} not planned`);
      return bus;
    },
    converter: (cableId, inputId) => {
      return plan.converter.get(`${cableId}_${inputId}`) || null;
    },
    tap: (moduleKey, dir, jackId) => {
      return plan.tap.get(`${moduleKey}:${dir}:${jackId}`) || null;
    },
    absolute: (localBus, rate, voiceId, layer) => {
      if (localBus === 0 || localBus === 1) return localBus;
      const OFFSET = 2;
      const V = numVoices;
      
      const voiceAudioCount = plan.voiceAudioLocal - 2;
      const voiceControlCount = plan.voiceControlLocal - 2;
      
      if (layer === 'fx') {
        const base = rate === 'audio'
          ? OFFSET + V * voiceAudioCount
          : OFFSET + V * voiceControlCount;
        return base + (localBus - 2);
      }
      
      return rate === 'audio'
        ? OFFSET + voiceId * voiceAudioCount + (localBus - 2)
        : OFFSET + voiceId * voiceControlCount + (localBus - 2);
    },
    zakSize: () => {
      const V = numVoices;
      const voiceAudioCount = plan.voiceAudioLocal - 2;
      const voiceControlCount = plan.voiceControlLocal - 2;
      const fxAudioCount = plan.fxAudioLocal - 2;
      const fxControlCount = plan.fxControlLocal - 2;
      
      return {
        audio: 2 + V * voiceAudioCount + fxAudioCount,
        control: 2 + V * voiceControlCount + fxControlCount,
      };
    }
  };
}