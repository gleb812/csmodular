
# AI Context — CsModular

Short system description for AI assistants. **Goal: 5 minutes to productive work.**

**Companion docs:**
- `ARCHITECTURE.md` — high-level overview (modules, jacks, variants, pipeline)
- `CONTRIBUTING.md` — module workflow (create, export, release, share)
- `EDITOR.md` — module editor internals
- `TROUBLESHOOTING.md` — known issues
- `TODO.md` — roadmap

## What it is

**CsModular** — modular sound synthesis on Csound. Browser + native desktop (Tauri).
User builds a patch from modules, connects with cables, hears the result.

Two entries:
- **`index.html`** — main app (patch building, playback)
- **`editor.html`** — Module Editor (design custom modules)

## Storage

`src/api/index.js` → `libraryStore` (lazy proxy). **Only** module I/O. No raw `fetch` for UDOs, no manual IndexedDB.

| | Builtin | User |
|---|---|---|
| Web | `public/libraries/` (read-only) | IndexedDB (`csmodular/libraries`) |
| Tauri | `public/libraries/` (read-only) | `~/Documents/CsModular/libraries/` |

**Web: `index.html` и `editor.html` — разные вкладки.** У каждой свой
`WebLibraryStore` инстанс с `_moduleCache` (`Map<"lib/Name", { description, dspCode }>`).
`saveModule` в редакторе инвалидирует **только свой** кэш. Основное окно при
`loadModule` может вернуть старую версию из памяти — вызывать
`libraryStore.invalidateCache()` перед перечитыванием (см. *Hot-reload*).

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

Both bridge transports (`csp-cmd` over WS, `POST /csp/...`) land in the **same
`CommandBus`** as the terminal. Adding a new transport must reuse the registry —
never re-implement the switch.

## Command terminal (CommandDock)

Right-side slide-out terminal. UI only; **all logic lives in `CommandBus`**
(`src/commands/CommandBus.js`), which is the single registry for **all** transports:
OSC (`csp-cmd`), HTTP (`/csp/...` via bridge), terminal, future buttons.

- **`system.commandBus`** — instance, created in `main.js` before `oscManager.onControl` proxy.
- **`system._cmdVerbose`** (default `true`) — `verb` toggles. When `false`: no echo, no `✓`/`✗`; only data-bearing results (`help`/`lsmod`/`lsio`/`state`/`verb`) still print. Errors are silent.
- **`new`** is registered in `CommandBus` (works from OSC/HTTP immediately) **but** `CommandDock` intercepts it for confirmation when `verbose=true` (`_pendingConfirm = 'new'`; repeat `new`/`y`/`yes` confirms, `no`/`n` cancels). `reset` is unconfirmed.
- **Short CLI names** — `play`, `stop`, `reset`, `+`/`add`, `mv`, `rm`, `lsmod`, `lsio`, `con`, `dis`/`noc`, `vol`, `bpm`, `midi`, `save`/`load`, `state`, `help`/`list`, `?`/`??`, `/`, `!`/`!!`, `@`, `get`, `set`, `%`, `live`.
`?`/`??` inspect a module (loaded or not); `??` returns raw JSON definition.
`/` find, `!`/`!!` remove, `@` focus, `get`/`set` control values, `%` MIDI map, `live` monitor.
`probe`/`chk` removed — use `?`/`??`.
- **Jack refs in CLI:** `ID:JACK` where `JACK` = `out` | `in` | `mod` | number | alias. Numbers resolve via `ConnectorIndex` first, then positional index. Bare `con 2 5` falls back to default out/in (ConnectorIndex `0`, then first).
- **Module type resolution:** `+ NAME` is case-insensitive. If not in `moduleFactory.moduleRegistry` → `_ensureModuleLoaded` → then full scan via `libraryStore.listLibraries()` + `listModules(lib)` (user libs first), loading via `moduleFactory.loadModule(lib, match)`. `norm()` = lowercase, strip `[\s_-]` — so `mini-vu` / `minivu` / `MiniVU` all match.
- **`mv`/`rm`/`lsmod`/`con`/`dis` address modules by `jsonId`** (stable, in patch JSON), **not** `moduleId` (internal `"LFO_3"`). `patchManager.findCablesByModule(moduleId)` uses `moduleId` — do **not** rely on it from CLI; filter `patchManager.cables` by `parentModule.jsonId`.
- **Undo on bulk disconnect:** `removeCable(c, { force: true, silent: true })` in a loop + one `undoManager.push('Disconnect …')`. Single `removeCable` (no `silent`) pushes its own `'Delete cable'` — do not double-push.
- **`vol`:** numeric arg = linear gain (`1` = unity = 0 dB, clamp `0..2`); `-6db` (regex in `CommandDock._coerceJack`) or `-6 db` = dB. Applies via `system.bottomBar._volume` + `_pushVolumeToEngine()` so the fader stays in sync; falls back to `csoundEngine.setChannel('mvol', …)` if `bottomBar` is absent. No arg → read snapshot `{ gain, db, ui }`.
- **`bpm N`:** delegates to `system.setBPM` (already pushes `'bpm'` channel). Throws if `getBpmSource() === 'external'` — otherwise the command would silently no-op. No arg → `{ bpm, source }`.
- **Jack aliases/defaults (module side):** optional `alias: string` + `isDefault: true` on `Input`/`Output` in `components[]`. Both are **runtime-only**, not persisted in patch JSON (they belong to the module definition, restored from `moduleFactory.moduleRegistry[type]`). `ModuleFactory._createOneComponent` and `_mergeComponentDef` propagate them to the component. **Legacy modules work without them** — resolver falls back to `ConnectorIndex === 0`.

## Module (JS description)

```js
{
    type: 'Zgen',            // Csound opcode name (safe identifier)
    library: 'test-lib',     // ⭐ injected by ModuleFactory.loadModule — source library
    displayName: 'Zgen',     // UI only — NEVER in Csound names
    category: 'osc',         // ⭐ REQUIRED — from CATEGORIES in moduleCategories.js
    status: 'stable',        // 'stable' | 'passable' | 'dev' | 'broken' (default 'dev')
    gridHeight: 3,
    params: [1, 2],          // component IDs in xin order (components[] order)
    inputs: [3],
    outputs: [4, 5],
    midiMappings: [          // ⭐ NEW — optional, MIDI Learn bindings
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

**Contracts (not derivable from code):**
- **`params[]` order** = `components[]` order. Never sort. `formatModuleLine` reads `moduleDef.params` directly.
- **`xin` order** = `params[]` + `inputs[]` + `outputs[]`. Must match UDO.
- **`;@ strict[i] === 1`** must match `inputs[i].bandwidth === 'static'` in JS.
- **Csound names** from `type` / `jsonName` — never from `displayName` / `title`.
- **`library`** field is injected by `ModuleFactory.loadModule` — not stored in JS.
**`layer`** — `'voice'` (default) / `'fx'`. Cables only within same layer.
**`category`** — required, must be in `CATEGORIES` (`src/moduleCategories.js`). `normalizeCategory` falls back to `'custom'`.
- **`midiMappings[]`** — runtime-only mapping (`{cc, channel}`) for Knob/Slider. Lives on `BaseComponent.midiMapping`; serialized only if set. Not a Csound concern.
- **ConnectorIndex** — 0-based position of a jack in `inputs[]` / `outputs[]`.
  Derived by `ModuleFactory._assignConnectorIndices()` on every `createModule()`.
  **Never persisted** in module JS (`ComponentRegistry.serialize` omits it).
  The ONLY stable jack address used by `PatchLoader.findJackByPin()`.
  Not to be confused with `component.id` (local, per-module) or `module.jsonId`
  (unique instance id).

## Module status (DEV / BUILD)

`src/api/moduleStatusStore.js` — `getModuleStatus`, `getStatusMeta`, `IS_DEV`.

| status | Color | Meaning |
|---|---|---|
| `stable` | green `#3ecf6e` | OK, checked |
| `passable` | light green `#8fdc6e` | works, not perfect |
| `dev` | yellow `#e8c547` | under development (default) |
| `broken` | red `#e84a4a` | doesn't work |

**DEV:** `ContextMenu._createStatusDot` shows colored dot; reads `status` from `libraryStore.listModules()` (which reads `_index.json`).

**BUILD:** `vite.config.js` → `stableModulesOnly` plugin (`apply: 'build'`):
- copies `public/libraries/*` → `dist/libraries/*`
- filters modules by `status ∈ {stable, passable}`
- rewrites each `<lib>/_index.json` (kept modules only)
- rewrites root `dist/libraries/_index.json` (non-empty libs only)
- writes `dist/libraries/manifest.json` = `{ modules: [names] }`

Dots hidden in BUILD (`IS_DEV = false`), stars shown.

## Jack types

| `type` | Color | Csound rate | Family |
|---|---|---|---|
| `audio` | red `#ef4444` | `a` | audio/control |
| `control` | blue `#3b82f6` | `k` | audio/control |
| `logic` | yellow `#fde047` | `k` | logic/logicAudio |
| `logicAudio` | orange `#f97316` | `a` | logic/logicAudio |

`logic`/`logicAudio` — both `control` in Csound.
`bandwidth: 'static' | 'dynamic'` — corresponds to UDO `;@ strict 0|1`.

**Jack color = its own `type`** (`CABLE_COLORS[this.type]`, `BaseJack.getEffectiveColor()`).
**Cable color = source jack's current type.**

Converters (`K2A` / `A2K`) inserted in `_prepareConverters()` only when **Csound rate** differs.
`logic ↔ logicAudio`, `control ↔ logic`, `audio ↔ logicAudio` — **no converter**.

Helpers in `src/constants.js`: `CABLE_COLORS`, `TYPE_FAMILY`, `canTransition`, `csoundRateOf`.

Full rules → `ARCHITECTURE.md` → *Jacks*.

## TextField (numeric display)

`src/components/TextField.js` — schema-driven numeric indicator.
`ComponentRegistry` round-trips `referenceElementId` / `modeComponentId` / `tableByMode` / `tableName` / `format`.

| Field | Type | Meaning |
|---|---|---|
| `targetId` | string \| null | Controller — `Knob`/`Slider`/`Button*` ID |
| `modeComponentId` | string \| null | Mode switch — `Button*` ID; index selects table |
| `tableByMode` | string[] \| null | Tables; index = mode value |
| `tableName` | string \| null | Single table (no mode) |
| `format` | `'number' \| 'integer'` | Display format |

**Priority:** `tableByMode[mode]` → `tableName` → raw value.
`modeValue`: `ButtonText` → `isActive ? 1 : 0`; others → `selectedIndex` / `currentIndex` / `value`. Clamp `[0, tableByMode.length-1]`.
Missing `modeComponent` → `tableByMode[0]` + `console.warn`.

Tables loaded via `/tables/<name>.json` (flat array), HTML-fallback detection, cache in `_tableCache`.

**Schema:** `targetId` (live) → `referenceElementId` (JSON). `ComponentRegistry` renames between them.

**Editor:** `PropertiesPanel` — `optionsFrom: 'parametricComponents'` (Knob/Slider/Button*/PartSelector except current `TextField`), `select` (Controller, Mode switch), `mapping-multi-select` (Tables by mode — order = selection order), `mapping-select` (Single table), `select` (Format).

## Data flow

### Create module
1. `ModuleFactory.createModule(type, gridX, gridY, layer)` → `Panel`
2. `CsoundGenerator.addModule(...)`
3. `recomputeVariantUI()` — apply default variant to jacks immediately
4. Recompile

### Add cable
1. `PatchManager.addCable(from, to)` → `Cable` (`typeColor` = source jack color)
2. `CsoundGenerator.addCable(cable)` → assigns bus
3. `recomputeVariantUI()` (async)
4. Recompile

### ORC generation — `CsoundGenerator.generateOrc()`
1. `_prepareConverters()` — K2A / A2K before receiving module
2. `_collectMappingFtgens()` — ftgen for `;@ map` tables
3. UDO section (from `includes`, sorted)
4. **Voice block** — `N = _numVoices`, generates `instr 100 .. 100+N-1`. Each instr calls `formatModuleLine(m, v)` with `v = voiceId`.
5. `instr 2` (fx) — same, no polyphony (fx is global)
6. `instr 5` — global output (mvol, BPM, `outs`); `instr 6` — voice launcher; `instr 4` — offline render

### Bus allocation — `_busNumber(localBus, type, voiceId)`

`localBus` is per-voice. Absolute bus = `localBus + voiceId * _audioBusCount` (audio) or `localBus + voiceId * _controlBusCount` (control). **`zakinit = _audioBusCount * N, _controlBusCount * N`** (see `getZakInitString()`).

`formatModuleLine(module, voiceId)` must call `_busNumber` for **every** bus number:
- `inletBuses` / `outletBuses` — `[{ bus, type }]`, not plain numbers
- converter lines (`K2A`/`A2K`) — src/result types inferred from `conv.type`
- tap buses (`tap.bus`, `tap.a2kBus`), LED / MiniVU lines
- **`gaL` / `gaR` are global** — NOT multiplied by voiceId (all voices sum into `instr 5` output)

### Scope

`_generateScopeCode()` uses bus numbers **without** voice shift — generated only for `voice 0` (`v === 0`); `v > 0` gets `; scope: voice 0 only`. Do not add per-voice scope until needed.

### Module `needsVoiceId`

If `moduleDef.needsVoiceId === true`, `formatModuleLine` appends `voiceId` as the **last** argument to the opcode call. UDO must have a trailing `i`-rate input (`opcode Foo, 0, kkki` → `iVoiceId xin`).

Editor: `PropertiesPanel` module tab has a `Needs Voice ID` checkbox → `module.needsVoiceId` → `saveService.generateJsCode` writes `needsVoiceId: true` (via `${m.needsVoiceId ? 'needsVoiceId: true,' : ''}` — **not** `...(moduleData...)`, that breaks `parseModuleDefinition`). `CodeViewerWindow.generateCsoundCode` appends `i` to `paramStr` and `iVoiceId` to `xinParams`.

### BPM (internal / external)
- **State:** `ModularSystem._bpm` (20..300), `_bpmSource` (`internal` | `external`).
- **Internal:** `BottomBar` BPM display drag → `setBPM()` → `csoundEngine.setChannel('bpm', v)`.
- **External:** MIDI Clock (`0xF8`, 24 ppqn) → `MidiManager._handleMidiClockTick()` → `getMidiClockBpm()` → `_applyExternalBpm()` → `setChannel('bpm', v)`.
- **Csound side:** `gkBPM init 120` + `instr 5` polls `chnget "bpm"` every k-cycle. `i5` scheduled in score from `generateSco()`. After `init()`/`recompile()` — `await setChannel('bpm', getBPM())` (otherwise channel is 0 and `instr 5` ignores it).
- **UI:** `SevenSegmentDisplay` (canvas). EXT mode → shows `EXT` (no drag). No clock → `---`.

### MIDI Learn (Knob / Slider)
1. Right-click Knob/Slider → `ComponentContextMenu` → «🎹 MIDI Learn».
2. `MidiManager.startLearn(component, onDone)` — waits for next `0xB0` (CC), intercepts it, returns `{ cc, channel }`.
3. Mapping stored on **`BaseComponent.midiMapping`** (`{cc, channel}` | `null`). `Knob`/`Slider` override `applyMidiValue(0..127)`.
4. Incoming CC → `main._handleMidiCC(cc, val, ch)` → all matching components → `applyMidiValue()` → `setValue()` (Csound + redraw via `_voiceDirty`/`_fxDirty`).
5. Persisted in patch as `module.midiMappings[]`; restored in `PatchLoader.configureModule`.

### UDO loading — `_loadUdoByPath()`
- `library/<lib>/<Name>.txt` → `libraryStore.loadUdo(lib, name)`
- `<id>.txt`, `led_rms.txt`, `mVU_rms.txt` → `fetch('/csound/modules/<path>')` with HTML-fallback detection

**Never** raw `fetch('/csound/modules/user/...')` — Vite SPA-fallback returns `index.html`.

**Tauri:** user UDOs in `<lib>/modules/<Name>.txt`, not `csound/modules/`.

### Recompile
`reset()` + `setOption('-odac')` + `setOption('-m0')` + `compileOrc` + `readScore`
+ `start`. Score via `generateSco()` (BPM `i5`, voice launcher `i6`).
After: `_resyncAllControls()` pushes UI values back.
**Voice config change (`numVoices`, `mode`)** → full `stop()` + `init()`, not `recompile`.
`CsoundGenerator.reset()` clears `modules`, `includes`, cables. **Base UDOs
(`led_rms.txt`, `mVU_rms.txt`) must be re-added after `includes.clear()`** —
they are not module-bound.

### Hot-reload module (main app, user only)
`BottomBar ⟳` → `ModularSystem.reloadUserModules()` →
`libraryStore.invalidateCache()` → `moduleFactory.loadModule(lib, type)` →
`moduleFactory.refreshPanel(panel, newDef)` →
`csoundGen.removeModule` + `addModule` → `recomputeVariantUI()` (recompile).
Full pipeline + ограничения → *Module Editor* → *Hot-reload*.

### Create module
1. `ModuleFactory.createModule(type, gridX, gridY, layer)` → `Panel`
2. `_assignConnectorIndices(panel, definition)` — set `ConnectorIndex` on all
   Input/Output by position in `definition.inputs[]` / `outputs[]`
3. `CsoundGenerator.addModule(...)`
4. `recomputeVariantUI()`
5. Recompile

## Jack addressing (cables in patch JSON)

Cable endpoint: `{ module, id, jack, pin }`
- `module` — type name (readable)
- `id` — `module.jsonId` (unique instance)
- `jack` — `jack.ConnectorIndex` (position in `inputs[]`/`outputs[]`)
- `pin` — `in` | `out`

`PatchLoader._sortedJacks()` sorts jacks by `ConnectorIndex` (fallback to `id`).
`findJackByPin(module, jack, pin)` → `_sortedJacks(module, pin)[jack]`.

## Oscilloscope

Right-click jack → **📊 Send to Scope** → `addScopeTable(cable)` → `_recompileDebounced()` → `registerScopeTable` → polls `tableCopyOut` every 33 ms → `ScopeWindow`.

**Not persisted.** Removed with cable.

## Indicators (LED / MiniVU)

LED — on/off (`ledType: 'rms'`). MiniVU — 3-zone vertical VU, `thresholdGreen` / `thresholdYellow` in 0..1. LCD theme — single accent fill.

**Binding:** `sourceComponentId` → any Input/Output of same module. Missing → disabled (`console.warn`).

| Indicator on | Bus source | No cable |
|---|---|---|
| Output | `outletBuses[i]` | tap-bus allocated automatically |
| Input | `inletBuses[i]` (conv.bus if converter) | skipped |

LED reads **control** — audio tap gets `A2K`. MiniVU reads **audio** — control tap skipped + warn.

Channels: `led_<instanceName>_<instanceId>_<ledId>`, `mvu_<instanceName>_<instanceId>_<compId>`. Polled every 50 ms.

UDOs `led_rms.txt` / `miniVU.txt` added to `includes` in `CsoundGenerator` constructor.

**Schema:** `LED` — `sourceComponentId` / `ledType` / `threshold` / `gain`; `MiniVU` — `sourceComponentId` / `thresholdGreen` / `thresholdYellow`.

## Grid system

World **infinite**. `Grid` class (`src/grid/Grid.js`) as `system.grid`.

Constants (`src/constants.js`): `PANEL_WIDTH = 260`, `BASE_STEP_X = 20`, `BASE_STEP_Y = 15`, `PANEL_GRID_WIDTH = 13`, `MAX_SANE_DISTANCE_GRID = 80`.

**Position:** `gridX/gridY` integers in base cells. `gridWidth = 13`, `gridHeight` from def.

**Multipliers** (`theme.settings.grid.multX/multY`) affect snap and crosses only. **Existing modules do not move.**

**Snap:** `grid.snapToGrid(worldX, worldY)` → multiples of `multX/multY` if snap on.

**findFreeSpace:** `LayerManager.findFreeSpace(layer, w, h, startX, startY, stepX, stepY)` — only at multiples of step.

### Soft limit (`MAX_SANE_DISTANCE_GRID = 80`)

`LayerManager.checkSaneDistance(...)` — Chebyshev between rects. Returns `{ ok, distance, nearest }`.

- `Panel.handlePanelDrag` — block drag if `!sane.ok`, throttle notifications 600 ms
- `main.addNewModuleAtPosition` — `findFreeSpace` near `sane.nearest`
- **Outliers** — modules beyond `MAX_SANE_DISTANCE_GRID` from bbox median. Shown **only** in minimap as arrows (8 octants), **not drawn** on canvas.

### Minimap (`src/ui/Minimap.js`)

Figma-style, right-top, `MINIMAP_WIDTH=220`, `MINIMAP_HEIGHT=160`. Toggle: hotkey `M` / `ь`, button `Mp` in `BottomBar`. Hidden by default.

**Render:** own `<canvas id="csmodular-minimap">`, `z-index: 13000`, `position: fixed`. `main.js` `animate()` → `minimap.draw()` every frame.

**Geometry:**
- `_computeWorldBounds()` — bbox of modules within `MAX_SANE_DISTANCE_GRID` from median + 20% padding. **Viewport NOT included.**
- `_makeTransform(bounds)` — `toCanvas` / `toGrid`, `scale`, `inner`
- `_getOutliers(bounds)` — modules beyond `MAX_SANE_DISTANCE_GRID` from center

**Drawing:** modules (`isOutputModule(m)` → green, else `getModuleCategoryColor`), viewport frame, outlier arrows.

**Interaction:** click arrow → `_jumpToModule`; click module → `_jumpToModule`; drag → pan. `_dragScale` fixed in `mousedown` (avoid feedback loop). `_onMouseUp` global.

**`isOutputModule(m)`** (`src/utils/spatial.js`) — has `Output` and **no** `Input`. `LevConv` (In+Out) → `false`. `Out2` / `Out4` / `Device` → `true`.

## Module categories

`src/moduleCategories.js` — single source of truth.
`CATEGORIES` — array of valid categories; `isValidCategory(c)`.

`getModuleCategoryColor(module)` (`src/constants.js`) priority:
1. `module.category` (if `isValidCategory`) → `MODULE_CATEGORY_COLORS[category]`
2. `MODULE_GROUP_OF[module.jsonName || type || title]` → `GROUP_TO_CATEGORY → color` (legacy)
3. `module.isUser` → `custom`
4. else → `unknown` (#64748b)

`MODULE_CATEGORY_COLORS` — `osc`, `noise`, `sample`, `lfo`, `env`, `filter`, `fx`,
`dynamics`, `mixer`, `switch`, `logic`, `math`, `util`, `io`, `midi`, `control`,
`custom`, `unknown`.

### ContextMenu — category tree + global filter

`src/ui/ContextMenu.js` (`Space`) — two-pane menu: library/category tree on the
left, module list + global filter chips on top of the right pane.

**Data:** `refreshLibraryGroups()` builds
`this.libraryGroups = { libName: { source, modules: [], byCategory: { cat: [...] } } }`.
`byCategory` groups modules: `isValidCategory(m.category) ? m.category : 'other'`.
Re-read on every `show()` (fresh libraries).

**Tree (`_renderGroupList`):**
- Root — library (`👤` user / `📦` builtin), module count on the right.
- Categories under the root — **hidden by default** (`display: none`), expanded
  by clicking the root. First library is expanded on open.
- **No colored dots** on categories — text + count only.
- `hover` → soft highlight `#252525` (cleared on `mouseleave`);
  `click` → "active" `#2a2a2a` + `border-left: 2px solid #0af` (cleared from
  the previous one via `_activeTreeEl`).
- Hover on root → `showModulesForGroup(libName)` (all modules of the library).
- Hover on category → `showModulesForCategory(libName, cat)`.

**Top filter (`createCategoryFilterBar` / `_renderCategoryFilterBar`):**
- Chips: `All` + categories actually present in any library.
- `_applyGlobalCategoryFilter(cat)` — "All" shows all modules from all libraries
  with a library badge; a category shows only that category's modules from all
  libraries.
- `_syncCategoryChips(cat)` — highlights the active chip. `showModulesForGroup`
  calls `_syncCategoryChips('all')`; `showModulesForCategory` —
  `_syncCategoryChips(cat)`.

**Removed (do not reintroduce):** `createPatchSection`, `createCompactPatchSection`,
`handlePatchAction`, `openModuleEditor` (moved to `BottomBar._openEditor`).
Patch actions (`Load/Save/New/CSD/Sticker/Editor`) — **only** through BottomBar.

**Search (`searchAllModules`):** matches name and `displayName` across all
libraries, results carry a library badge. Synced with the right pane.

## Splash / Start patch

`Splash` (`src/ui/Splash.js`) — one modal, two modes via `_open({ mode })`:

| Mode | Trigger | Progress bar | `_readyForClose` |
|---|---|---|---|
| `startup` | `maybeShowOnStartup()` (once per session) | ✅ yes | `false` → waits for `setReadyToClose(true)` |
| `about` | `openAbout()` (`?` button in `BottomBar`) | ❌ no | `true` immediately |

**`maybeShowOnStartup()`:** shown once per session; reset when
`__APP_VERSION__` changes (localStorage `csmodular:splash-version`). Returns a
Promise (resolved on `close()`) or `null` if splash was already shown this session.

**Startup flow (main.js):**
1. `const splashClosed = splash.maybeShowOnStartup();` — **do not await** yet.
2. If `getStartPatchPref() === 'open'` — `patchLoader.loadBuiltinPatch('startup', { onProgress })`.
3. `onProgress(pct, label)` → `splash.setProgress(0.05 + pct * 0.9, label)`.
4. `splash.setReadyToClose(true)` — unlocks, `setProgress(1, 'Ready')`.
5. `await splashClosed;` — waits for click / Escape.

**About flow:** `?` → `splash.openAbout()` → no progress bar, `_readyForClose = true`
immediately, click / Escape closes.

**Progress API:**
- `setProgress(pct, text)` — `0..1` + optional label. In `about` mode
  `_progressEl === null` → no-op.
- `setReadyToClose(ready)` — on `true` calls `setProgress(1, 'Ready')`.
- `close()` — resets `_progressEl` / `_progressText` / `_readyForClose`.

**Close:** click on the card (not the checkbox!) / Escape. `Enter` / `Tab` /
`Space` are blocked in `_onKeyDown`. Checkbox handles `click` via `stopPropagation`.

Checkbox «Open demo patch on launch» — `localStorage csmodular:startPatch-pref`
(`'open'` | `'closed'`, default `'open'`). `getStartPatchPref()` /
`setStartPatchPref()` exported from `Splash.js`.

Start patch: `public/patches/startup.json` → `PatchLoader.loadBuiltinPatch(name, opts)`.
`loadPatch(patchData, opts)` accepts `opts.onProgress(pct, label)`; ticks
`done/total` after each module (including failed) + intermediate
`'Connecting cables…'` / `'Loading stickers…'` / `'Applying variants…'` / `'Ready'`.

⭐ **Every `loadPatch` call must forward `opts`** — `loadBuiltinPatch`,
`loadPatchFromFile` (optional), `ModularSystem.loadPatchFromJson`.

## MIDI & Polyphony

**Chain:** Web MIDI API → `MidiManager.onMessage` → `VoiceAllocator.handleMidiMessage(evt)` → `csoundEngine.setChannel('pch_X' / 'gate_X' / 'vel_X', ...)`.

**No `instr 3` / `gkNote` / `gkGate`** — removed. MIDI never reaches Csound via `midiin`. `CsoundEngine.midiMessage()` is legacy/no-op; do not reintroduce.

`MidiManager` (`src/midi/MidiManager.js`): `init()` (from click only), `dispose()`, `onStateChange`, `onMessage`, `getInfo`, `getHistory` (last 50). States: `idle | requesting | ready | denied | unsupported`.

**Clock / Learn:** `_handleMidiClockTick()` (`0xF8`, avg interval over 48 ticks → BPM), `startLearn(comp, onDone)` / `cancelLearn()`. `0xF8` and learn-CC are **consumed before** `onMessage` subscribers (notes still pass).

**Enable:** click **`MI`** in BottomBar (gesture requirement). State in SysInfo popup (`i`).

**Requirements:** secure context; Chrome/Edge/Firefox; Linux via ALSA; Tauri — macOS WKWebView has no Web MIDI.

### VoiceAllocator (`src/midi/VoiceAllocator.js`)

Holds `voices[]` (`{ id, note, startedAt, active }`), `numVoices` (1..8), `mode` (`'poly' | 'unison'`). Knows `csoundEngine` (injected). API: `handleMidiMessage(evt)`, `noteOn/noteOff`, `getVoices()`, `setNumVoices(n)`, `setMode(m)`, `onChange(cb)`.

**Poly:** note-on → retrigger existing / free voice / **steal oldest** (`startedAt` min). Emits `{ type:'on', voiceId, note, vel }` → `setChannel('pch_X', note)`, `('vel_X', vel/127)`, `('gate_X', 1)`. Note-off → `{ type:'off', voiceId }` → `gate_X = 0`.

**Unison:** all voices on the same note. Note-on → all voices active. Note-off of current note → all off.

**Steal:** `gate_X=0` (old) then `gate_X=1` (new) — no fade-out yet (TODO).

### Csound side — receivers

Each `instr 100+v` (`v = 0..N-1`) contains a receiver:
```SchanPitch sprintf "pch_%d", ivId
SchanGate sprintf "gate_%d", ivId
SchanVel sprintf "vel_%d", ivId
kPitch chnget SchanPitch
kGate chnget SchanGate
kVel chnget SchanVel
```
`ivId = ${v}` is a **literal** in generated ORC (not `p4` — `p4` does not work inside UDOs, see rules).

### VoiceSettingsPanel (`src/ui/VoiceSettingsPanel.js`)

`Vc` button in BottomBar slide-panel → panel with `<select>` (1..8) + mode `Poly`/`Unison` + Apply/Close. `localStorage 'csmodular:voices'` = `{ numVoices, mode }`. On Apply → `system.setVoiceConfig({ numVoices, mode })` → `stop()` + `init()` (zakinit must be rebuilt).

## Main classes

| Class | File | Role |
|---|---|---|
| `ModularSystem` | `main.js` | Coordinator (canvas, layers, animation, grid, minimap, reloadUserModules |
| `ModuleFactory` | `src/ModuleFactory.js` | `loadModule(lib, name)`, `createModule(type, ...)` |
| `PatchManager` | `src/PatchManager.js` | Cables, jack coloring |
| `PatchLoader` | `src/PatchLoader.js` | Load/save patches, `loadBuiltinPatch(name)` |
| `LayerManager` | `src/managers/LayerManager.js` | Voice/fx arrays, collisions, `findFreeSpace`, `checkSaneDistance` |
| `Grid` | `src/grid/Grid.js` | Step, snap, crosses |
| `EventManager` | `src/managers/EventManager.js` | Mouse events, pan, zoom |
| `UIManager` | `src/managers/UIManager.js` | Left control panel |
| `BottomBar` | `src/ui/BottomBar.js` | Transport: BPM/MIDI/OSC, run, zoom, volume, `Sa` (long-press → Save menu). Slide-panel: `Mp`, `De`, `Se`, `Sh`, `⟳`, `St`, `?`, `i`, `Vc`, `Ed`, `#`. Right dock = `[slide-panel][>][fader]`; left edge fixed, fader moves right. |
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
| `moduleCategories` | `src/moduleCategories.js` |
| `spatial` | `src/utils/spatial.js` | `median`, `bboxNearModules`, `groupByOctant`, `isOutputModule` |
| `Theme`, `themeStore`, `currentTheme` | `src/theme/*.js` | Classic / LCD |
| `MidiManager` | `src/midi/MidiManager.js` | Web MIDI API receiver, clock, learn |
| `VoiceAllocator` | `src/midi/VoiceAllocator.js` | Poly/unison allocation → `pch_X`/`gate_X`/`vel_X` |
| `VoiceIndicator` | `src/ui/VoiceIndicator.js` | 8 debug dots (bottom-left), rebuilt on numVoices change |
| `VoiceSettingsPanel` | `src/ui/VoiceSettingsPanel.js` | `Vc` popup: voices 1..8, Poly/Unison |
| `ComponentContextMenu` | `src/ui/ComponentContextMenu.js` | Knob/Slider menu (MIDI Learn) |
| `SevenSegmentDisplay` | `src/ui/SevenSegmentDisplay.js` | Canvas 7-seg display (BPM / EXT) |
| `CommandBus` | `src/commands/CommandBus.js` | Single command registry: OSC / HTTP / terminal. Flat handlers + aliases |
| `CommandDock` | `src/ui/CommandDock.js` | Right slide-out terminal (UI only, delegates to `CommandBus`) |

## Module Editor

Separate entry: `editor.html` → `editor/editor.js` → `EditorApp`.

Fixed dock: Canvas / Code / Properties / Terminal. Splitters, 3 presets (`Default`, `Code`, `Canvas`), sizes in `localStorage` (`csmodular:editor-layout`).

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

Legacy `ModulePropertiesWindow` / `ComponentPropertiesWindow` — headless, DOM detached. Only `_showMappingBrowser()` still used.

`EditorApp.uiManager` is a stub — `{ showNotification, updateZoomInfo }` from `ui/Toast.js`.

### ComponentRegistry

```js
Knob: {
    label: 'Knob',
    category: 'controls',    // controls | display | jacks | graphics
    paletteSize: { width: 24, height: 24 },
    autoSize: false,         // ⭐ true for TextLabel
    noCollision: false,      // ⭐ true for TextLabel
    isParametric: true,      // goes into params[]
    isJack: false,           // or 'in' / 'out'
    create(opts), serialize(comp), deserialize(data, ctx), csoundPorts(comp),
}
```

**Adding a component type = one entry.** Used by serialization, deserialization, Csound port discovery, context menu, terminal aliases, palette sizes.

Helpers: `serializeComponents`, `deserializeComponents`, `collectParamIds`, `collectPorts`, `getCsoundPorts`, `getByCategory`, `createComponent`, `isParametric`, `getJackDir`, `getTypeOf`, `hasCollisions`.

**Round-trip must preserve:** `mappingTable` (Knob/Slider), `sourceComponentId` (LED/MiniVU), `jackType` + `bandwidth` (Input/Output), `referenceElementId` + `modeComponentId` + `tableByMode` + `tableName` + `format` (TextField), `width` + `height` (all except `autoSize`).

### Properties panel

- **Module** — name, height, color, category, status
- **Component** — schema-driven from `static getPropertySchema()`

Field types: `text`, `number`, `list`, `checkbox`, `select` (`options`/`optionsFrom`), `mapping-select`, `mapping-multi-select`, `size`.
`afterChange(comp, value)` — post-update logic.

**`optionsFrom`:** `'ioComponents'` (Input/Output of module), `'parametricComponents'` (Knob/Slider/Button*/PartSelector except current `TextField`).

### Terminal

Commands: `add`, `del`, `mv`, `set`, `map`, `align`, `distr`, `grid`, `new`, `save`, `load`, `rm`, `lsmod`, `stats`, `help`, `clear`, `ls`, `name`.

**⚠️ `rm` ≠ `del`** — `del`/`delete` = components, `rm`/`remove` = user modules. `rm` must NOT be aliased in `_cmdDel` case.

Full command reference → `EDITOR.md`.

### Code Viewer — protected structure

Header 🔒 — `;@ map`, `opcode`, `xin`, mapping lines.
Body (editable) — user DSP.
Footer 🔒 — `zar`/`zkr`/`init`, `zaw`/`zkw`, `endop`.

**Rules:**
- Regenerated from model on any change (add/remove, rename, mapping). Body preserved.
- Cursor can't enter protected lines (`_clampCursorToEditable`).
- Structural keywords forbidden in body — `beforeinput` blocks, `onEditorInput` rechecks.
- `_structureCache` rebuilt from current `editor.value` before compare.
- **`updateCode()` preserves body. `syncFromModule()` (⟳) resets everything.**
- **`restoreModuleFromData` → `_rebuildStructure()` + `_rebuildStructureFromCurrent()`, NOT `syncFromModule()`.**

### Save / Load

**All saves go through `saveService.saveModule(app, { lib, name })`.** `generateJsCode()` lives only in `saveService.js`.

`saveModule` steps:
1. `sanitizeName(name || app.module.title)`
2. If `lib !== 'user'` and doesn't exist → `libraryStore.createLibrary(lib, ...)`
3. Collects `moduleData` via `ComponentRegistry` (`serializeComponents`, `collectParamIds`, `collectPorts`)
4. `generateJsCode()` — single template
5. `dspCode` from `app.codeViewerWindow.getCode()`
6. `libraryStore.saveModule(lib, name, jsCode, dspCode)`
7. Syncs `app.module.title`, `app.module.status`, `app._sourceLibrary`

**Round-trip preserves:** `mappingTable`, multi-position labels, default index/state, `TextLabel` text/fontSize, DSP body, `category`, `status`.

`library` field is **not** stored in JS — it's the storage location.

### Hot-reload (main app)

**Кнопка `⟳` в `BottomBar`** → `ModularSystem.reloadUserModules()` — обновляет
user-модули, стоящие в патче, **без перезагрузки страницы**.

Pipeline:
1. `libraryStore.invalidateCache()` — ⭐ **обязательно**. Web: `index.html` и
   `editor.html` — разные вкладки, у каждой свой `WebLibraryStore` с
   `_moduleCache`. `saveModule` в редакторе чистит **только кэш редактора**.
   Без `invalidateCache()` основное окно читает старую версию из памяти.
2. `moduleFactory.loadModule(lib, type)` для каждого user-модуля в патче
   (перечитывает `_index.json` + `<Name>.js` + `<Name>.txt`).
3. `moduleFactory.refreshPanel(panel, newDef)` — in-place:
   - существующие компоненты (совпадает `id` + `componentType`) → `_mergeComponentDef`:
     обновляет описание (`x/y/labels/mappingTable/csoundName/jackType/bandwidth/sourceComponentId`),
     **сохраняет** `value` / `isActive` / `selectedIndex` / `currentIndex` /
     `connected` / `cables` / `csoundChannel`.
   - новые → `_createOneComponent`.
   - удалённые → `removed[]` (кабели удаляются в `reloadUserModules`).
4. `csoundGen.removeModule` + `addModule` — обновляет `inlets`/`outlets`/
   `defaultParams` (могли измениться). Bus'ы существующих кабелей
   (`_cableBusMap`, привязаны к `cable.id`) **не трогаются**.
5. `csoundGen._variantsCache` — сбросить ключи `*/<type>.txt` (варианты могли
   поменяться в txt).
6. `recomputeVariantUI()` — сам триггерит recompile; явный
   `_recompileDebounced` **не нужен** (иначе двойной recompile).

**Ограничения (осознанные):**
- `csoundName` **не перезаписывается** из txt, если у инстанса уже задан
  (пользователь мог переименовать в Properties — его правка приоритетнее).
- Удаление джека → его кабели удаляются; новый джек **не** восстанавливает
  кабели автоматически.
- **Только user-модули** (builtin read-only, их не правим).
- **Нет авто hot-reload** — только по кнопке. `BroadcastChannel` для авто —
  в `TODO.md`.

**⚠️ `ModuleFactory.loadModule`:** условие коллизии `prev.library !== lib`
должно быть `prev.library && prev.library !== lib` — иначе при `prev.library
=== undefined` (старые регистрации) перезагрузка того же type из того же lib
**молча пропускается**, и `refreshPanel` получает старый definition.

### Editor rules (non-obvious)

1. **`params[]` order = `components[]` order** — never sort.
2. **Highlight = single regex pass** — no `.replace()` chains.
3. **`DockLayout` is the only place for panel positioning.** Panels expose `this.element`, no `position: fixed`, no `document.body.appendChild`.
4. **`updateCode()` preserves body.** Never call `syncFromModule()` from `updateCode()`.
5. **`syncFromModule()` resets everything.** Only from user's ⟳ / `New` flow. **Never** after `restoreModuleFromData()`.
6. **`_cmdNew` / `Toolbar._onNew` must reset `_userCsoundCode`** and rebuild code panel (`clearModule({ title, resetColor })`).
7. **`mappingTable` on `Knob`/`Slider` — in both `serialize` and `deserialize`.**
8. **`autoSize: true`** (TextLabel) — `EditorPanel`, `ModuleContextMenu`, `TerminalPanel` must **not** overwrite `width`/`height` after `createComponent`.
9. **`noCollision: true`** (TextLabel) — not checked, not an obstacle. `EditorApp._hasCollision`, `TerminalPanel._collides`.
10. **`ComponentRegistry` is single source of truth.** No manual `if (comp.constructor.name === ...)` outside.

## Theme system

`src/theme/`:
- `defaults.js` — `DEFAULT_THEME`, `LCD_COLOR_PRESETS`, `BACKGROUND_PRESETS`
- `themeStore.js` — localStorage
- `Theme.js` — getters (`isLcd`, `getAccentColor`, `applyGlow`, `lineWidth`, `getCableWidth`, `getJackStyle`, `getGridStyle`, ...)
- `currentTheme.js` — singleton + `window.__theme__`

Presets: **lcd** (public, default) / **classic** (dev only, `__APP_IS_DEV__`).
`DEFAULT_THEME.preset = 'lcd'`. `themeStore.load()` falls back `classic → lcd`
in build. `DesignSettingsPanel` hides preset switcher when only one is available.

**All `draw()` use `getCurrentTheme()`.** Jack colors in Classic = `CABLE_COLORS[type]` (never from theme). MiniVU LCD = single accent fill.

## Tauri

- `src-tauri/tauri.conf.json` — `frontendDist: "../dist"`, **no `version` field** (Tauri reads `Cargo.toml`)
- `src-tauri/Cargo.toml` — **`version`** (single source of truth for Tauri)
- `src-tauri/capabilities/default.json` — `windows` must include ALL window labels needing fs (`["main", "editor"]`)
- `src-tauri/src/lib.rs` — plugins (`tauri_plugin_fs`, `tauri_plugin_dialog`)

## Vite

- `server.port: 3000`
- `server.middleware` — `/editor` → `/editor/editor.html`
- `resolve.alias` — `@` → `src`, `@editor` → `editor`
- `build.rollupOptions.input` — `main` + `editor`
- **`plugins: [stableModulesOnly()]`** — build filter (see *Module status*)
- **`public/_redirects`** → `/editor /editor/editor.html 200` (Cloudflare Pages
  rewrite for `/editor`, mirrors dev middleware). `rollupOptions.input` must
  include `editor` for `dist/editor/editor.html` to exist.

## Keyboard shortcuts

**Main:** `Space` (menu) / `Space+drag` (pan) / `Ctrl+wheel` (zoom) / `D` or `В` (Design) / `Delete` / `Escape` / right-click. /  `Ctrl+'` (toggle terminal).

**Editor:** `Ctrl+wheel` / `+` / `-` (zoom) / `0` (reset) / `Escape` / `Delete` / right-click / `Ctrl+S` (code) / `↑`/`↓` (terminal) / `Tab` (4 spaces).

## Development rules (short)

Only non-obvious rules that are easy to violate. Full list → `ARCHITECTURE.md` → *Development rules (short)*.

1. **No `chnset`/`chnget` inside UDO** — parameters via `xin`, indicators via `led_rms`/`mVU_rms` called after module in `instr 1/2`.
2. **Csound names always from `type`/`jsonName`**, never `displayName`/`title`.
3. **No direct `fetch('/api/...')`** — use `libraryStore`.
4. **No top-level `await import()`** in `src/api/index.js`.
5. **All `draw()` use `getCurrentTheme()`**.
6. **`removeModuleFromLayer` searches ALL layers.**
7. **Keyboard shortcuts skip in `<input>`/`<textarea>`/`contentEditable`.**
8. **Component serialization via `ComponentRegistry`** — no manual `if/else` on `constructor.name`.
9. **`params` order = `components[]` order**, never sort.
10. **Grid step = `BASE_STEP_X/Y * multX/multY`.** No hardcoded 20/15.
11. **UDO loading via `_loadUdoByPath()`** — no raw fetch for `user/*`.
12. **`mappingTable` only on `Knob`/`Slider`.**
13. **`MidiManager` never touches Csound directly** — always via `CsoundEngine.midiMessage()`.
14. **MIDI enabled by user click** (`MI`) — never auto-init.
15. **`phasor` frequency = `(sr / ksmps) / bufferSize`**, not `1/bufferSize`.
16. **`tablew` with normalized index needs `ixmode=1`.**
17. **Overlay drawing** via `comp.drawOverlay(ctx)` in separate pass after all panels (`EditorApp.drawOverlays()`, `ModularSystem._renderCables()` overlay loop). Never inside `comp.draw()`.
18. **`Panel.draw()` sets `comp._panelHeight = this.height`** before `comp.draw()` — needed by `PartSelector.getMenuBounds()`.
19. **`PartSelector` requires `this.onChange = null`** in constructor — `ModuleFactory` wraps `onChange` for Csound `setControlChannel`.
20. **`indicator`** requires `sourceComponentId` pointing to same-module Input/Output. Missing → disabled with warn.
21. **`includes.add('led_rms.txt')` and `includes.add('miniVU.txt')`** in `CsoundGenerator` constructor.
22. **`PatchManager.updateJackConnection` never paints jack with cable's color.**
23. **`BaseJack.originalType`** (immutable), **`.type`** (mutable, variant-applied), **`.bandwidth`** (must match UDO `;@ strict`).
24. **`CABLE_COLORS` and `TYPE_FAMILY` in `src/constants.js`.** No local copies.
25. **Status field is `status`** — colors from `getStatusMeta(status)`. Never hardcode color in UI.
26. **`moduleStatusStore` is separate file** — `getModuleStatus`, `getStatusMeta`, `IS_DEV`. Do not read `status` inline elsewhere.
27. **`ModuleFactory.loadModule(lib, name)`** — the only way to register a module. Sets `definition.library` and `definition.isUser`. On type collision from a different library: console warning, **returns `true`**.
28. **`saveService.saveModule(app, { lib, name })`** — the only save path. Used by Toolbar and Terminal. `generateJsCode()` lives **only** in `saveService.js`.
29. **`libraryStore.createLibrary(name, meta)`** — writes `<lib>/_meta.json` + `<lib>/modules/`. Never overwrites existing `_meta.json`.
30. **No `await import()` inside sync methods.** `PropertiesPanel._renderModuleTab` is synchronous — `getStatusMeta` imported at top.
31. **`reloadUserModules()` → `libraryStore.invalidateCache()` первым делом.**
    Web: `index.html` и `editor.html` — разные вкладки, разные инстансы
    `WebLibraryStore`, разные `_moduleCache`. Без сброса основное окно читает
    старую версию definition из памяти.
32. **`ModuleFactory.loadModule` — `prev.library && prev.library !== lib`**
    (не `prev.library !== lib`). Иначе при `undefined` library у старой
    регистрации перезагрузка того же type из того же lib пропускается.
33. **`refreshPanel` не перезаписывает runtime-состояние компонентов** —
    `value` / `isActive` / `selectedIndex` / `currentIndex` / `connected` /
    `cables` / `csoundChannel` / непустой `csoundName`. Обновляется только
    «описание» (`x/y/labels/mappingTable/jackType/bandwidth/...`).
34. **`csoundGen.removeModule` + `addModule` при hot-reload** — bus'ы
    существующих кабелей (`_cableBusMap[cable.id]`) сохраняются, т.к. привязаны
    к `cable.id`, а не к модулю. Не сбрасывать `_cableBusMap`.
35. **`recomputeVariantUI()` сам триггерит recompile** — не вызывать
    `_recompileDebounced()` перед ним в `reloadUserModules`, иначе двойной ORC.
36. **BPM channel name is `"bpm"`** (literal) — `setChannel('bpm', v)` ↔ `chnget "bpm"` in `instr 5`. No constants on either side.
37. **`instr 5` (BPM poller)** must be scheduled via `generateSco()` — never hardcode `sco` in `CsoundEngine`. Otherwise `i5` silently never starts.
38. **MIDI Learn:** `BaseComponent.midiMapping` (default `null`); `Knob`/`Slider` override `applyMidiValue(0..127)`. `_handleMidiCC` must set `_voiceDirty`/`_fxDirty` after applying (setValue does NOT redraw by itself).
39. **`ConnectorIndex` is assigned ONLY by `ModuleFactory._assignConnectorIndices()`**
    from `definition.inputs` / `definition.outputs` position. Never read it from
    module JS (`ComponentRegistry.serialize` must NOT write it). Never sort jacks
    by `id` in `PatchLoader` — sort by `ConnectorIndex` (fallback `id` for legacy).
40. **`getComponentJsonId()` must use `=== undefined || === null`**, not `!value`
    (`ConnectorIndex = 0` is valid and must not be treated as missing).
41. **`CsoundGenerator.reset()` must re-add base UDOs** (`led_rms.txt`,
    `mVU_rms.txt`) after `includes.clear()`. Otherwise indicators silently lose
    their opcodes after New/Load.
42. **`Splash.openAbout()` ≠ `openSplash()`** — `openAbout` uses
    `{ mode: 'about' }`: no progress bar, `_readyForClose = true` immediately.
    `openSplash` uses `{ mode: 'startup' }`: progress bar, `_readyForClose = false`
    until `setReadyToClose(true)` from `main.js`. Do not break the split — otherwise
    the About splash will hang forever on "Loading…".
43. **`PatchLoader.loadPatch(patchData, opts)` — `opts.onProgress(pct, label)`**
    required for the start patch. Tick after each module (including failed),
    intermediate ticks before cables/stickers/variants, final `(1, 'Ready')`.
    `loadBuiltinPatch(name, opts)` forwards `opts` into `loadPatch`.
44. **`ContextMenu` tree — categories hidden (`display:none`), expanded by
    clicking the root.** No colored dots on categories. Highlight: `hover`
    (#252525, cleared) / `active` (#2a2a2a + border-left #0af, single one via
    `_activeTreeEl`). Patch actions (Load/Save/New/CSD) — **only** in
    `BottomBar`, not in ContextMenu.
45. **No `p4` inside UDO** — `p4` is `0` in opcodes. Pass `voiceId` as an explicit
    trailing `i`-argument (`needsVoiceId: true` → `formatModuleLine` appends it).
    `CodeViewerWindow` auto-generates `i` in `opcode` header + `iVoiceId xin`.
46. **Polyphony bus shift via `_busNumber(localBus, type, voiceId)`** — every bus
    number in `formatModuleLine` (inlets, outlets, converters, taps, LEDs, MiniVU)
    must go through it. `gaL`/`gaR` are global — do NOT shift.
47. **`zakinit` multiplies by `_numVoices`** — `_audioBusCount * N, _controlBusCount * N`.
    Changing `_numVoices` requires `csoundEngine.stop()` + `init()` (not `recompile`).
48. **Scope only for `voice 0`** — `v > 0` gets `; scope: voice 0 only`. Do not
    generate per-voice scope until explicitly needed.
49. **`CsoundEngine` score via `generateSco()`** — never hardcode `sco` in
    `init()` / `recompile()`. `i6` (voice launcher) reads `_numVoices` from
    `CsoundGenerator`.
50. **`-m0` suppress Csound `T/TT/M` output** — `setOption('-m0')` after `-d` in
    `init()` and `recompile()`. Otherwise console floods on every k-block.
51. **All UI/remote commands go through `CommandBus.execute(name, args)`.** No
    ad-hoc `switch` on `msg.cmd` in `main.js` or elsewhere. Short names
    (`play`, `+`, `mv`, …) and long names (`module.add`, `midi.send`, …) are the
    same registry entries.
52. **`CommandDock` holds UI state only** (`_cmdVerbose`, `_pendingConfirm`,
    history). Business state lives in `system` / `csoundEngine` / `commandBus`.
    Do not move logic into the dock — it must work headless (OSC/HTTP).
53. **Module jack `alias` / `isDefault` are runtime-only** — set in
    `components[]`, propagated by `ModuleFactory`, **never** serialized in
    patch JSON (`ComponentRegistry` doesn't touch them). Patch reload restores
    them from `moduleFactory.moduleRegistry[type]`.
    
## Style

- **All `.md` documentation is English-only.** No Russian text in `AI Context.md`,
  `ARCHITECTURE.md`, `CONTRIBUTING.md`, `EDITOR.md`, `TROUBLESHOOTING.md`,
  `TODO.md`, `CSP_API.md`, `README.md`. Code comments are also English-only
  (already covered in *Style*). Russian is only for user-facing chat, never in
  the repo.
- **No "let's try"** — concrete edits. Show diff or full methods.
- **Do not change what wasn't asked about.**
- **Minimal patch.** Ask about goal → clarify files → check `TODO.md` for related issues → propose.
```

