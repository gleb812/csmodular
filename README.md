
# CsModular

A web-based modular synthesizer built with Csound and vanilla JavaScript + Canvas.
A next step of the [pch2csd](https://github.com/gleb812/pch2csd) project.

## Features

- **Audio & control jacks** — auto-switch by connection; `static` jacks keep type (converters in ORC).
- **Module variants** — `;@ variant k/a`, auto-promote on audio-rate cable.
- **MIDI input** (Web MIDI API) → Csound.
- **MIDI Learn** — right-click any knob/slider, move a CC, done.
- **Wavetables** — 128 slots (`1000..1127`), Csound `ftgen` from terminal (`ft`, `ftcopy`, `ftmv`, `ftrm`).
- **Note scheduler** — internal MIDI notes from terminal: one-shot, hold, rhythmic (`n 64 0 1 127`).
- **Tempo transport** — 7-segment BPM display, drag to change, or lock to external **MIDI Clock** (`EXT`).
- **Oscilloscope** (multi-channel), **LED / MiniVU** indicators.
- **Themeable UI** — LCD theme with live editor (`D`).
- **Module browser with category tree** — `Space` opens a two-pane menu: libraries expand into categories, filter chips at the top.
- **Module Editor** (`editor.html`) — IDE-style, protected Csound structure.
- **External control** — HTTP + OSC bridge (`CSP_API.md`) for scripting and remote patching.
- **Command terminal + unified command registry** — right-side terminal (`Ctrl+`` `); OSC, HTTP, and terminal share one command set (`CommandBus`). `+ lfo`, `con 2:out 5:in`, `vol -6db`, `bpm 90`.

## Requirements

**Web:** Node.js 18+, modern browser (Chrome / Firefox / Edge)

**Desktop (Tauri):** Rust, C++ Build Tools (Windows), WebView2 (Win10)

## Install & Run

```bash
git clone git@github.com:gleb812/csmodular.git
cd csmodular
npm install

npm run dev           # web, http://localhost:3000
npx tauri dev         # desktop
npx tauri build       # desktop executable
```

User libraries (desktop) live in `~/Documents/CsModular/libraries/`.

## Keyboard Shortcuts

**Main app**

| Key | Action |
|---|---|
| `Space` | Context menu (add module) |
| `Space + drag` | Pan |
| `Ctrl + wheel` | Zoom around cursor |
| `wheel` / `Shift + wheel` | Vertical / horizontal scroll |
| `D` (or `В`) | Design Settings panel |
| `M` (or `Ь`) | Toggle minimap |
| `Delete` | Delete selected module |
| `Escape` | Deselect / close menus |
| Right-click module / jack / **knob** / empty | Context menus |

**Module Editor**

| Key | Action |
|---|---|
| `Ctrl + wheel`, `+`, `-` | Zoom |
| `0` | Reset zoom (canvas focus) |
| `Delete` | Delete selected component |
| `Ctrl + S` (in code) | Save Csound code |
| `↑` / `↓` (in terminal) | Command history |
| `Tab` (in code) | Insert 4 spaces |

## Command Terminal Examples

?lfo                     inspect module (works before loading)
get 14:*                 read all controls
set 14:2 64              set knob 2 of module 14 to 64
%14:2 cc=74 ch=1         map CC 74 → knob
live 14                  stream control changes to the log
/lfo                     find modules
n 64 0 1 127             internal note (note, delay, dur, vel)
n 64 0 -1 127            hold (no note off)
n -64                    note off
n 60 0 0.2 127 0.5       rhythmic (every 0.5 s)
ft 3 0 0 10 1            wavetable 1003: sine
ftcopy 3 7               copy 1003 → 1007
ftls                     list wavetables

## Project Structure

```
.
├── src/                 # Frontend (main app)
│   ├── api/             # libraryStore — module libraries (web / Tauri)
│   ├── csound/          # CsoundEngine, CsoundGenerator, BusPlanner, MappingTables
│   ├── components/      # UI components (Knob, Slider, LED, MiniVU, ...)
│   ├── managers/        # EventManager, LayerManager, UIManager
│   ├── patch/           # Patch (centralized state), PatchSerializer
│   ├── render/          # Renderer (canvases, animation loop, profiler)
│   ├── debug/           # Console helpers (installDebugHelpers)
│   ├── theme/           # LCD theme
│   ├── commands/        # CommandBus — single registry (OSC / HTTP / terminal)
│   └── ui/              # ContextMenu, DesignSettingsPanel, ScopeWindow, ...
├── editor/              # Module Editor (separate HTML entry)
│   ├── editor.html      # entry point
│   ├── ComponentRegistry.js   # single source of truth for components
│   └── ui/              # DockLayout, Toolbar, PropertiesPanel, TerminalPanel, ...
├── bridge/              # Node.js: HTTP + OSC → WebSocket (external control)
├── public/              # Static assets (libraries, csound modules, tables, backgrounds)
├── src-tauri/           # Tauri (Rust) shell
└── scripts/             # Python utility scripts
```

## Adding Custom Modules

Open the **Module Editor** (`Ed` button in the transport, or `editor.html`),
design the panel, pick a **category**, write the DSP body, save.
Modules appear in `Space → Add Module → 👤 user` immediately.

For **release** (builtin library, in git) and **sharing** (export/import `.js` + `.txt`) —
see **[CONTRIBUTING.md](docs/CONTRIBUTING.md)**.

## Development

```bash
npm run dev         # web only — fast iteration, full DevTools
npx tauri dev       # verify Tauri-specific (fs, native windows)
```
Don't run both — port 3000 is shared.

## Console commands

See compiled Csound code (browser console):
```js
console.log(await modularSystem.csoundGen.generateOrc());
console.log(await modularSystem.csoundGen.generateFullCsd());
```

## Documentation

- **[CONTRIBUTING.md](docs/CONTRIBUTING.md)** — add a module, export, release, share
- **[ARCHITECTURE.md](docs/ARCHITECTURE.md)** — modules, cables, jacks, Csound pipeline
- **[EDITOR.md](docs/EDITOR.md)** — module editor internals
- **[TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)** — known issues, workarounds
- **[TODO.md](docs/TODO.md)** — roadmap
- **[AI_Context.md](docs/AI_Context.md)** — full AI-facing context
- **[CSP_API.md](docs/CSP_API.md)** — HTTP + OSC bridge for external control (OSC, Python, curl)

## Contributing

Issues, PRs, new modules, new themes — all welcome. See **[CONTRIBUTING.md](docs/CONTRIBUTING.md)**.

## Acknowledgments

- [Csound](https://csound.com/)
- [Tauri](https://tauri.app/)
- Canvas API

## License

MIT — see `LICENSE`.

## Author

Gleb Rogozinski — [GitHub](https://github.com/gleb812)
```
