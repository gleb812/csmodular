// tests/setup/fakes.js

// Fake DOM-like components. CsoundGenerator identifies them by constructor.name.

let nextComponentId = 1000;
let nextModuleId = 1;

export class BaseComponent {
  constructor(opts = {}) {
    this.id = opts.id ?? String(nextComponentId++);
    this.parentModule = null;
  }
}

export class Panel extends BaseComponent {
  constructor(opts = {}) {
    super(opts);
    this.jsonId = opts.jsonId ?? String(nextModuleId++);
    this.components = [];
    this.layer = opts.layer ?? 'voice';
    this.typeId = opts.typeId ?? 'FakeModule';
  }
  addComponent(comp) {
    comp.parentModule = this;
    this.components.push(comp);
    return comp;
  }
}

export class Input extends BaseComponent {
  constructor(opts = {}) {
    super(opts);
    this.type = opts.type ?? 'control';
    this.bandwidth = opts.bandwidth ?? 'static';
  }
}

export class Output extends BaseComponent {
  constructor(opts = {}) {
    super(opts);
    this.type = opts.type ?? 'audio';
    this.bandwidth = opts.bandwidth ?? 'static';
  }
}

export class LED extends BaseComponent {
  constructor(opts = {}) {
    super(opts);
    this.sourceComponentId = opts.sourceComponentId ?? null;
    this.ledType = opts.ledType ?? 'rms';
  }
}

export class MiniVU extends BaseComponent {
  constructor(opts = {}) {
    super(opts);
    this.sourceComponentId = opts.sourceComponentId ?? null;
  }
}

// ⭐ Добавлен Knob для тестов сериализации
export class Knob extends BaseComponent {
  constructor(opts = {}) {
    super(opts);
    this.parameterId = opts.parameterId ?? 0;
    this._value = opts.value ?? 64;
  }
  getValue() {
    return this._value;
  }
}

// Fake cable. Matches the shape CsoundGenerator expects:
// { id, fromJack, toJack, getDisplayColor(), color }
export function makeCable({ id, fromJack, toJack, color = '#3b82f6' }) {
  return {
    id: id ?? `cable_${Math.random().toString(36).slice(2, 10)}`,
    fromJack,
    toJack,
    color,
    getDisplayColor() { return this.color; },
  };
}

// Build a minimal module definition for moduleRegistry.
// params/inputs/outputs are arrays of component IDs (as strings).
export function makeModuleDef({
  typeId = 'FakeModule',
  type = typeId,
  params = [],
  inputs = [],
  outputs = [],
  needsVoiceId = false,
  library = 'test-lib',
}) {
  return { typeId, type, params, inputs, outputs, needsVoiceId, library };
}

// Reset ID counters between tests.
export function resetFakes() {
  nextComponentId = 1000;
  nextModuleId = 1;
}