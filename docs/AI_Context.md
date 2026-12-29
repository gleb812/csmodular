# AI Context — CsModular

Short system description for AI assistants. **Goal: 5 minutes to productive work.**

**Companion docs:**
- `ARCHITECTURE.md` — high-level overview (modules, jacks, variants, pipeline)
- `CONTRIBUTING.md` — module workflow (create, export, release, share)
- `EDITOR.md` — module editor internals
- `TROUBLESHOOTING.md` — known issues
- `TODO.md` — roadmap

## What it is

**CsModular** — modular sound synthesis on Csound. Browser + native desktop (Tauri). User builds a patch from modules, connects with cables, hears the result.

Two entries:
- **`index.html`** — main app (patch building, playback)
- **`editor.html`** — Module Editor (design custom modules)

## Storage

`src/api/index.js` → `libraryStore` (lazy proxy). **Only** module I/O. No raw `fetch` for UDOs, no manual IndexedDB.

| | Builtin | User |
|---|---|---|
| Web | `public/libraries/` (read-only) | IndexedDB (`csmodular/libraries`) |
| Tauri | `public/libraries/` (read-only) | `~/Documents/CsModular/libraries/` |

**Web: `index.html` and `editor.html` are separate tabs.** Each has its own `WebLibraryStore` with `_moduleCache`. `saveModule` in editor invalidates **only its own** cache. Main window may read a stale version — call `libraryStore.invalidateCache()` before re-reading (see *Hot-reload*).

**Library structure** (`public/libraries/<lib>/`):
- `_index.json` — `{ modules: [{ name, displayName, category, status }] }`
- `_meta.json` — `{ name, displayName, author, version, description, createdAt }` (optional)
- `modules/<Name>.js` — JS description
- `modules/<Name>.txt` — Csound UDO

`public/libraries/_index.json` — `{ libraries: ["lib1", "lib2"] }`.

**Both backends update `_index.json` on `saveModule` / `removeModule`.**

**Helpers** (exported from `libraryStore.js`):
- `parseModuleDefinition(code)` — extracts `export const XModule = {...}`
- `looksLikeHtml(text)` — Vite SPA fallback detection

## Bridge (external API)

`bridge/` — Node.js process, **separate** from main app. HTTP `POST /csp/...` + UDP OSC → WebSocket → UI. UI auto-connects to `ws://127.0.0.1:8765/ws`. If bridge is down, UI works normally.

Only sends **UI commands** — never touches `CsoundEngine` directly. Full API → `CSP_API.md`.

Both bridge transports (`csp-cmd` over WS, `POST /csp/...`) land in the **same `CommandBus`** as the terminal. Adding a new transport must reuse the registry — never re-implement the switch.

## Command terminal (CommandDock)

Right-side slide-out terminal. UI only; **all logic lives in `CommandBus`** (`src/commands/CommandBus.js`), single registry for **all** transports: OSC (`csp-cmd`), HTTP (`/csp/...` via bridge), terminal, future buttons.

- **`system.commandBus`** — instance, created in `main.js` before `oscManager.onControl` proxy.
- **`system._cmdVerbose`** (default `true`) — `verb` toggles. When `false`: no echo, no `✓`/`✗`; only data-bearing results (`help`/`lsmod`/`lsio`/`state`/`verb`) still print. Errors are silent.
- **`new`** — registered in `CommandBus` (works from OSC/HTTP immediately), but `CommandDock` intercepts for confirmation when `verbose=true` (`_pendingConfirm = 'new'`; repeat `new`/`y`/`yes` confirms, `no`/`n` cancels). `reset` is unconfirmed.
- **Short CLI names** — `play`, `stop`, `reset`, `+`/`add`, `mv`, `rm`, `lsmod`, `lsio`, `con`, `dis`/`noc`, `vol`, `bpm`, `midi`, `save`/`load`, `state`, `help`, `?`/`??`, `/`, `!`/`!!`, `@`, `get`, `set`, `%`, `live`, `note`/`n`, `ft`, `ftsize`, `ftrm`/`ftdel`, `ftcopy`, `ftmv`, `ftls`, `ftld`, `ftsa`.
  - `?`/`??` inspect module (loaded or not); `??` raw JSON. `/` find, `!`/`!!` remove, `@` focus, `get`/`set` control values, `%` MIDI map, `live` monitor.
  - `note`/`n` — internal notes (`n NOTE [DELAY [DUR [VEL [REPEAT]]]]`, `dur<0` = hold, `-NOTE` = off).
  - `ft` — wavetable (`ft N T S GEN p...`, `T` must be 0, `N=0` = auto).
- **Jack refs in CLI:** `ID:JACK` where `JACK` = `out` | `in` | `mod` | number | alias. Numbers resolve via `ConnectorIndex` first, then positional index. Bare `con 2 5` falls back to default out/in (`ConnectorIndex 0`, then first).
- **Module type resolution:** `+ NAME` is case-insensitive. If not in `moduleFactory.moduleRegistry` → `_ensureModuleLoaded` → full scan via `libraryStore.listLibraries()` + `listModules(lib)` (user libs first), loading via `moduleFactory.loadModule(lib, match)`. `norm()` = lowercase, strip `[\s_-]` — `mini-vu` / `minivu` / `MiniVU` all match.
- **`mv`/`rm`/`lsmod`/`con`/`dis` address modules by `jsonId`** (stable, in patch JSON), **not** `moduleId` (internal `"LFO_3"`). `patchManager.findCablesByModule(moduleId)` uses `moduleId` — do **not** rely on it from CLI; filter `patchManager.cables` by `parentModule.jsonId`.
- **Undo on bulk disconnect:** `removeCable(c, { force: true, silent: true })` in a loop + one `undoManager.push('Disconnect …')`. Single `removeCable` (no `silent`) pushes its own `'Delete cable'` — do not double-push.
- **`vol`:** numeric arg = linear gain (`1` = unity = 0 dB, clamp `0..2`); `-6db` (regex in `CommandDock._coerceJack`) or `-6 db` = dB. Applies via `system.bottomBar._volume` + `_pushVolumeToEngine()`; falls back to `csoundEngine.setChannel('mvol', …)` if `bottomBar` absent. No arg → `{ gain, db, ui }`.
- **`bpm N`:** delegates to `system.setBPM` (already pushes `'bpm'` channel). Throws if `getBpmSource() === 'external'`. No arg → `{ bpm, source }`.
- **Jack aliases/defaults (module side):** optional `alias: string` + `isDefault: true` on `Input`/`Output` in `components[]`. Runtime-only, **not** persisted in patch JSON. `ModuleFactory._createOneComponent` and `_mergeComponentDef` propagate them. **Legacy modules work without them** — resolver falls back to `ConnectorIndex === 0`.

## Module (JS description)

```js
{
    type: 'Zgen',            // Csound opcode name (safe identifier)
    library: 'test-lib',     // injected by ModuleFactory.loadModule — source library
    displayName: 'Zgen',     // UI only — NEVER in Csound names
    category: 'osc',         // REQUIRED — from CATEGORIES in moduleCategories.js
    status: 'stable',        // 'stable' | 'passable' | 'dev' | 'broken' (default 'dev')
    gridHeight: 3,
    params: [1, 2],          // component IDs in xin order (components[] order)
    inputs: [3],
    outputs: [4, 5],
    midiMappings: [          // optional, MIDI Learn bindings
        { componentId: '1', cc: 74, channel: 1 },
    ],
    components: [
        { componentType: 'Knob', id: '1', ... },
        { componentType: 'Output', id: '4', jackType: 'audio', bandwidth: 'dynamic' },
        { componentType: 'LED', id: '6', sourceComponentId: '4', ledType: 'rms' },
        { componentType: 'MiniVU', id: '7', sourceComponentId: '3' },
    ],
}
```

**Contracts:**
- **`params[]` order** = `components[]` order. Never sort. `formatModuleLine` reads `moduleDef.params` directly.
- **`xin` order** = `params[]` + `inputs[]` + `outputs[]`. Must match UDO.
- **`;@ strict[i] === 1`** must match `inputs[i].bandwidth === 'static'` in JS.
- **Csound names** from `type` / `jsonName` — never `displayName` / `title`.
- **`library`** injected by `ModuleFactory.loadModule` — not stored in JS.
- **`layer`** — `'voice'` (default) / `'fx'`. Cables only within same layer.
- **`category`** — required, must be in `CATEGORIES` (`src/moduleCategories.js`). `normalizeCategory` falls back to `'custom'`.
- **`midiMappings[]`** — runtime-only (`{cc, channel}`) for Knob/Slider. Lives on `BaseComponent.midiMapping`; serialized only if set.
- **ConnectorIndex** — 0-based position of a jack in `inputs[]` / `outputs[]`. Derived by `ModuleFactory._assignConnectorIndices()` on every `createModule()`. **Never persisted** in module JS. The ONLY stable jack address used by `PatchLoader.findJackByPin()`. Not to be confused with `component.id` (local) or `module.jsonId` (instance).

## Module status (DEV / BUILD)

`src/api/moduleStatusStore.js` — `getModuleStatus`, `getStatusMeta`, `IS_DEV`.

| status | Color | Meaning |
|---|---|---|
| `stable` | green `#3ecf6e` | OK, checked |
| `passable` | light green `#8fdc6e` | works, not perfect |
| `dev` | yellow `#e8c547` | under development (default) |
| `broken` | red `#e84a4a` | doesn't work |

**DEV:** `ContextMenu._createStatusDot` shows colored dot; reads `status` from `libraryStore.listModules()`.

**BUILD:** `vite.config.js` → `stableModulesOnly` plugin (`apply: 'build'`): copies `public/libraries/*` → `dist/libraries/*`, filters by `status ∈ {stable, passable}`, rewrites `_index.json` per lib and root, writes `dist/libraries/manifest.json` = `{ modules: [names] }`. Dots hidden in BUILD (`IS_DEV = false`).

## Jack types

| `type` | Color | Csound rate | Family |
|---|---|---|---|
| `audio` | red `#ef4444` | `a` | audio/control |
| `control` | blue `#3b82f6` | `k` | audio/control |
| `logic` | yellow `#fde047` | `k` | logic/logicAudio |
| `logicAudio` | orange `#f97316` | `a` | logic/logicAudio |

`logic`/`logicAudio` — both `control` in Csound. `bandwidth: 'static' | 'dynamic'` ↔ UDO `;@ strict 0|1`.

**Jack color = its own `type`** (`CABLE_COLORS[this.type]`, `BaseJack.getEffectiveColor()`). **Cable color = source jack's current type.**

Converters (`K2A` / `A2K`) inserted in `_prepareConverters()` only when **Csound rate** differs. `logic ↔ logicAudio`, `control ↔ logic`, `audio ↔ logicAudio` — **no converter**.

Helpers in `src/constants.js`: `CABLE_COLORS`, `TYPE_FAMILY`, `canTransition`, `csoundRateOf`. Full rules → `ARCHITECTURE.md` → *Jacks*.

## TextField (numeric display)

`src/components/TextField.js` — schema-driven numeric indicator. `ComponentRegistry` round-trips `referenceElementId` / `modeComponentId` / `tableByMode` / `tableName` / `format`.

- `targetId` (live; JSON: `referenceElementId`) — Controller (`Knob`/`Slider`/`Button*` ID)
- `modeComponentId` — Mode switch (`Button*`); index selects table
- `tableByMode` — string[] (mode → table); `tableName` — single table; `format` — `'number' | 'integer'`
- **Priority:** `tableByMode[mode]` → `tableName` → raw value. Missing `modeComponent` → `tableByMode[0]` + `console.warn`.
- Tables from `/tables/<name>.json` (flat array), cache `_tableCache`.

**Editor:** `PropertiesPanel` — `optionsFrom: 'parametricComponents'`, `mapping-multi-select` (order = selection order), `mapping-select`.

## Wavetables

Up to 128 user tables, numbers `1000..1127`, stored **in the patch**. `system.wavetables: Map<num, {gen, params, size}>`, `system.wavetableSize` (default 4096).

**ORC:** `giWt<N> ftgen N, 0, size, gen, params...`. Unused slots get defaults — `1000` = sine, `1001..1127` = empty `GEN2 0 0` — so `oscil3`/`ftlen`/`ftexists` never see a missing table. **Mapping tables start at `2000`** (no collision).

**Terminal:** `ft N T S GEN p...` (`T` must be 0; `N=0` = auto), `ftsize N`, `ftrm`/`ftdel N` (no shift), `ftcopy A B`, `ftmv A B`, `ftls`, `ftld`, `ftsa` (JSON `{ftsize, tables[]}`).

## Patch model
`src/patch/Patch.js` — single owner of patch state (modules, cables, stickers, wavetables). All mutations go through `patch.transaction(label, fn)`, which emits exactly one `onChange({ kinds, label })` event at the end.

Subscribers react instead of each caller notifying them:
- **Renderer** — invalidates affected layers (`voice` / `fx` / `cables` / `stickers`).
- **CsoundEngine** — schedules one debounced recompile, only if running, and only for sound-affecting changes (`module` / `cable` / `wavetable`). Moving a module or sticker does NOT recompile.
- **UndoManager** — records one step per transaction. Snapshot is taken **before** the mutation, so the first undo correctly reverts the action.
- **Minimap** — marks itself dirty on structural changes.

Rules:
- Parameter changes (knobs, sliders) go directly to Csound channels. They must NEVER cause a recompile.
- `patch.transaction('Load patch', async () => { ... })` wraps the entire patch load — one recompile, one undo step.
- `patch.addModule(...)`, `patch.removeModule(id)`, `patch.addCable(...)`, `patch.removeCable(id)` are the only mutation entry points.
- Nested transactions are flattened into the outer one.
- Empty transactions (no mutations) do NOT emit `onChange`.

## Data flow

### ORC generation — `CsoundGenerator.generateOrc()`
1. `_prepareConverters()` — K2A / A2K before receiving module
2. `_collectMappingFtgens()` — ftgen for `;@ map` tables (numbers from `2000`)
3. `_collectWtFtgens()` — user wavetables
4. `_generateWtDefaults()` — defaults for unused `1000..1127`
5. UDO section (from `includes`, sorted)
6. **Voice block** — `N = _numVoices`, `instr 100 .. 100+N-1`, each calls `formatModuleLine(m, v)` with `v = voiceId`
7. `instr 2` (fx) — global, no polyphony
8. `instr 5` — global output (mvol, BPM, `outs`); `instr 6` — voice launcher; `instr 4` — offline render

### Create module
1. `ModuleFactory.createModule(type, gridX, gridY, layer)` → `Panel`
2. `_assignConnectorIndices(panel, definition)` — `ConnectorIndex` by position in `inputs[]`/`outputs[]`
3. `CsoundGenerator.addModule(...)`
4. `recomputeVariantUI()` — apply default variant, recompile

### Add cable
1. `PatchManager.addCable(from, to)` → `Cable` (`typeColor` = source jack color)
2. `CsoundGenerator.addCable(cable)` → assigns bus
3. `recomputeVariantUI()` (async) → recompile

### Bus allocation — `src/csound/BusPlanner.js`
Replaced incremental allocation with a pure, deterministic planner run once per `generateOrc()`.
- `planBuses({ modules, cables, numVoices })` returns a `BusPlan`.
- Four independent ranges: voice audio, voice control, FX audio, FX control (each starts at local bus 2).
- `plan.cableBus(cableId)`, `plan.converter(cableId, inputId)`, `plan.tap(moduleKey, dir, jackId)`.
- `plan.absolute(localBus, rate, voiceId, layer)` converts local to absolute zak bus.
- `plan.zakSize()` returns `{ audio, control }` for `zakinit`.
- `formatModuleLine` reads buses strictly from `this._currentPlan`. Unplanned lookups throw an error.
- `gaL` / `gaR` / `gaFX1` / `gaFX2` are global — NOT zak buses.
- Scope tables store only `cableId` and `tableNum`; bus/rate are looked up from the plan during generation.

### Scope

`_generateScopeCode()` uses bus numbers **without** voice shift — only `voice 0` (`v === 0`); `v > 0` gets `; scope: voice 0 only`.

### Module `needsVoiceId`

If `moduleDef.needsVoiceId === true`, `formatModuleLine` appends `voiceId` as the **last** argument. UDO must have a trailing `i`-rate input (`opcode Foo, 0, kkki` → `iVoiceId xin`). Editor: `PropertiesPanel` module tab has `Needs Voice ID` checkbox → `saveService.generateJsCode` writes `needsVoiceId: true` (via `${m.needsVoiceId ? 'needsVoiceId: true,' : ''}` — **not** `...(moduleData...)`, breaks `parseModuleDefinition`). `CodeViewerWindow.generateCsoundCode` appends `i` to `paramStr` and `iVoiceId` to `xinParams`.

### BPM (internal / external)
- **State:** `ModularSystem._bpm` (20..300), `_bpmSource` (`internal` | `external`).
- **Internal:** `BottomBar` drag → `setBPM()` → `csoundEngine.setChannel('bpm', v)`.
- **External:** MIDI Clock (`0xF8`, 24 ppqn) → `MidiManager._handleMidiClockTick()` → `getMidiClockBpm()` → `_applyExternalBpm()` → `setChannel('bpm', v)`.
- **Csound side:** `gkBPM init 120` + `instr 5` polls `chnget "bpm"` every k-cycle. `i5` scheduled from `generateSco()`. After `init()`/`recompile()` — `await setChannel('bpm', getBPM())`.
- **UI:** `SevenSegmentDisplay` (canvas). EXT → `EXT` (no drag). No clock → `---`.

### MIDI Learn (Knob / Slider)
1. Right-click Knob/Slider → `ComponentContextMenu` → «🎹 MIDI Learn».
2. `MidiManager.startLearn(component, onDone)` — waits for next `0xB0` (CC), intercepts it, returns `{ cc, channel }`.
3. Mapping on **`BaseComponent.midiMapping`** (`{cc, channel}` | `null`). `Knob`/`Slider` override `applyMidiValue(0..127)`.
4. Incoming CC → `main._handleMidiCC(cc, val, ch)` → matching components → `applyMidiValue()` → `setValue()` (Csound + redraw via `_voiceDirty`/`_fxDirty`).
5. Persisted in patch as `module.midiMappings[]`; restored in `PatchLoader.configureModule`.

### UDO loading — `_loadUdoByPath()`
- `library/<lib>/<Name>.txt` → `libraryStore.loadUdo(lib, name)`
- `<id>.txt`, `led_rms.txt`, `mVU_rms.txt` → `fetch('/csound/modules/<path>')` with HTML-fallback detection

**Never** raw `fetch('/csound/modules/user/...')` — Vite SPA-fallback returns `index.html`. **Tauri:** user UDOs in `<lib>/modules/<Name>.txt`, not `csound/modules/`.

### Recompile
`reset()` + `setOption('-odac')` + `setOption('-m0')` + `compileOrc` + `readScore` + `start`. Score via `generateSco()` (BPM `i5`, voice launcher `i6`). After: `_resyncAllControls()` pushes UI values back. Voice config change (`numVoices`, `mode`) → full `stop()` + `init()`, not `recompile`. `CsoundGenerator.reset()` clears `modules`, `includes`, cables; base UDOs (`led_rms.txt`, `mVU_rms.txt`) must be re-added after `includes.clear()`.

**Trigger policy:** Only the `Patch.onChange` subscriber in `ModularSystem` calls `_recompileDebounced()` for patch edits. Changes to settings (theme, voice config) or module code may still request recompile explicitly. Adding a module, deleting a module with several cables, and loading a patch each cause exactly one recompile.

### Hot-reload (main app, user only)
`BottomBar ⟳` → `ModularSystem.reloadUserModules()`:
1. `libraryStore.invalidateCache()` — ⭐ mandatory (Web: separate tabs/caches).
2. `moduleFactory.loadModule(lib, type)` for each user module in patch.
3. `moduleFactory.refreshPanel(panel, newDef)` — in-place: existing (`id` + `componentType`) → `_mergeComponentDef` (updates description, **preserves** `value`/`isActive`/`selectedIndex`/`currentIndex`/`connected`/`cables`/`csoundChannel`/non-empty `csoundName`); new → `_createOneComponent`; removed → `removed[]` (cables removed here).
4. `csoundGen.removeModule` + `addModule` — updates `inlets`/`outlets`/`defaultParams`. Bus'ы существующих кабелей (`_cableBusMap`, привязаны к `cable.id`) **не трогаются**.
5. `csoundGen._variantsCache` — reset keys `*/<type>.txt`.
6. `recomputeVariantUI()` — itself triggers recompile; no explicit `_recompileDebounced` (double ORC otherwise).

**Limitations:** `csoundName` not overwritten from txt if already set; removed jack → its cables removed, new jack does not restore cables; **user modules only**; no auto hot-reload (only button; `BroadcastChannel` — in `TODO.md`).

**⚠️ `ModuleFactory.loadModule`:** collision condition must be `prev.library && prev.library !== lib` (not `prev.library !== lib`) — otherwise `undefined` library skips reload.

The entire hot-reload is wrapped in `patch.transaction('Reload user modules', async () => { ... })` so it produces one recompile and one undo step, regardless of how many modules are reloaded.

## Jack addressing (cables in patch JSON)

Cable endpoint: `{ module, id, jack, pin }` — `module` = type name, `id` = `module.jsonId`, `jack` = `jack.ConnectorIndex`, `pin` = `in` | `out`. `PatchLoader._sortedJacks()` sorts by `ConnectorIndex` (fallback `id`). `findJackByPin(module, jack, pin)` → `_sortedJacks(module, pin)[jack]`.

## Oscilloscope

Right-click jack → **📊 Send to Scope** → `addScopeTable(cable)` → `_recompileDebounced()` → `registerScopeTable` → polls `tableCopyOut` every 33 ms → `ScopeWindow`. **Not persisted.** Removed with cable.

## Indicators (LED / MiniVU)

LED — on/off (`ledType: 'rms'`). MiniVU — 3-zone vertical VU, `thresholdGreen` / `thresholdYellow` in 0..1. LCD theme — single accent fill.

**Binding:** `sourceComponentId` → any Input/Output of same module. Missing → disabled (`console.warn`).

| Indicator on | Bus source | No cable |
|---|---|---|
| Output | `outletBuses[i]` | tap-bus allocated automatically |
| Input | `inletBuses[i]` (conv.bus if converter) | skipped |

LED reads **control** — audio tap gets `A2K`. MiniVU reads **audio** — control tap skipped + warn.

Channels: `led_<instanceName>_<instanceId>_<ledId>`, `mvu_<instanceName>_<instanceId>_<compId>`. Polled every 50 ms. UDOs `led_rms.txt` / `miniVU.txt` added to `includes` in `CsoundGenerator` constructor.

## Grid system

World **infinite**. `Grid` class (`src/grid/Grid.js`) as `system.grid`.

Constants (`src/constants.js`): `PANEL_WIDTH = 260`, `BASE_STEP_X = 20`, `BASE_STEP_Y = 15`, `PANEL_GRID_WIDTH = 13`, `MAX_SANE_DISTANCE_GRID = 80`.

**Position:** `gridX/gridY` integers in base cells. `gridWidth = 13`, `gridHeight` from def. **Multipliers** (`theme.settings.grid.multX/multY`) affect snap and crosses only — **existing modules do not move**. **Snap:** `grid.snapToGrid(worldX, worldY)` → multiples of `multX/multY`. **findFreeSpace:** `LayerManager.findFreeSpace(layer, w, h, startX, startY, stepX, stepY)` — only at multiples of step.

### Soft limit (`MAX_SANE_DISTANCE_GRID = 80`)

`LayerManager.checkSaneDistance(...)` — Chebyshev between rects. `Panel.handlePanelDrag` blocks if `!sane.ok` (throttle 600 ms); `main.addNewModuleAtPosition` uses `findFreeSpace` near `sane.nearest`. **Outliers** — beyond limit from bbox median; shown **only** in minimap as arrows (8 octants), not on canvas.

### Minimap (`src/ui/Minimap.js`)

Figma-style, right-top, toggle `M` / `ь` or `Mp` in `BottomBar`. Hidden by default. Own `<canvas id="csmodular-minimap">`, `z-index: 13000`, drawn every frame from `main.js animate()`. Bounds = modules within `MAX_SANE_DISTANCE_GRID` from median + 20% padding (viewport **not** included). Click module/arrow → jump; drag → pan. **`isOutputModule(m)`** (`src/utils/spatial.js`) — has `Output` and **no** `Input` (`LevConv` → false; `Out2`/`Out4`/`Device` → true).

## Module categories

`src/moduleCategories.js` — single source of truth. `CATEGORIES`, `isValidCategory(c)`.

`getModuleCategoryColor(module)` (`src/constants.js`) priority: (1) `module.category` if valid → `MODULE_CATEGORY_COLORS[category]`; (2) `MODULE_GROUP_OF[jsonName || type || title]` → `GROUP_TO_CATEGORY` (legacy); (3) `module.isUser` → `custom`; (4) `unknown` (#64748b).

Colors: `osc`, `noise`, `sample`, `lfo`, `env`, `filter`, `fx`, `dynamics`, `mixer`, `switch`, `logic`, `math`, `util`, `io`, `midi`, `control`, `custom`, `unknown`.

### ContextMenu (`Space`)

Two-pane: library/category tree left, module list + global filter chips right. `refreshLibraryGroups()` builds `libraryGroups = { lib: { source, modules, byCategory } }`; re-read on every `show()`.

- Root — library (`👤` user / `📦` builtin), count on right. Categories **hidden by default** (`display: none`), expanded by clicking root. **No colored dots** on categories — text + count. `hover` → `#252525`; `click` → `#2a2a2a` + `border-left: 2px solid #0af` (single, `_activeTreeEl`).
- Hover root → `showModulesForGroup(lib)`; hover category → `showModulesForCategory(lib, cat)`.
- Chips: `All` + categories present. `_applyGlobalCategoryFilter(cat)`; `_syncCategoryChips(cat)`.
- **Removed (do not reintroduce):** `createPatchSection`, `createCompactPatchSection`, `handlePatchAction`, `openModuleEditor` (now `BottomBar._openEditor`). Patch actions (`Load/Save/New/CSD/Sticker/Editor`) — **only** through BottomBar.
- **Search (`searchAllModules`):** matches name and `displayName` across all libraries, results carry a library badge.

## Splash / Start patch

`Splash` (`src/ui/Splash.js`) — one modal, two modes via `_open({ mode })`:

| Mode | Trigger | Progress bar | `_readyForClose` |
|---|---|---|---|
| `startup` | `maybeShowOnStartup()` (once per session) | ✅ | `false` → waits `setReadyToClose(true)` |
| `about` | `openAbout()` (`?` in `BottomBar`) | ❌ | `true` immediately |

**Startup flow (main.js):** `const splashClosed = splash.maybeShowOnStartup();` (do not await); if `getStartPatchPref() === 'open'` — `patchLoader.loadBuiltinPatch('startup', { onProgress })`; `onProgress(pct, label)` → `splash.setProgress(0.05 + pct * 0.9, label)`; `splash.setReadyToClose(true)`; `await splashClosed;`.

**Close:** click on card (not checkbox!) / Escape. `Enter`/`Tab`/`Space` blocked in `_onKeyDown`. Checkbox `click` → `stopPropagation`. `getStartPatchPref()` / `setStartPatchPref()` (`localStorage csmodular:startPatch-pref`, default `'open'`).

`loadPatch(patchData, opts)` accepts `opts.onProgress(pct, label)`, ticks after each module + intermediate (`'Connecting cables…'` / `'Loading stickers…'` / `'Applying variants…'` / `'Ready'`). ⭐ **Every `loadPatch` call must forward `opts`**.

## MIDI & Polyphony

**Chain:** Web MIDI API → `MidiManager.onMessage` → `VoiceAllocator.handleMidiMessage(evt)` → `csoundEngine.setChannel('pch_X' / 'gate_X' / 'vel_X', ...)`.

**No `instr 3` / `gkNote` / `gkGate`** — removed. `CsoundEngine.midiMessage()` is legacy/no-op; do not reintroduce.

`MidiManager` (`src/midi/MidiManager.js`): `init()` (from click only), `dispose()`, `onStateChange`, `onMessage`, `getInfo`, `getHistory` (last 50). States: `idle | requesting | ready | denied | unsupported`. **Clock / Learn:** `_handleMidiClockTick()` (`0xF8`, avg over 48 ticks → BPM), `startLearn(comp, onDone)` / `cancelLearn()`. `0xF8` and learn-CC are **consumed before** `onMessage` (notes still pass). **Enable:** click **`MI`** in BottomBar (gesture requirement). State in SysInfo popup (`i`). **Requirements:** secure context; Chrome/Edge/Firefox; Linux via ALSA; Tauri — macOS WKWebView has no Web MIDI.

### NoteScheduler (`src/midi/NoteScheduler.js`)

Internal notes from terminal — **same `VoiceAllocator` path** as incoming MIDI, works without any MIDI device. Routed **only** to `VoiceAllocator.handleMidiMessage()`; `CsoundEngine.midiMessage` is legacy — do not call. State: `system.noteScheduler`, created in `main.js` next to `midiManager`.

Command `n` / `note`: `n NOTE [DELAY [DUR [VEL [REPEAT]]]]` — defaults `64 0 1 127`. `dur < 0` → hold (no note off; `repeat` ignored). Negative note (`n -64`) → note off (+ stop its rhythm). `REPEAT > 0` → rhythmic (`every` = interval between starts; `delay` once before first cycle). `n` with no args → `n 64 0 1 127`. MIDI numbers only (no note names).

### VoiceAllocator (`src/midi/VoiceAllocator.js`)

Holds `voices[]` (`{ id, note, startedAt, active }`), `numVoices` (1..8), `mode` (`'poly' | 'unison'`). API: `handleMidiMessage(evt)`, `noteOn/noteOff`, `getVoices()`, `setNumVoices(n)`, `setMode(m)`, `onChange(cb)`. **Poly:** note-on → retrigger existing / free voice / **steal oldest** (`startedAt` min) → `{ type:'on', voiceId, note, vel }` → `setChannel('pch_X', note)`, `('vel_X', vel/127)`, `('gate_X', 1)`. Note-off → `gate_X = 0`. **Unison:** all voices on same note. **Steal:** `gate_X=0` (old) then `gate_X=1` (new) — no fade-out yet.

### Csound side — receivers

Each `instr 100+v` (`v = 0..N-1`) contains a receiver:
```SchanPitch sprintf "pch_%d", ivId
SchanGate sprintf "gate_%d", ivId
SchanVel sprintf "vel_%d", ivId
kPitch chnget SchanPitch
kGate chnget SchanGate
kVel chnget SchanVel
```
`ivId = ${v}` is a **literal** in generated ORC (not `p4` — `p4` does not work inside UDOs).

### VoiceSettingsPanel (`src/ui/VoiceSettingsPanel.js`)

`Vc` button in BottomBar → panel with `<select>` (1..8) + mode `Poly`/`Unison` + Apply/Close. `localStorage 'csmodular:voices'` = `{ numVoices, mode }`. On Apply → `system.setVoiceConfig({ numVoices, mode })` → `stop()` + `init()` (zakinit must be rebuilt).

## Main classes

| Class | File | Role |
|---|---|---|
| `ModularSystem` | `main.js` | Coordinator (canvas, layers, animation, grid, minimap, reloadUserModules) |
| `ModuleFactory` | `src/ModuleFactory.js` | `loadModule(lib, name)`, `createModule(type, ...)` |
| `PatchManager` | `src/PatchManager.js` | Cables, jack coloring |
| `PatchLoader` | `src/PatchLoader.js` | Load/save patches, `loadBuiltinPatch(name)` |
| `LayerManager` | `src/managers/LayerManager.js` | Voice/fx arrays, collisions, `findFreeSpace`, `checkSaneDistance` |
| `Grid` | `src/grid/Grid.js` | Step, snap, crosses |
| `EventManager` | `src/managers/EventManager.js` | Mouse events, pan, zoom |
| `UIManager` | `src/managers/UIManager.js` | Left control panel |
| `BottomBar` | `src/ui/BottomBar.js` | Transport: BPM/MIDI/OSC, run, zoom, volume, `Sa` (long-press → Save menu). Slide-panel: `Mp`, `De`, `Se`, `Sh`, `⟳`, `St`, `?`, `i`, `Vc`, `Ed`, `#`. Right dock = `[slide-panel][>][fader]` |
| `Minimap` | `src/ui/Minimap.js` | World overview |
| `Splash` | `src/ui/Splash.js` | Splash / About (session-once) |
| `DesignSettingsPanel` | `src/ui/DesignSettingsPanel.js` | Theme editor (`D`) |
| `CsoundGenerator` | `src/csound/CsoundGenerator.js` | ORC assembly |
| `CsoundEngine` | `src/csound/CsoundEngine.js` | Csound instance, LED/scope polling |
| `MappingTables` | `src/csound/MappingTables.js` | `value_maps.json` |
| `Input`, `Output` | `src/components/Input.js`, `Output.js` | Jacks |
| `LED`, `MiniVU` | `src/components/*.js` | Indicators |
| `TextField` | `src/components/TextField.js` | Numeric display with table mapping |
| `Cable` | `src/Cable.js` | `typeColor` = source jack color |
| `libraryStore` | `src/api/libraryStore.js` | Module libraries |
| `moduleStatusStore` | `src/api/moduleStatusStore.js` | Status + colors + `IS_DEV` |
| `moduleCategories` | `src/moduleCategories.js` | Categories |
| `spatial` | `src/utils/spatial.js` | `median`, `bboxNearModules`, `groupByOctant`, `isOutputModule` |
| `Theme`, `themeStore`, `currentTheme` | `src/theme/*.js` | Classic / LCD |
| `MidiManager` | `src/midi/MidiManager.js` | Web MIDI API receiver, clock, learn |
| `NoteScheduler` | `src/midi/NoteScheduler.js` | Internal notes → `VoiceAllocator` (one-shot, hold, rhythm) |
| `VoiceAllocator` | `src/midi/VoiceAllocator.js` | Poly/unison allocation → `pch_X`/`gate_X`/`vel_X` |
| `VoiceIndicator` | `src/ui/VoiceIndicator.js` | 8 debug dots (bottom-left) |
| `VoiceSettingsPanel` | `src/ui/VoiceSettingsPanel.js` | `Vc` popup: voices 1..8, Poly/Unison |
| `ComponentContextMenu` | `src/ui/ComponentContextMenu.js` | Knob/Slider menu (MIDI Learn) |
| `SevenSegmentDisplay` | `src/ui/SevenSegmentDisplay.js` | Canvas 7-seg display (BPM / EXT) |
| `CommandBus` | `src/commands/CommandBus.js` | Single command registry: OSC / HTTP / terminal |
| `CommandDock` | `src/ui/CommandDock.js` | Right slide-out terminal (UI only, delegates to `CommandBus`) |

## Module Editor

Separate entry: `editor.html` → `editor/editor.js` → `EditorApp`. Fixed dock: Canvas / Code / Properties / Terminal. Splitters, 3 presets (`Default`, `Code`, `Canvas`), sizes in `localStorage` (`csmodular:editor-layout`).

| Class | File | Role |
|---|---|---|
| `EditorApp` | `editor/EditorApp.js` | Controller |
| `EditorPanel` | `editor/EditorPanel.js` | Module panel on canvas |
| `ComponentRegistry` | `editor/ComponentRegistry.js` | Single source of truth |
| `CodeViewerWindow` | `editor/CodeViewerWindow.js` | Csound editor (protected structure) |
| `saveService` | `editor/saveService.js` | Unified save (Toolbar + Terminal) |
| `DockLayout` | `editor/ui/DockLayout.js` | Split-pane + presets |
| `Toolbar` | `editor/ui/Toolbar.js` | New / Load / Save / Export / Import |
| `PropertiesPanel` | `editor/ui/PropertiesPanel.js` | Module/Component tabs |
| `TerminalPanel` | `editor/ui/TerminalPanel.js` | Command terminal |
| `Toast` | `editor/ui/Toast.js` | Notifications |
| `ContextMenu` | `editor/ui/ContextMenu.js` | Generic context menu |
| `ModuleContextMenu` | `editor/ui/ModuleContextMenu.js` | Editor menu builder |
| Patch | src/patch/Patch.js | Centralized patch state (modules, cables, stickers, wavetables). Emits `onChange` after each transaction. |
| PatchSerializer | src/patch/PatchSerializer.js | Pure serializer: state → patch JSON. No DOM, no dialogs. |
| Renderer | src/render/Renderer.js | Owns four canvases, animation loop, redraw flags, profiler. |

Legacy `ModulePropertiesWindow` / `ComponentPropertiesWindow` — headless, DOM detached. Only `_showMappingBrowser()` still used. `EditorApp.uiManager` is a stub — `{ showNotification, updateZoomInfo }` from `ui/Toast.js`.

### ComponentRegistry

```js
Knob: {
    label: 'Knob',
    category: 'controls',    // controls | display | jacks | graphics
    paletteSize: { width: 24, height: 24 },
    autoSize: false,         // true for TextLabel
    noCollision: false,      // true for TextLabel
    isParametric: true,      // goes into params[]
    isJack: false,           // or 'in' / 'out'
    create(opts), serialize(comp), deserialize(data, ctx), csoundPorts(comp),
}
```

**Adding a component type = one entry.** Helpers: `serializeComponents`, `deserializeComponents`, `collectParamIds`, `collectPorts`, `getCsoundPorts`, `getByCategory`, `createComponent`, `isParametric`, `getJackDir`, `getTypeOf`, `hasCollisions`.

**Round-trip must preserve:** `mappingTable` (Knob/Slider), `sourceComponentId` (LED/MiniVU), `jackType` + `bandwidth` (Input/Output), `referenceElementId` + `modeComponentId` + `tableByMode` + `tableName` + `format` (TextField), `width` + `height` (all except `autoSize`).

**Knob/Slider size:** `Knob` — `sizeParam` select `small|medium|big` → `SIZE_VALUES` 16/24/36, `afterChange` updates `actualSize`/`width`/`height`. `Slider` — schema `number` fields `width`, `height`, `value` (Default Value, clamped to `[min, max]`). Defaults: `Slider` constructor `10×60`, `max=127`, `value=64`; `Knob` default `size='medium'`, `value=64`.

### Properties panel

- **Module** — name, height, color, category, status
- **Component** — schema-driven from `static getPropertySchema()`

Field types: `text`, `number`, `list`, `checkbox`, `select` (`options`/`optionsFrom`), `mapping-select`, `mapping-multi-select`, `size`. `afterChange(comp, value)` — post-update logic.

**`optionsFrom`:** `'ioComponents'` (Input/Output of module), `'parametricComponents'` (Knob/Slider/Button*/PartSelector except current `TextField`).

### Terminal

Commands: `add`, `del`, `mv`, `set`, `map`, `align`, `distr`, `grid`, `new`, `save`, `load`, `rm`, `lsmod`, `stats`, `help`, `clear`, `ls`, `name`. **⚠️ `rm` ≠ `del`** — `del`/`delete` = components, `rm`/`remove` = user modules; `rm` must NOT be aliased in `_cmdDel`. Full reference → `EDITOR.md`.

### Code Viewer — protected structure

Header 🔒 — `;@ map`, `opcode`, `xin`, mapping lines. Body (editable) — user DSP. Footer 🔒 — `zar`/`zkr`/`init`, `zaw`/`zkw`, `endop`.

- Regenerated from model on any change; body preserved.
- Cursor can't enter protected lines (`_clampCursorToEditable`); structural keywords blocked in body (`beforeinput`, `onEditorInput`).
- **`updateCode()` preserves body. `syncFromModule()` (⟳) resets everything.**
- **`restoreModuleFromData` → `_rebuildStructure()` + `_rebuildStructureFromCurrent()`, NOT `syncFromModule()`.**

### Save / Load

**All saves go through `saveService.saveModule(app, { lib, name })`.** `generateJsCode()` lives only in `saveService.js`.

`saveModule` steps: `sanitizeName` → `createLibrary` if needed → collect `moduleData` via `ComponentRegistry` → `generateJsCode()` → `dspCode` from `codeViewerWindow.getCode()` → `libraryStore.saveModule(...)` → sync `app.module.title`/`status`/`_sourceLibrary`.

**Round-trip preserves:** `mappingTable`, multi-position labels, default index/state, `TextLabel` text/fontSize, DSP body, `category`, `status`. `library` is **not** stored in JS.

### Editor rules (unique to editor)

1. **`params[]` order = `components[]` order** — never sort.
2. **Highlight = single regex pass** — no `.replace()` chains.
3. **`DockLayout` is the only place for panel positioning.** Panels expose `this.element`, no `position: fixed`, no `document.body.appendChild`.
4. **`updateCode()` preserves body.** Never call `syncFromModule()` from `updateCode()`.
5. **`syncFromModule()` resets everything.** Only from user's ⟳ / `New`. **Never** after `restoreModuleFromData()`.
6. **`_cmdNew` / `Toolbar._onNew` must reset `_userCsoundCode`** and rebuild code panel (`clearModule({ title, resetColor })`).
7. **`mappingTable` on `Knob`/`Slider` — in both `serialize` and `deserialize`.**
8. **`autoSize: true`** (TextLabel) — `EditorPanel`, `ModuleContextMenu`, `TerminalPanel` must **not** overwrite `width`/`height` after `createComponent`.
9. **`noCollision: true`** (TextLabel) — not checked, not an obstacle (`EditorApp._hasCollision`, `TerminalPanel._collides`).
10. **`ComponentRegistry` is single source of truth.** No manual `if (comp.constructor.name === ...)` outside.

## Theme system

`src/theme/`: `defaults.js` (`DEFAULT_THEME`, `LCD_COLOR_PRESETS`, `BACKGROUND_PRESETS`), `themeStore.js` (localStorage), `Theme.js` (getters: `isLcd`, `getAccentColor`, `applyGlow`, `lineWidth`, `getCableWidth`, `getJackStyle`, `getGridStyle`, ...), `currentTheme.js` (singleton + `window.__theme__`).

Presets: **lcd** (public, default) / **classic** (dev only, `__APP_IS_DEV__`). `DEFAULT_THEME.preset = 'lcd'`. `themeStore.load()` falls back `classic → lcd` in build. `DesignSettingsPanel` hides preset switcher when only one is available.

**All `draw()` use `getCurrentTheme()`.** Jack colors in Classic = `CABLE_COLORS[type]` (never from theme). MiniVU LCD = single accent fill.

## Tauri

- `src-tauri/tauri.conf.json` — `frontendDist: "../dist"`, **no `version`** (Tauri reads `Cargo.toml`)
- `src-tauri/Cargo.toml` — **`version`** (single source for Tauri)
- `src-tauri/capabilities/default.json` — `windows` must include ALL labels needing fs (`["main", "editor"]`)
- `src-tauri/src/lib.rs` — plugins (`tauri_plugin_fs`, `tauri_plugin_dialog`)

## Vite

- `server.port: 3000`; `server.middleware` — `/editor` → `/editor/editor.html`
- `resolve.alias` — `@` → `src`, `@editor` → `editor`
- `build.rollupOptions.input` — `main` + `editor`
- **`plugins: [stableModulesOnly()]`** — build filter (see *Module status*)
- **`public/_redirects`** → `/editor /editor/editor.html 200` (Cloudflare Pages; mirrors dev middleware). `rollupOptions.input` must include `editor`.

## Keyboard shortcuts

**Main:** `Space` (menu) / `Space+drag` (pan) / `Ctrl+wheel` (zoom) / `D` or `В` (Design) / `M` or `Ь` (minimap) / `Delete` / `Escape` / right-click / `Ctrl+\`` (terminal).

**Editor:** `Ctrl+wheel` / `+` / `-` (zoom) / `0` (reset) / `Escape` / `Delete` / right-click / `Ctrl+S` (code) / `↑`/`↓` (terminal) / `Tab` (4 spaces).

## Development rules

Grouped by area. Full list → `ARCHITECTURE.md` → *Development rules (short)*.

**Csound / ORC**
1. **No `chnset`/`chnget` inside UDO** — parameters via `xin`, indicators via `led_rms`/`mVU_rms` called after module in `instr 100+v` / `instr 2`.
2. **Csound names always from `type`/`jsonName`** — never `displayName`/`title`.
3. **`phasor` frequency = `(sr / ksmps) / bufferSize`**, not `1/bufferSize`.
4. **`tablew` with normalized index needs `ixmode=1`.**
5. **No `p4` inside UDO** — `p4` is `0` in opcodes. Pass `voiceId` as trailing `i`-argument (`needsVoiceId: true` → `formatModuleLine` appends it).
6. Polyphony bus shift via `plan.absolute(localBus, type, voiceId, layer)` — every bus number in `formatModuleLine` goes through it. `gaL`/`gaR` are global — do NOT shift.
7. `zakinit` sizes are calculated by `plan.zakSize()` based on `_numVoices`. Changing `_numVoices` requires `stop()` + `init()`.
8. **Scope only for `voice 0`** — `v > 0` gets `; scope: voice 0 only`.
9. **BPM channel is literal `"bpm"`** — `setChannel('bpm', v)` ↔ `chnget "bpm"` in `instr 5`. `instr 5` scheduled via `generateSco()` — never hardcode `sco` in `CsoundEngine`.
10. **`CsoundEngine` score via `generateSco()`** — `i6` (voice launcher) reads `_numVoices` from `CsoundGenerator`.
11. **`-m0` suppress `T/TT/M`** — `setOption('-m0')` after `-d` in `init()` and `recompile()`.
12. **`CsoundGenerator.reset()` must re-add base UDOs** (`led_rms.txt`, `mVU_rms.txt`) after `includes.clear()`.
13. **Mapping tables start at `2000`**; wavetables `1000..1127`; unused WT slots get defaults (`1000` sine, `1001..1127` `GEN2 0 0`). `_collectWtFtgens` + `_generateWtDefaults` (skip occupied).
14. **UDO loading via `_loadUdoByPath()`** — no raw fetch for `user/*`. No direct `fetch('/api/...')` — use `libraryStore`.
15. **`includes.add('led_rms.txt')` and `includes.add('miniVU.txt')`** in `CsoundGenerator` constructor.

**Modules / registry**
16. **`params` order = `components[]` order**, never sort. **Component serialization via `ComponentRegistry`** — no manual `if/else` on `constructor.name`.
17. **`ComponentRegistry.serialize` must NOT write `ConnectorIndex`.** `ConnectorIndex` assigned ONLY by `ModuleFactory._assignConnectorIndices()` from `inputs[]`/`outputs[]` position. `PatchLoader` sorts jacks by `ConnectorIndex` (fallback `id`).
18. **`getComponentJsonId()` must use `=== undefined || === null`**, not `!value` (`ConnectorIndex = 0` is valid).
19. **Status field is `status`** — colors from `getStatusMeta(status)`; `moduleStatusStore` is separate file. Never hardcode color.
20. **`ModuleFactory.loadModule(lib, name)`** — only way to register. Sets `library` and `isUser`. On type collision from a different library: warn, **returns `true`**. Collision condition: `prev.library && prev.library !== lib`.
21. **`saveService.saveModule(app, { lib, name })`** — only save path; `generateJsCode()` lives only in `saveService.js`. **`libraryStore.createLibrary(name, meta)`** writes `_meta.json` + `modules/`; never overwrites existing `_meta.json`.
22. **`refreshPanel` does not overwrite runtime state** — `value`/`isActive`/`selectedIndex`/`currentIndex`/`connected`/`cables`/`csoundChannel`/non-empty `csoundName`. Only description updated.
23. **`csoundGen.removeModule` + `addModule` on hot-reload** — existing cable buses (`_cableBusMap[cable.id]`) preserved (bound to `cable.id`, not module). Do not reset `_cableBusMap`.
24. **`reloadUserModules()` → `libraryStore.invalidateCache()` first.** Web: separate tabs, separate `_moduleCache`.
25. **`recomputeVariantUI()` itself triggers recompile** — do not call `_recompileDebounced()` before it in `reloadUserModules` (double ORC).
26. **`mappingTable` only on `Knob`/`Slider`.**
27. **Module jack `alias` / `isDefault` are runtime-only** — set in `components[]`, propagated by `ModuleFactory`, **never** serialized in patch JSON. Patch reload restores from `moduleRegistry[type]`.
28. **`no await import()` inside sync methods** (`PropertiesPanel._renderModuleTab` is sync — `getStatusMeta` imported at top); no top-level `await import()` in `src/api/index.js`.
29. **`removeModuleFromLayer` searches ALL layers.** Keyboard shortcuts skip in `<input>`/`<textarea>`/`contentEditable`.

**MIDI / NoteScheduler**
30. **`MidiManager` never touches Csound directly** — **`NoteScheduler` routes only to `VoiceAllocator.handleMidiMessage()`**; `CsoundEngine.midiMessage` is legacy/no-op — do not call.
31. **MIDI enabled by user click** (`MI`) — never auto-init.
32. MIDI Learn: `BaseComponent.midiMapping` (default `null`); `Knob` / `Slider` override `applyMidiValue(0..127)`. `_handleMidiCC` must set `_voiceDirty` / `_fxDirty` after applying (`setValue` does NOT redraw by itself). Parameter changes go directly to Csound channels — they must NEVER trigger `patch.transaction` or `_recompileDebounced`.

**Commands / transports**
33. **All UI/remote commands go through `CommandBus.execute(name, args)`.** Short and long names are the same registry entries. No ad-hoc `switch` on `msg.cmd`.
34. **`CommandDock` holds UI state only** (`_cmdVerbose`, `_pendingConfirm`, history). Business state lives in `system` / `csoundEngine` / `commandBus`. Must work headless (OSC/HTTP).
35. All patch-mutating commands (`+`, `mv`, `rm`, `con`, `dis`, `load`, `reset`) go through `patch.transaction(...)`. Commands must NOT call `_recompileDebounced()` directly — the `Patch.onChange` subscriber handles it.

**PatchLoader / Splash**
36. **`PatchLoader.loadPatch(patchData, opts)` — `opts.onProgress(pct, label)`** required for start patch. `loadBuiltinPatch(name, opts)` forwards `opts`.
37. **`Splash.openAbout()` ≠ `openSplash()`** — `about` mode: no progress bar, `_readyForClose = true` immediately; `startup` mode: progress bar, `_readyForClose = false` until `setReadyToClose(true)`. Do not break the split.

**ContextMenu**
38. **Tree — categories hidden (`display:none`), expanded by clicking root.** No colored dots on categories. Highlight: `hover` (#252525) / `active` (#2a2a2a + border-left #0af, single `_activeTreeEl`). Patch actions — only in `BottomBar`.

**Editor / grid**
39. **Grid step = `BASE_STEP_X/Y * multX/multY`.** No hardcoded 20/15.
40. **`Panel.draw()` sets `comp._panelHeight = this.height`** before `comp.draw()` — needed by `PartSelector.getMenuBounds()`.
41. **`PartSelector` requires `this.onChange = null`** in constructor — `ModuleFactory` wraps `onChange` for Csound `setControlChannel`.
42. **`indicator`** requires `sourceComponentId` pointing to same-module Input/Output. Missing → disabled with warn.
43. **Overlay drawing** via `comp.drawOverlay(ctx)` in separate pass after all panels (`EditorApp.drawOverlays()`, `ModularSystem._renderCables()` overlay loop). Never inside `comp.draw()`.
44. **`PatchManager.updateJackConnection` never paints jack with cable's color.**
45. **`BaseJack.originalType`** (immutable), **`.type`** (mutable, variant-applied), **`.bandwidth`** (must match UDO `;@ strict`).
46. **`CABLE_COLORS` and `TYPE_FAMILY` in `src/constants.js`.** No local copies.
47. **All `draw()` use `getCurrentTheme()`**.

## Style

- **All `.md` documentation is English-only.** No Russian text in `AI Context.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `EDITOR.md`, `TROUBLESHOOTING.md`, `TODO.md`, `CSP_API.md`, `README.md`. Code comments are also English-only. Russian is only for user-facing chat, never in the repo.
- **No "let's try"** — concrete edits. Show diff or full methods.
- **Do not change what wasn't asked about.**
- **Minimal patch.** Ask about goal → clarify files → check `TODO.md` for related issues → propose.
