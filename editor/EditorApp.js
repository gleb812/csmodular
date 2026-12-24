// editor/EditorApp.js - обновлённая версия
import {
    deserializeComponents,
    collectPorts,
    createComponent,
    ComponentRegistry,
    hasCollisions,   
    getTypeOf,
} from './ComponentRegistry.js';


import { EditorPanel } from './EditorPanel.js';
import { ModulePropertiesWindow } from './ModulePropertiesWindow.js';
import { CodeViewerWindow } from './CodeViewerWindow.js';
import { ComponentPropertiesWindow } from './ComponentPropertiesWindow.js';
import { showNotification } from './ui/Toast.js';

import { Knob } from '../src/components/Knob.js';
import { ButtonFlat } from '../src/components/ButtonFlat.js';
import { ButtonRadio } from '../src/components/ButtonRadio.js';
import { ButtonIncDec } from '../src/components/ButtonIncDec.js';
import { ButtonText } from '../src/components/ButtonText.js';
import { Slider } from '../src/components/Slider.js';
import { TextLabel } from '../src/components/TextLabel.js';
import { TextField } from '../src/components/TextField.js';
import { TextEdit } from '../src/components/TextEdit.js';
import { LevelShift } from '../src/components/LevelShift.js';
import { LED } from '../src/components/LED.js';
import { Input } from '../src/components/Input.js';
import { Output } from '../src/components/Output.js';
import { PartSelector } from '../src/components/PartSelector.js';
import { SVG } from '../src/components/SVG.js';
import { Line } from '../src/components/Line.js';
import { Graph } from '../src/components/Graph.js';
import { MiniVU } from '../src/components/MiniVU.js';
import { MappingTables } from '../src/csound/MappingTables.js';

const GRID_UNITS = {
    X: 260,
    Y: 15
};

const MIN_GRID_WIDTH = 1;
const MIN_GRID_HEIGHT = 1;

export class EditorApp {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        
        this.width = 1200;
        this.height = 800;
        
        this.zoom = 1;
        this.zoomLevels = [1, 2, 3];
        this.currentZoomIndex = 0;
        
        this.module = null;
        this.components = [];
        this.selectedComponent = null;
        this.resizingCorner = null;
        
        this.draggingNewComponent = null;      // Компонент который перетаскиваем
        this.draggingNewComponentType = null;  // Тип компонента
        this.isDraggingNewComponent = false;
        this.dropValid = false;                // Можно ли бросить
        this.dropTargetModule = null;          // Целевой модуль
        this.draggingExistingComponent = null;
        // ── Multi-selection ──────────────────────────────────
        this.selectedComponents = new Set();   // Set<EditorPanel> (primary = selectedComponent)
        // ── Collision settings ───────────────────────────────
        this.collisionPadding = this._loadNumber('csmodular:editor-collision-padding', 4);
        this.allowOverlap     = this._loadBool('csmodular:editor-allow-overlap', false);
        // ── Guides ────────────────────────────────────────────
        this.guides = { v: [], h: [] };        // мировые px относительно module.x/y
        this.maxGuidesPerAxis = this._loadNumber('csmodular:editor-max-guides', 5);
        this.draggingGuide = null;             // { axis: 'v'|'h', index, isNew }
        this.hoveredGuide = null;              // { axis, index }
        this._activeSnapGuides = [];           // для подсветки при снапе
        // ── Snap ──────────────────────────────────────────────
        this.snapRadius = this._loadNumber('csmodular:editor-snap-radius', 6);
        this._guidesKey = null;                // текущий ключ в localStorage

        this.dragOffsetX = 0;
        this.dragOffsetY = 0;
        this.dragStartRelX = 0;
        this.dragStartRelY = 0;
        
        this.offsetX = 0;
        this.offsetY = 0;
        this.isPanning = false;
        this.panStartX = 0;
        this.panStartY = 0;
        this.panStartOffsetX = 0;
        this.panStartOffsetY = 0;

        this.snapEnabled = true;
        this.snapGridSize = 5; // размер ячейки микросетки в пикселях
        this.showMicroGrid = true;

        // uiManager создаётся в editor.js (EditorUIManager)
        // до этого — заглушка для showNotification (код в animate/setupEvents)
        this.uiManager = { showNotification, updateZoomInfo: () => {} };

        this.propertiesWindow = new ModulePropertiesWindow(this);
        this.codeViewerWindow = new CodeViewerWindow(this);
        this.componentPropertiesWindow = new ComponentPropertiesWindow(this);

        // ⚠️ Эти окна больше не отображаются, но их API (saveModule, _showMappingBrowser)
        //    используется новыми панелями.
        this.propertiesWindow.hide();
        this.componentPropertiesWindow.hide();

        // Убираем их DOM из body (если был добавлен)
        if (this.propertiesWindow.windowElement?.parentNode) {
            this.propertiesWindow.windowElement.parentNode.removeChild(
                this.propertiesWindow.windowElement
            );
        }
        if (this.componentPropertiesWindow.windowElement?.parentNode) {
            this.componentPropertiesWindow.windowElement.parentNode.removeChild(
                this.componentPropertiesWindow.windowElement
            );
        }
        // ⭐ Mapping tables (для редактора)
        this.mappingTables = new MappingTables();
        this.mappingTables.load();
        this.createDefaultModule();
        this.animate();
        this.setupEvents();
    }

    setupCanvas() {
        // Размеры canvas теперь берутся из контейнера (слота dock'а)
        this.canvas.style.display = 'block';
        this.canvas.style.background = '#111';
        this.canvas.style.border = 'none';
        this.canvas.style.position = 'relative';

        this._fitCanvasToContainer();
        this._setupResizeObserver();
    }

    _fitCanvasToContainer() {
        const parent = this.canvas.parentElement;
        if (!parent) return;

        const rect = parent.getBoundingClientRect();
        const w = Math.max(100, Math.floor(rect.width));
        const h = Math.max(100, Math.floor(rect.height));

        if (this.canvas.width === w && this.canvas.height === h) return;

        this.width = w;
        this.height = h;
        this.canvas.width = w;
        this.canvas.height = h;
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;

        // Пересчитать offset модуля относительно нового размера
        if (this.module) {
            this.centerModuleInGrid();
        }
    }

    _setupResizeObserver() {
        if (this._resizeObserver) this._resizeObserver.disconnect();
        this._resizeObserver = new ResizeObserver(() => {
            this._fitCanvasToContainer();
        });
        this._resizeObserver.observe(this.canvas.parentElement);
    }

    createDefaultModule() {
        const gridWidth = 1;
        const gridHeight = 3;
        
        this.module = new EditorPanel(
            0, 0,
            gridWidth * GRID_UNITS.X,
            gridHeight * GRID_UNITS.Y,
            gridWidth,
            gridHeight
        );
        this.module.title = 'New Module';
        this.centerModuleInGrid();
    }

    centerModuleInGrid() {
        if (!this.module) return;
        
        const moduleGridWidth = this.module.gridWidth;
        const moduleGridHeight = this.module.gridHeight;
        
        const totalGridWidth = Math.floor(this.width / GRID_UNITS.X);
        const totalGridHeight = Math.floor(this.height / GRID_UNITS.Y);
        
        let centerGridX = Math.floor((totalGridWidth - moduleGridWidth) / 2);
        let centerGridY = Math.floor((totalGridHeight - moduleGridHeight) / 2);
        
        centerGridX = Math.max(0, centerGridX);
        centerGridY = Math.max(0, centerGridY);
        
        this.module.x = centerGridX * GRID_UNITS.X;
        this.module.y = centerGridY * GRID_UNITS.Y;
        
        const moduleScreenWidth = this.module.width * this.zoom;
        const moduleScreenHeight = this.module.height * this.zoom;
        
        this.offsetX = (this.width - moduleScreenWidth) / 2 - this.module.x * this.zoom;
        this.offsetY = (this.height - moduleScreenHeight) / 2 - this.module.y * this.zoom;
    }

    // ========== ДОБАВЛЕНИЕ КОМПОНЕНТОВ (НОВАЯ ВЕРСИЯ) ==========


// editor/EditorApp.js - обновлённый startDraggingNewComponent()

    startDraggingNewComponent(type, jackType = null) {
        // ⭐ type приходит как ClassName (Knob, Slider, Input, Output, ...)
        
        const def = ComponentRegistry[type];
        if (!def) {
            console.warn('Unknown component type:', type, jackType);
            return;
        }
        const size = def.paletteSize;
        
        // Получаем позицию для спавна
        const panel = document.getElementById('editor-ui-panel');
        let spawnX = 100;
        let spawnY = 100;
        
        if (panel) {
            const rect = panel.getBoundingClientRect();
            const canvasRect = this.canvas.getBoundingClientRect();
            const scaleX = this.width / canvasRect.width;
            const scaleY = this.height / canvasRect.height;
            
            spawnX = (rect.left - canvasRect.left) * scaleX;
            spawnY = (rect.bottom - canvasRect.top) * scaleY + 10;
            
            spawnX = (spawnX - this.offsetX) / this.zoom;
            spawnY = (spawnY - this.offsetY) / this.zoom;
        }
        
        // ⭐ Передаём jackType в createComponentInstance
        const component = this.createComponentInstance(
            type, 
            spawnX - size.width/2, 
            spawnY - size.height/2, 
            size,
            jackType  // ← передаём тип джека
        );
        if (!component) return;
        
        this.draggingNewComponent = component;
        this.draggingNewComponentType = type;
        this.isDraggingNewComponent = true;
        this.dropValid = false;
        this.dropTargetModule = null;
        
        this.components.push(component);
        
        if (this.codeViewerWindow && this.codeViewerWindow.isVisible) {
            this.codeViewerWindow.updateCode();
        }
        
        console.log(`🔄 Started dragging: ${type} (${jackType || 'default'})`);
    }
    // Получает позицию для спавна (рядом с модулем)
    getSpawnPosition(width, height) {
        if (!this.module) {
            return { x: 100, y: 100 };
        }

        // Спавним справа от модуля
        const spawnX = this.module.x + this.module.width + 20;
        const spawnY = this.module.y + 20;
        
        // Проверяем, не выходит ли за пределы canvas
        const maxX = this.width / this.zoom - width;
        const maxY = this.height / this.zoom - height;
        
        return {
            x: Math.min(spawnX, maxX),
            y: Math.min(spawnY, maxY)
        };
    }

    createComponentInstance(type, x, y, size, jackType = null) {
        const opts = { x, y };
        if (type === 'Input' || type === 'Output') {
            opts.jackType = jackType || 'audio';
        }
        
        const component = createComponent(type, opts);
        if (!component) return null;
        
        component.id = this._generateComponentId().toString();
        component.originalID = component.id;
        component.parameterId = parseInt(component.id);
        
        // ⭐ NEW: для auto-size компонентов (TextLabel) НЕ перезаписываем размеры
        const def = ComponentRegistry[type];
        if (!def?.autoSize) {
            component.width = size.width;
            component.height = size.height;
        }
        
        component.parent = this.module;
        component._editorModule = this.module;
        component._isNewDragging = true;

        return component;
    }

    // ⭐ Генератор ID с переиспользованием
    _nextComponentId = 1;
    _availableIds = []; // Список освободившихся ID

    _generateComponentId() {
        // Если есть освободившиеся ID - используем их
        if (this._availableIds.length > 0) {
            // Сортируем по возрастанию и берём минимальный
            this._availableIds.sort((a, b) => a - b);
            return this._availableIds.shift();
        }
        // Иначе выдаём следующий
        return this._nextComponentId++;
    }

    _releaseComponentId(id) {
        // Добавляем ID в список освободившихся
        if (!this._availableIds.includes(id)) {
            this._availableIds.push(id);
            console.log(`🔄 ID ${id} released, available: [${this._availableIds.join(', ')}]`);
        }
    }

    // ⭐ Получить список всех ID компонентов
    _getAllComponentIds() {
        return this.components
            .filter(c => !c._isNewDragging)
            .map(c => parseInt(c.id))
            .filter(id => !isNaN(id))
            .sort((a, b) => a - b);
    }


    // ========== СОБЫТИЯ ==========

    setupEvents() {
        this.canvas.addEventListener('mousedown', (e) => this.onMouseDown(e));
        this.canvas.addEventListener('mousemove', (e) => this.onMouseMove(e));
        this.canvas.addEventListener('mouseup', (e) => this.onMouseUp(e));
        this.canvas.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            this._onContextMenu(e);
        });
        this.canvas.addEventListener('dblclick', (e) => this.onDoubleClick(e));
        
        this.canvas.addEventListener('wheel', (e) => {
            e.preventDefault();
            const rect = this.canvas.getBoundingClientRect();
            const mouseX = (e.clientX - rect.left) * (this.width / rect.width);
            const mouseY = (e.clientY - rect.top) * (this.height / rect.height);
            
            const oldZoom = this.zoom;
            let newZoom;
            
            if (e.deltaY < 0) {
                const nextIndex = Math.min(this.currentZoomIndex + 1, this.zoomLevels.length - 1);
                if (nextIndex === this.currentZoomIndex) return;
                this.currentZoomIndex = nextIndex;
                newZoom = this.zoomLevels[nextIndex];
            } else {
                const prevIndex = Math.max(this.currentZoomIndex - 1, 0);
                if (prevIndex === this.currentZoomIndex) return;
                this.currentZoomIndex = prevIndex;
                newZoom = this.zoomLevels[prevIndex];
            }
            
            this.zoomAroundPoint(mouseX, mouseY, oldZoom, newZoom);
            this.uiManager.updateZoomInfo(newZoom);
        }, { passive: false });
        
        // Pan с средней кнопкой
        this.canvas.addEventListener('mousedown', (e) => {
            if (e.button === 1) {
                e.preventDefault();
                this.isPanning = true;
                this.panStartX = e.clientX;
                this.panStartY = e.clientY;
                this.panStartOffsetX = this.offsetX;
                this.panStartOffsetY = this.offsetY;
                this.canvas.style.cursor = 'grabbing';
            }
        });
        
        document.addEventListener('mousemove', (e) => {
            if (this.isPanning) {
                const dx = e.clientX - this.panStartX;
                const dy = e.clientY - this.panStartY;
                this.offsetX = this.panStartOffsetX + dx;
                this.offsetY = this.panStartOffsetY + dy;
            }
        });
        
        document.addEventListener('mouseup', (e) => {
            if (e.button === 1) {
                this.isPanning = false;
                this.canvas.style.cursor = 'default';
            }
        });
        
        document.addEventListener('keydown', (e) => {
            // ⭐ Не перехватываем клавиши, если фокус в input/textarea
            const target = e.target;
            const isEditable = target.tagName === 'INPUT' ||
                              target.tagName === 'TEXTAREA' ||
                              target.isContentEditable;
            if (isEditable) return;

            if (e.key === 'Delete') {
                const group = this.selectedComponents && this.selectedComponents.size > 0
                    ? Array.from(this.selectedComponents)
                    : (this.selectedComponent ? [this.selectedComponent] : []);
                if (group.length > 0) {
                    for (const c of group) this.removeComponent(c, /*skipNotify*/ true);
                    this.selectedComponents.clear();
                    this.selectedComponent = null;
                    if (this.codeViewerWindow) this.codeViewerWindow.updateCode();   // ⭐
                    this.uiManager.showNotification(`🗑️ Removed ${group.length}`);
                }
            }
            if (e.key === 'Escape' && this.isDraggingNewComponent) {
                this.cancelDraggingNewComponent();
            }
            if (e.key === '=' || e.key === '+') {
                e.preventDefault();
                this.zoomIn();
            }
            if (e.key === '-') {
                e.preventDefault();
                this.zoomOut();
            }
            if (e.key === '0') {
                e.preventDefault();
                this.resetZoom();
            }
        });
    }


    onMouseDown(e) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (this.width / rect.width);
        const y = (e.clientY - rect.top) * (this.height / rect.height);
        
        const worldX = (x - this.offsetX) / this.zoom;
        const worldY = (y - this.offsetY) / this.zoom;
        this._guideDragHint = null;
        // ── Alt+drag: новая направляющая от края модуля ──
        if (e.altKey && this.module) {
            const m = this.module;
            const edge = 8 / this.zoom;   // радиус захвата края
            let axis = null;
            if (Math.abs(worldX - m.x) < edge || Math.abs(worldX - (m.x + m.width)) < edge) {
                axis = 'v';
            } else if (Math.abs(worldY - m.y) < edge || Math.abs(worldY - (m.y + m.height)) < edge) {
                axis = 'h';
            }
            if (axis) {
                const pos = axis === 'v' ? (worldX - m.x) : (worldY - m.y);
                this.draggingGuide = {
                    axis, index: -1,
                    pos: Math.round(pos),
                    isNew: true,
                    grabOffset: 0
                };
                this.canvas.style.cursor = axis === 'v' ? 'ew-resize' : 'ns-resize';
                return;
            }
        }

        // ── Захват существующей направляющей ──
        if (this.module) {
            const m = this.module;
            const eps = 4 / this.zoom;
            // сначала вертикальные
            for (let i = 0; i < this.guides.v.length; i++) {
                // ⭐ пропускаем ту, что сейчас перетаскивается (рисуется отдельно ниже)
                if (this.draggingGuide && !this.draggingGuide.isNew &&
                    this.draggingGuide.axis === 'v' && this.draggingGuide.index === i) {
                    continue;
                }
                const gx = m.x + this.guides.v[i];
                if (Math.abs(worldX - gx) < eps) {
                    this.draggingGuide = {
                        axis: 'v',
                        index: i,
                        pos: this.guides.v[i],
                        isNew: false,
                        grabOffset: worldX - gx   // ⭐ смещение курсора от линии
                    };
                    this.canvas.style.cursor = 'ew-resize';
                    return;
                }
            }
            for (let i = 0; i < this.guides.h.length; i++) {
                const gy = m.y + this.guides.h[i];
                if (Math.abs(worldY - gy) < eps) {
                    this.draggingGuide = {
                        axis: 'h',
                        index: i,
                        pos: this.guides.h[i],
                        isNew: false,
                        grabOffset: worldY - gy   // ⭐
                    };
                    this.canvas.style.cursor = 'ns-resize';
                    return;
                }
            }
        }

        for (const comp of this.components) {
            if (comp._isNewDragging) continue;
            if (typeof comp.closeIfClickOutside === 'function') {
                comp.closeIfClickOutside(worldX, worldY);
            }
        }
        
        if (this.isDraggingNewComponent) return;
        
        if (this.module && this.module.isOnResizeCorner(worldX, worldY)) {
            this.resizingCorner = {
                startX: worldX,
                startY: worldY,
                startGridWidth: this.module.gridWidth,
                startGridHeight: this.module.gridHeight
            };
            return;
        }
        
        // ⭐ Check components for dragging
        for (let i = this.components.length - 1; i >= 0; i--) {
            const comp = this.components[i];
            if (comp._isNewDragging) continue;

            let isInside = false;
            if (typeof comp.isPointInside === 'function')      isInside = comp.isPointInside(worldX, worldY);
            else if (typeof comp.contains === 'function')      isInside = comp.contains(worldX, worldY);

            if (!isInside) continue;

            // ── Shift+click: toggle в мультивыделении ──
            if (e.shiftKey) {
                if (this.selectedComponents.has(comp)) {
                    this.selectedComponents.delete(comp);
                    if (this.selectedComponent === comp) this.selectedComponent = null;
                } else {
                    this.selectedComponents.add(comp);
                    this.selectedComponent = comp;          // primary для Properties
                    if (this.propertiesPanel) this.propertiesPanel.setTab('component');
                }
                return;   // не начинаем drag на shift+click
            }

            // ── Обычный click ──
            if (!this.selectedComponents.has(comp)) {
                // клик по невыделенному — сбрасываем сет, выбираем один
                this.selectedComponents.clear();
                this.selectedComponents.add(comp);
            }
            // если comp уже в сете — тащим всю группу, сет не трогаем

            this.selectedComponent = comp;
            this.draggingExistingComponent = comp;

            if (this.propertiesPanel) this.propertiesPanel.setTab('component');

            // ⭐ Снимок стартовых позиций для всей группы
            this._dragStartPositions = new Map();
            for (const c of this.selectedComponents) {
                this._dragStartPositions.set(c, { relX: c.relX, relY: c.relY });
            }

            this.dragOffsetX = worldX - comp.x;
            this.dragOffsetY = worldY - comp.y;
            this.dragStartRelX = comp.relX;
            this.dragStartRelY = comp.relY;

            // Z-order — поднять всю группу
            if (!this._zOrder) this._zOrder = [];
            for (const c of this.selectedComponents) {
                const zi = this._zOrder.indexOf(c);
                if (zi > -1) this._zOrder.splice(zi, 1);
                this._zOrder.push(c);
            }

            return;
        }

        // клик по пустому месту модуля — сброс выделения
        if (this.module && this.module.isInside(worldX, worldY)) {
            this.selectedComponent = null;
            this.selectedComponents.clear();
            if (this.componentPropertiesWindow) this.componentPropertiesWindow.hide();
        }
        
        if (this.module && this.module.isInside(worldX, worldY)) {
            this.selectedComponent = null;
            if (this.componentPropertiesWindow) {
                this.componentPropertiesWindow.hide();
            }
        }
    }

    onMouseMove(e) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (this.width / rect.width);
        const y = (e.clientY - rect.top) * (this.height / rect.height);

        const worldX = (x - this.offsetX) / this.zoom;
        const worldY = (y - this.offsetY) / this.zoom;

        // ===== DRAG НАПРАВЛЯЮЩЕЙ =====
        if (this.draggingGuide) {
            const m = this.module;
            const g = this.draggingGuide;
            // ⭐ учитываем смещение захвата, чтобы линия не прыгала к курсору
            const raw = g.axis === 'v'
                ? (worldX - m.x - g.grabOffset)
                : (worldY - m.y - g.grabOffset);
            let pos = Math.round(raw);
            const max = g.axis === 'v' ? m.width : m.height;
            pos = Math.max(0, Math.min(max, pos));

            // снап самой направляющей к краям/центрам компонентов
            if (this.snapRadius > 0) {
                const r = this.snapRadius / this.zoom;
                const candidates = [];
                for (const c of this.components) {
                    if (c._isNewDragging) continue;
                    if (g.axis === 'v') {
                        const cx = c.relX ?? 0, cw = c.width ?? 0;
                        candidates.push(cx, cx + cw / 2, cx + cw);
                    } else {
                        const cy = c.relY ?? 0, ch = c.height ?? 0;
                        candidates.push(cy, cy + ch / 2, cy + ch);
                    }
                }
                candidates.push(0, max / 2, max);
                let best = pos, bestD = Infinity;
                for (const cand of candidates) {
                    const d = cand - pos;
                    if (Math.abs(d) < bestD && Math.abs(d) <= r) {
                        bestD = Math.abs(d);
                        best = Math.round(cand);
                    }
                }
                pos = best;
            }
            g.pos = pos;

            // ⭐ Показываем координату рядом с курсором
            this._guideDragHint = {
                x: worldX, y: worldY,
                text: g.axis === 'v' ? `X: ${pos}` : `Y: ${pos}`
            };

            this.canvas.style.cursor = g.axis === 'v' ? 'ew-resize' : 'ns-resize';
            return;
        }

        // ===== РЕСАЙЗ МОДУЛЯ =====
        if (this.resizingCorner) {
            const dx = worldX - this.resizingCorner.startX;
            const dy = worldY - this.resizingCorner.startY;

            let newGridWidth = 1;
            let newGridHeight = Math.round(
                (this.resizingCorner.startGridHeight * GRID_UNITS.Y + dy) / GRID_UNITS.Y
            );
            newGridWidth = Math.max(MIN_GRID_WIDTH, newGridWidth);
            newGridHeight = Math.max(MIN_GRID_HEIGHT, newGridHeight);
            this.module.resize(newGridWidth, newGridHeight);

            if (this.propertiesPanel && this.propertiesPanel.activeTab === 'module') {
                this.propertiesPanel._render();
            }

            for (const comp of this.components) {
                if (comp._isNewDragging) continue;
                if (comp.x + comp.width > this.module.x + this.module.width) {
                    comp.x = this.module.x + this.module.width - comp.width;
                    if (comp.relX !== undefined) comp.relX = comp.x - this.module.x;
                }
                if (comp.y + comp.height > this.module.y + this.module.height) {
                    comp.y = this.module.y + this.module.height - comp.height;
                    if (comp.relY !== undefined) comp.relY = comp.y - this.module.y;
                }
            }
            return;
        }

        // ===== DRAG СУЩЕСТВУЮЩЕГО КОМПОНЕНТА / ГРУППЫ =====
        if (this.draggingExistingComponent) {
            const comp = this.draggingExistingComponent;

            let newX = worldX - this.dragOffsetX;
            let newY = worldY - this.dragOffsetY;

            if (this.snapEnabled) {
                newX = Math.round(newX / this.snapGridSize) * this.snapGridSize;
                newY = Math.round(newY / this.snapGridSize) * this.snapGridSize;
            }

            newX = Math.max(this.module.x, Math.min(this.module.x + this.module.width  - comp.width,  newX));
            newY = Math.max(this.module.y, Math.min(this.module.y + this.module.height - comp.height, newY));

            // ⭐ SNAP: bbox группы (или одиночного) → направляющие / края / модуль
            const groupArr = Array.from(
                this.selectedComponents.size > 0 ? this.selectedComponents : [comp]
            );
            const propRelX = newX - this.module.x;
            const propRelY = newY - this.module.y;

            let bboxX, bboxY, bboxW, bboxH;
            if (groupArr.length === 1) {
                bboxX = propRelX;
                bboxY = propRelY;
                bboxW = comp.width;
                bboxH = comp.height;
            } else {
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const c of groupArr) {
                    const cx = c.relX ?? 0;
                    const cy = c.relY ?? 0;
                    if (cx < minX) minX = cx;
                    if (cy < minY) minY = cy;
                    if (cx + c.width  > maxX) maxX = cx + c.width;
                    if (cy + c.height > maxY) maxY = cy + c.height;
                }
                const dxPrimary = propRelX - (comp.relX ?? 0);
                const dyPrimary = propRelY - (comp.relY ?? 0);
                bboxX = minX + dxPrimary;
                bboxY = minY + dyPrimary;
                bboxW = maxX - minX;
                bboxH = maxY - minY;
            }

            const exclude = new Set(groupArr);
            const snapped = this._snapBBox(
                { x: bboxX, y: bboxY, w: bboxW, h: bboxH },
                exclude
            );
            newX += snapped.x - bboxX;
            newY += snapped.y - bboxY;

            // повторный clamp после снапа
            newX = Math.max(this.module.x, Math.min(this.module.x + this.module.width  - comp.width,  newX));
            newY = Math.max(this.module.y, Math.min(this.module.y + this.module.height - comp.height, newY));

            const dx = newX - comp.x;
            const dy = newY - comp.y;

            for (const c of this.selectedComponents) {
                if (c === comp) continue;
                c.x += dx;
                c.y += dy;
            }
            comp.x = newX;
            comp.y = newY;

            let anyCollision = false;
            for (const c of this.selectedComponents) {
                c.x = Math.max(this.module.x, Math.min(this.module.x + this.module.width  - c.width,  c.x));
                c.y = Math.max(this.module.y, Math.min(this.module.y + this.module.height - c.height, c.y));
                c.relX = c.x - this.module.x;
                c.relY = c.y - this.module.y;
                if (this._hasCollision(c)) anyCollision = true;
            }

            this._activeSnapGuides = snapped.hits;
            this.canvas.style.cursor = anyCollision ? 'not-allowed' : 'grabbing';
            return;
        }

        // ===== DRAG-AND-DROP НОВОГО КОМПОНЕНТА =====
        if (this.isDraggingNewComponent && this.draggingNewComponent) {
            const comp = this.draggingNewComponent;

            let newX = worldX - comp.width / 2;
            let newY = worldY - comp.height / 2;

            if (this.snapEnabled) {
                newX = Math.round(newX / this.snapGridSize) * this.snapGridSize;
                newY = Math.round(newY / this.snapGridSize) * this.snapGridSize;
            }

            // ⭐ SNAP для нового компонента
            const propRelX = newX - this.module.x;
            const propRelY = newY - this.module.y;
            const snapped = this._snapBBox(
                { x: propRelX, y: propRelY, w: comp.width, h: comp.height },
                new Set()
            );
            comp.x = this.module.x + snapped.x;
            comp.y = this.module.y + snapped.y;
            this._activeSnapGuides = snapped.hits;

            const isInsideModule = this.module &&
                comp.x >= this.module.x &&
                comp.x + comp.width  <= this.module.x + this.module.width &&
                comp.y >= this.module.y &&
                comp.y + comp.height <= this.module.y + this.module.height;

            this.dropValid = isInsideModule && !this._hasCollision(comp);
            this.dropTargetModule = isInsideModule ? this.module : null;
            this.canvas.style.cursor = this.dropValid ? 'copy' : 'not-allowed';
            return;
        }

        // ===== ХОВЕР НАД КОМПОНЕНТАМИ =====
        for (const comp of this.components) {
            if (comp._isNewDragging) continue;
            if (typeof comp.handleMouseMove === 'function') {
                comp.handleMouseMove(worldX, worldY);
            }
        }

        let cursorChanged = false;
        for (let i = this.components.length - 1; i >= 0; i--) {
            const comp = this.components[i];
            if (comp._isNewDragging) continue;

            let isInside = false;
            if (typeof comp.isPointInside === 'function')      isInside = comp.isPointInside(worldX, worldY);
            else if (typeof comp.contains === 'function')      isInside = comp.contains(worldX, worldY);

            if (isInside) {
                this.canvas.style.cursor = 'grab';
                cursorChanged = true;
                break;
            }
        }

        // ===== ХОВЕР НАД НАПРАВЛЯЮЩИМИ =====
        if (this.module && !this.draggingGuide && !this.resizingCorner &&
            !this.draggingExistingComponent && !this.isDraggingNewComponent) {
            const m = this.module;
            const eps = 4 / this.zoom;
            let hovered = null;

            // вертикальные
            for (let i = 0; i < this.guides.v.length; i++) {
                const gx = m.x + this.guides.v[i];
                if (Math.abs(worldX - gx) < eps) {
                    hovered = { axis: 'v', index: i };
                    break;
                }
            }
            // горизонтальные
            if (!hovered) {
                for (let i = 0; i < this.guides.h.length; i++) {
                    const gy = m.y + this.guides.h[i];
                    if (Math.abs(worldY - gy) < eps) {
                        hovered = { axis: 'h', index: i };
                        break;
                    }
                }
            }

            this.hoveredGuide = hovered;

            if (hovered) {
                this.canvas.style.cursor = hovered.axis === 'v' ? 'ew-resize' : 'ns-resize';
                return;   // ⭐ не даём сбросить курсор на 'default' ниже
            }
        }

        if (!cursorChanged && !this.isDraggingNewComponent && !this.draggingExistingComponent) {
            this.canvas.style.cursor = 'default';
        }
    }

    async _onContextMenu(e) {
        const { showCanvasContextMenu, showComponentContextMenu } = await import('./ui/ModuleContextMenu.js');

        const rect = this.canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (this.width / rect.width);
        const y = (e.clientY - rect.top) * (this.height / rect.height);

        const worldX = (x - this.offsetX) / this.zoom;
        const worldY = (y - this.offsetY) / this.zoom;

        // right-click по направляющей → удалить
        if (this.module) {
            const m = this.module;
            const eps = 4 / this.zoom;
            for (let i = 0; i < this.guides.v.length; i++) {
                const gx = m.x + this.guides.v[i];
                if (Math.abs(worldX - gx) < eps) {
                    e.preventDefault();
                    if (confirm(`Delete vertical guide @ ${this.guides.v[i]}?`)) {
                        this.removeGuide('v', i);
                    }
                    return;
                }
            }
            for (let i = 0; i < this.guides.h.length; i++) {
                const gy = m.y + this.guides.h[i];
                if (Math.abs(worldY - gy) < eps) {
                    e.preventDefault();
                    if (confirm(`Delete horizontal guide @ ${this.guides.h[i]}?`)) {
                        this.removeGuide('h', i);
                    }
                    return;
                }
            }
        }

        // Ищем компонент под курсором (topmost first)
        for (let i = this.components.length - 1; i >= 0; i--) {
            const comp = this.components[i];
            if (comp._isNewDragging) continue;

            let isInside = false;
            if (typeof comp.isPointInside === 'function') {
                isInside = comp.isPointInside(worldX, worldY);
            } else if (typeof comp.contains === 'function') {
                isInside = comp.contains(worldX, worldY);
            }

            if (isInside) {
                showComponentContextMenu(this, comp, e.clientX, e.clientY);
                return;
            }
        }

        // Не на компоненте → меню canvas
        showCanvasContextMenu(this, e.clientX, e.clientY);
    }

    /**
     * Переименовать opcode в DSP-коде, чтобы он совпадал с module.title.
     * Патчит ТОЛЬКО первую строку `opcode <name>, …` (m-флаг, без g).
     * Не трогает xin / zaw / zkw / endop — они не содержат имени opcode.
     *
     * @param {string} dspCode
     * @param {string} newName — обычно module.title (уже санитайзнутый)
     * @returns {string}
     */
    _syncOpcodeName(dspCode, newName) {
        if (!dspCode || !newName) return dspCode;

        // Уже совпадает?
        const m = dspCode.match(/^\s*opcode\s+([A-Za-z_][A-Za-z0-9_]*)\s*,/m);
        if (!m) return dspCode;              // нет opcode — нечего менять
        if (m[1] === newName) return dspCode; // уже правильно

        // Санитайз: Csound-идентификатор
        let safe = String(newName).replace(/[^a-zA-Z0-9_]/g, '_');
        if (/^[0-9]/.test(safe)) safe = '_' + safe;
        if (!safe) return dspCode;

        return dspCode.replace(
            /^(\s*opcode\s+)([A-Za-z_][A-Za-z0-9_]*)(\s*,)/m,
            `$1${safe}$3`
        );
    }

    restoreModuleFromData(moduleData, dspCode) {
        // ⭐ 1. Очищаем текущее состояние
        this.components = [];
        this._zOrder = [];
        this.selectedComponent = null;
        this._nextComponentId = 1;
        this._availableIds = [];
        this.selectedComponents = new Set();
        this._dragStartPositions = null;
        this.guides = { v: [], h: [] };
        this._guidesKey = null;
        this.draggingGuide = null;
        this.loadGuides();
        this._activeSnapGuides = [];
        
        // ⭐ 2. Восстанавливаем размеры модуля
        const gridWidth = moduleData.gridWidth || 1;
        const gridHeight = moduleData.gridHeight || 3;
        
        this.module.gridWidth = gridWidth;
        this.module.gridHeight = gridHeight;
        this.module.width = gridWidth * GRID_UNITS.X;
        this.module.height = gridHeight * GRID_UNITS.Y;
        this.module.title = moduleData.displayName || moduleData.type || 'Module';
        this.module.category = moduleData.category || 'custom';
        this.module.status = moduleData.status || 'dev';   // ⭐ NEW
        // ⭐ Цвет модуля из данных
        if (moduleData.customColor) {
            this.module.customColor = moduleData.customColor;
        } else {
            this.module.customColor = null;
        }

        const components = moduleData.components || [];
        const restored = deserializeComponents(components, { module: this.module });
        
        for (const component of restored) {
            this.components.push(component);
            
            // Обновляем счётчик ID
            const id = parseInt(component.id);
            if (!isNaN(id) && id >= this._nextComponentId) {
                this._nextComponentId = id + 1;
            }
        }
        this._zOrder = [...this.components];
        // ⭐ 4. Центрируем модуль на экране
        this.centerModuleInGrid();
        
        // ⭐ 5. Загружаем DSP-код в CodeViewerWindow
        if (this.codeViewerWindow) {
            const cv = this.codeViewerWindow;

            let code;
            if (dspCode) {
                // ⭐ Синхронизировать имя opcode с module.title
                code = this._syncOpcodeName(dspCode, this.module.title);
                this.module._userCsoundCode = code;
            } else {
                code = cv.generateCsoundCode();
            }

            cv.codeContent = code;
            cv.editor.value = code;
            cv.isDirty = false;
            cv._lastValidBody = null;
            cv.updateStatus('saved');

            // 1. Эталон (нужен для сверки в onEditorInput)
            cv._rebuildStructure();

            // 2. Кэш по фактическому editor.value (dspCode может быть длиннее эталона)
            const fresh = cv._rebuildStructureFromCurrent();
            if (fresh) cv._structureCache = fresh;

            // 3. UI
            cv._updateGutter();
            cv._updateHighlight();
        }
        
        // ⭐ 6. Обновляем PropertiesWindow
        if (this.propertiesWindow && this.propertiesWindow.isVisible) {
            this.propertiesWindow.show();
        }

    }

    _createComponentFromData(compData) {
        const result = deserializeComponents([compData], { module: this.module });
        return result[0] || null;
    }

    onMouseUp(e) {
        if (this.draggingGuide) {
            const g = this.draggingGuide;
            const pos = g.pos;
            if (g.isNew) {
                if (this.addGuide(g.axis, pos)) {
                    this.uiManager.showNotification(
                        `📏 ${g.axis === 'v' ? 'Vertical' : 'Horizontal'} guide @ ${pos}`
                    );
                }
            } else {
                // ⭐ обновить существующую
                const list = this.guides[g.axis];
                if (list && g.index >= 0 && g.index < list.length) {
                    // если позиция не изменилась — ничего не делаем
                    if (list[g.index] !== pos) {
                        list[g.index] = pos;
                        // ⭐ пересортировка + пересчёт index не нужен, т.к. draggingGuide сбрасывается
                        list.sort((a, b) => a - b);
                        this.saveGuides();
                        this.uiManager.showNotification(
                            `📏 ${g.axis === 'v' ? 'Vertical' : 'Horizontal'} guide moved @ ${pos}`
                        );
                    }
                }
            }
            this.draggingGuide = null;
            this._guideDragHint = null;
            this.canvas.style.cursor = 'default';
            return;
        }
        // ===== ЗАВЕРШЕНИЕ DRAG-AND-DROP НОВОГО КОМПОНЕНТА =====
        if (this.isDraggingNewComponent && this.draggingNewComponent) {
            if (this.dropValid && this.dropTargetModule) {
                // Фиксируем компонент внутри модуля
                const comp = this.draggingNewComponent;
                
                // Сохраняем относительные координаты
                comp.relX = comp.x - this.module.x;
                comp.relY = comp.y - this.module.y;
                comp.parent = this.module;
                comp._editorModule = this.module;
                comp._isNewDragging = false;

                if (this.codeViewerWindow && this.codeViewerWindow.isVisible) {
                    this.codeViewerWindow.updateCode();
                }
                
                console.log(`✅ Component placed at (${comp.relX}, ${comp.relY})`);
                this.uiManager.showNotification(`✅ ${this.draggingNewComponentType} placed`);
            } else {
                // Удаляем компонент если не в зоне
                const index = this.components.indexOf(this.draggingNewComponent);
                if (index > -1) {
                    this.components.splice(index, 1);
                }
                this.uiManager.showNotification('❌ Placement cancelled');
            }
            
            // Сбрасываем состояние
            this.isDraggingNewComponent = false;
            this.draggingNewComponent = null;
            this.draggingNewComponentType = null;
            this.dropValid = false;
            this.dropTargetModule = null;
            this.canvas.style.cursor = 'default';
        }
        
        // ===== ЗАВЕРШЕНИЕ ПЕРЕТАСКИВАНИЯ СУЩЕСТВУЮЩЕГО КОМПОНЕНТА =====
        if (this.draggingExistingComponent) {
            const comp = this.draggingExistingComponent;
            const group = Array.from(this.selectedComponents);
            if (group.length === 0) group.push(comp);

            // Валидность: все внутри модуля
            const allInside = group.every(c =>
                c.x >= this.module.x &&
                c.x + c.width  <= this.module.x + this.module.width &&
                c.y >= this.module.y &&
                c.y + c.height <= this.module.y + this.module.height
            );

            // Коллизии: только между членами группы и внешними
            const groupSet = new Set(group);
            let hasCollision = false;
            if (!this.allowOverlap) {
                for (const c of group) {
                    if (!hasCollisions(c)) continue;
                    const pad = this.collisionPadding || 0;
                    for (const other of this.components) {
                        if (other === c || other._isNewDragging) continue;
                        if (groupSet.has(other)) continue;   // внутри группы не конфликтуем
                        if (!hasCollisions(other)) continue;
                        if (c.x - pad < other.x + other.width &&
                            c.x + c.width + pad > other.x &&
                            c.y - pad < other.y + other.height &&
                            c.y + c.height + pad > other.y) {
                            hasCollision = true; break;
                        }
                    }
                    if (hasCollision) break;
                }
            }

            if (!allInside || hasCollision) {
                // откат всей группы к снимку
                if (this._dragStartPositions) {
                    for (const [c, pos] of this._dragStartPositions) {
                        c.relX = pos.relX;
                        c.relY = pos.relY;
                        c.x = this.module.x + pos.relX;
                        c.y = this.module.y + pos.relY;
                    }
                }
                if (!allInside)      this.uiManager.showNotification('⚠️ Group returned - outside module');
                else if (hasCollision) this.uiManager.showNotification('⚠️ Group returned - collision detected');
            } else {
                // фиксируем rel (уже обновлены в onMouseMove)
                for (const c of group) {
                    c.relX = c.x - this.module.x;
                    c.relY = c.y - this.module.y;
                }
                this.uiManager.showNotification(
                    group.length > 1 ? `✅ Group moved (${group.length})` : '✅ Component moved'
                );
            }

            this.draggingExistingComponent = null;
            this._dragStartPositions = null;
            this.dragOffsetX = 0;
            this.dragOffsetY = 0;
            this.dragStartRelX = 0;
            this.dragStartRelY = 0;
            this.canvas.style.cursor = 'default';
        }

        this._activeSnapGuides = [];
        // ===== ЗАВЕРШЕНИЕ РЕСАЙЗА =====
        this.resizingCorner = null;
    }

    // Отмена перетаскивания
    cancelDraggingNewComponent() {
        if (this.isDraggingNewComponent && this.draggingNewComponent) {
            const index = this.components.indexOf(this.draggingNewComponent);
            if (index > -1) {
                this.components.splice(index, 1);
            }
            
            this.isDraggingNewComponent = false;
            this.draggingNewComponent = null;
            this.draggingNewComponentType = null;
            this.dropValid = false;
            this.dropTargetModule = null;
            this.canvas.style.cursor = 'default';
            
            this.uiManager.showNotification('❌ Placement cancelled');
        }
    }

    onDoubleClick(e) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (this.width / rect.width);
        const y = (e.clientY - rect.top) * (this.height / rect.height);
        
        const worldX = (x - this.offsetX) / this.zoom;
        const worldY = (y - this.offsetY) / this.zoom;
        
        // Проверяем двойной клик по компоненту
        for (let i = this.components.length - 1; i >= 0; i--) {
            const comp = this.components[i];
            if (comp._isNewDragging) continue;
            
            let isInside = false;
            if (typeof comp.isPointInside === 'function') {
                isInside = comp.isPointInside(worldX, worldY);
            } else if (typeof comp.contains === 'function') {
                isInside = comp.contains(worldX, worldY);
            }
            
            if (isInside) {
                // TextEdit — встроенное редактирование
                if (comp.constructor.name === 'TextEdit' && typeof comp.startEditing === 'function') {
                    comp.startEditing();
                    this.uiManager.showNotification('✏️ Editing text');
                    return;
                }

                // ⭐ TextLabel — редактирование текста через prompt
                if (comp.constructor.name === 'TextLabel') {
                    const current = comp.text ?? '';
                    const next = prompt('Label text:', current);
                    if (next !== null && next !== current) {
                        comp.text = next;
                        if (typeof comp.updateDimensions === 'function') {
                            comp.updateDimensions();
                        }
                        // ⚠️ Лейбл не идёт в Csound, updateCode() не обязателен,
                        //    но если лейбл отображается в коде — вызываем
                        if (this.codeViewerWindow) this.codeViewerWindow.updateCode();
                        this.uiManager.showNotification(`📝 Label: "${next}"`);
                    }
                    return;
                }

                return;
            }
        }
        
        // Двойной клик по модулю
        if (this.module && this.module.isInside(worldX, worldY)) {
            this.editModuleTitle();
        }
    }

    editModuleTitle() {
        if (!this.module) return;
        const currentTitle = this.module.title;
        const newTitle = prompt('Enter module name:', currentTitle);
        if (newTitle === null || newTitle.trim() === '') return;

        let name = newTitle.trim().replace(/\s/g, '');
        if (/^[0-9]/.test(name)) name = 'M' + name;
        name = name.replace(/[^a-zA-Z0-9_]/g, '');
        if (!name) name = 'NewModule';

        this.setModuleTitle(name);
        this.uiManager.showNotification(`📝 Module renamed to: ${name}`);
    }

    // ========== ZOOM ==========

    setZoom(level) {
        const oldZoom = this.zoom;
        const newZoom = level;
        
        if (this.module) {
            const centerX = this.module.x + this.module.width / 2;
            const centerY = this.module.y + this.module.height / 2;
            
            const screenCenterX = centerX * oldZoom + this.offsetX;
            const screenCenterY = centerY * oldZoom + this.offsetY;
            
            this.zoom = newZoom;
            this.offsetX = screenCenterX - centerX * newZoom;
            this.offsetY = screenCenterY - centerY * newZoom;
        } else {
            this.zoom = newZoom;
        }
        
        this.uiManager.updateZoomInfo(newZoom);
    }

    zoomIn() {
        const nextIndex = Math.min(this.currentZoomIndex + 1, this.zoomLevels.length - 1);
        if (nextIndex !== this.currentZoomIndex) {
            this.currentZoomIndex = nextIndex;
            this.setZoom(this.zoomLevels[nextIndex]);
        }
    }

    zoomOut() {
        const prevIndex = Math.max(this.currentZoomIndex - 1, 0);
        if (prevIndex !== this.currentZoomIndex) {
            this.currentZoomIndex = prevIndex;
            this.setZoom(this.zoomLevels[prevIndex]);
        }
    }

    resetZoom() {
        this.currentZoomIndex = 0;
        this.zoom = 1;
        this.offsetX = 0;
        this.offsetY = 0;
        this.centerModuleInGrid();
        this.uiManager.updateZoomInfo(1);
    }

    zoomAroundPoint(screenX, screenY, oldZoom, newZoom) {
        const worldX = (screenX - this.offsetX) / oldZoom;
        const worldY = (screenY - this.offsetY) / oldZoom;
        this.zoom = newZoom;
        this.offsetX = screenX - worldX * newZoom;
        this.offsetY = screenY - worldY * newZoom;
    }

    // ========== УПРАВЛЕНИЕ КОМПОНЕНТАМИ ==========

    getComponentPorts() {
        return collectPorts(this.components);
    }
    
    removeComponent(component, skipNotify = false) {
        const index = this.components.indexOf(component);
        if (index > -1) {
            const id = parseInt(component.id);
            if (!isNaN(id)) this._releaseComponentId(id);
            this.components.splice(index, 1);
            this.selectedComponents?.delete(component);
            if (this.selectedComponent === component) this.selectedComponent = null;
            if (!skipNotify) this.uiManager.showNotification('🗑️ Component removed');
        }
    }

    clearModule(opts = {}) {
        this.components = [];
        this._zOrder = [];
        this.selectedComponent = null;
        this._nextComponentId = 1;
        this._availableIds = [];
        this.selectedComponents = new Set();
        this._dragStartPositions = null;
        this.guides = { v: [], h: [] };
        this._guidesKey = null;
        this.draggingGuide = null;
        this._activeSnapGuides = [];

        if (this.module) {
            if (opts.title !== undefined) this.module.title = opts.title;
            this.module.category = 'custom';
            this.module.status = 'dev';   // ⭐ NEW
            if (opts.resetColor) this.module.customColor = null;
            this.module._userCsoundCode = null;
        }

        // Пересобрать панель кода
        if (this.codeViewerWindow) {
            const cv = this.codeViewerWindow;
            const code = cv.generateCsoundCode();

            cv.codeContent = code;
            cv.editor.value = code;
            cv.isDirty = false;
            cv._lastValidBody = null;
            cv.updateStatus('saved');

            cv._rebuildStructure();
            const fresh = cv._rebuildStructureFromCurrent();
            if (fresh) cv._structureCache = fresh;
            cv._updateGutter();
            cv._updateHighlight();
        }

        if (this.propertiesPanel?.activeTab === 'module') {
            this.propertiesPanel._render();
        }

        this.uiManager.showNotification('🆕 Module cleared');
    }

    // ========== ОТРИСОВКА ==========

    animate() {
        if (!this.width || !this.height) {
            requestAnimationFrame(() => this.animate());
            return;
        }
        this.ctx.clearRect(0, 0, this.width, this.height);

        this.drawBackground();

        this.ctx.save();
        this.ctx.translate(this.offsetX, this.offsetY);
        this.ctx.scale(this.zoom, this.zoom);

        // 1. Модуль
        if (this.module) {
            this.module.draw(this.ctx);
        }

        // 2. Микросетка поверх модуля, под компонентами
        if (this.showMicroGrid && this.module) {
            this.drawMicroGrid(this.ctx);
        }
        // 2a. Направляющие
        this._drawGuides(this.ctx);
        // 3. Компоненты — рисуем по z-order, данные берём из components[]
        //    ⭐ ВАЖНО: components[] НЕ мутируем (params[] order = components[] order).
        //    Z-order — отдельный массив this._zOrder.
        const drawList = [];
        const seen = new Set();
        if (this._zOrder && this._zOrder.length > 0) {
            for (const c of this._zOrder) {
                if (this.components.includes(c)) {
                    drawList.push(c);
                    seen.add(c);
                }
            }
        }
        for (const c of this.components) {
            if (!seen.has(c)) drawList.push(c);
        }

        for (const comp of drawList) {
            const isDragging = comp._isNewDragging === true;

            if (isDragging) {
                this.ctx.save();
                this.ctx.globalAlpha = 0.8;
            }

            if (comp.relX !== undefined && comp.relY !== undefined && !isDragging) {
                comp.x = this.module.x + comp.relX;
                comp.y = this.module.y + comp.relY;
            }

            // ⭐ страховка для PartSelector.getMenuBounds()
            comp._panelHeight = this.module.height;

            if (typeof comp.draw === 'function') {
                comp.draw(this.ctx);
            }

            if (isDragging) {
                const color = this.dropValid ? '#00ff00' : '#ff0000';
                this.ctx.strokeStyle = color;
                this.ctx.lineWidth = 2 / this.zoom;
                this.ctx.setLineDash([4 / this.zoom, 4 / this.zoom]);
                this.ctx.strokeRect(
                    comp.x - 2 / this.zoom,
                    comp.y - 2 / this.zoom,
                    comp.width + 4 / this.zoom,
                    comp.height + 4 / this.zoom
                );
                this.ctx.setLineDash([]);
                this.ctx.restore();
            }
        }

        // 4. Resize-угол
        if (this.module) {
            this.module.drawResizeCorner(this.ctx);
        }

        // 5. Selection — один общий контур вокруг группы
        const selGroup = this.selectedComponents && this.selectedComponents.size > 0
            ? Array.from(this.selectedComponents).filter(c => !c._isNewDragging)
            : (this.selectedComponent && !this.selectedComponent._isNewDragging
                ? [this.selectedComponent] : []);

        if (selGroup.length === 1) {
            this.drawSelection(selGroup[0]);
        } else if (selGroup.length > 1) {
            this.drawGroupSelection(selGroup);
        }

        // 5a. Красные зоны коллизий (пассивно, каждый кадр; n² при n<100 — ок)
        if (this.collisionPadding > 0 || this.allowOverlap) {
            this._drawCollisionZones();
        }

        this.ctx.restore();

        // ⭐ 6. OVERLAY-ПРОХОД — меню PartSelector и прочие всплывашки
        this.drawOverlays();

        if (this.module) {
            this.drawModuleSizeOutside();
        }

        this.drawZoomInfo();
        this._drawGuideDragHint();
        requestAnimationFrame(() => this.animate());
    }

    _drawGuideDragHint() {
        const hint = this._guideDragHint;
        if (!hint) return;
        const ctx = this.ctx;
        // координаты hint — в мировых; переводим в экранные
        const sx = hint.x * this.zoom + this.offsetX + 12 * this.zoom;
        const sy = hint.y * this.zoom + this.offsetY - 12 * this.zoom;

        ctx.save();
        ctx.font = `${11 * this.zoom}px monospace`;
        const metrics = ctx.measureText(hint.text);
        const pad = 6 * this.zoom;
        const w = metrics.width + pad * 2;
        const h = 18 * this.zoom;

        ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
        ctx.fillRect(sx, sy - h / 2, w, h);
        ctx.strokeStyle = 'rgba(0, 220, 255, 0.9)';
        ctx.lineWidth = 1;
        ctx.strokeRect(sx, sy - h / 2, w, h);

        ctx.fillStyle = 'rgba(0, 220, 255, 1)';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hint.text, sx + pad, sy);
        ctx.restore();
    }

    _drawGuides(ctx) {
        if (!this.module) return;
        const m = this.module;

        // «Активные» — те, к которым сейчас прилипли (яркая подсветка)
        const activeSet = new Set(
            (this._activeSnapGuides || []).map(h => `${h.axis}:${h.pos}`)
        );

        // Границы canvas в мировых координатах (чтобы линия шла через весь экран, как в GIMP)
        const worldLeft   = (0 - this.offsetX) / this.zoom;
        const worldRight  = (this.width  - this.offsetX) / this.zoom;
        const worldTop    = (0 - this.offsetY) / this.zoom;
        const worldBottom = (this.height - this.offsetY) / this.zoom;

        ctx.save();
        ctx.setLineDash([]);   // ⭐ непрерывная линия

        // ── Вертикальные ──
        for (let i = 0; i < this.guides.v.length; i++) {
            const gx = m.x + this.guides.v[i];
            const isActive = activeSet.has(`v:${this.guides.v[i]}`);
            const isDragging = this.draggingGuide &&
                this.draggingGuide.axis === 'v' &&
                (this.draggingGuide.isNew
                    ? this.draggingGuide.pos === this.guides.v[i]
                    : this.draggingGuide.index === i);
            // ⭐ наведение
            const isHovered = this.hoveredGuide &&
                this.hoveredGuide.axis === 'v' &&
                this.hoveredGuide.index === i;
            ctx.strokeStyle = (isActive || isDragging)
                ? 'rgba(0, 170, 255, 0.95)'
                : isHovered
                    ? 'rgba(0, 170, 255, 0.85)'   // ⭐ ярче при наведении
                    : 'rgba(0, 170, 255, 0.45)';
            ctx.lineWidth = (isActive || isDragging)
                ? 1.5 / this.zoom
                : isHovered
                    ? 1.5 / this.zoom           // ⭐ толще при наведении
                    : 1 / this.zoom;

            ctx.beginPath();
            ctx.moveTo(gx, worldTop);
            ctx.lineTo(gx, worldBottom);
            ctx.stroke();
        }

        // ── Горизонтальные ──
        for (let i = 0; i < this.guides.h.length; i++) {
            const gy = m.y + this.guides.h[i];
            const isActive = activeSet.has(`h:${this.guides.h[i]}`);
            const isDragging = this.draggingGuide &&
                this.draggingGuide.axis === 'h' &&
                (this.draggingGuide.isNew
                    ? this.draggingGuide.pos === this.guides.h[i]
                    : this.draggingGuide.index === i);
            // ⭐ наведение
            const isHovered = this.hoveredGuide &&
                this.hoveredGuide.axis === 'v' &&
                this.hoveredGuide.index === i;
            ctx.strokeStyle = (isActive || isDragging)
                ? 'rgba(0, 170, 255, 0.95)'
                : isHovered
                    ? 'rgba(0, 170, 255, 0.85)'   // ⭐ ярче при наведении
                    : 'rgba(0, 170, 255, 0.45)';
            ctx.lineWidth = (isActive || isDragging)
                ? 1.5 / this.zoom
                : isHovered
                    ? 1.5 / this.zoom           // ⭐ толще при наведении
                    : 1 / this.zoom;

            ctx.beginPath();
            ctx.moveTo(worldLeft, gy);
            ctx.lineTo(worldRight, gy);
            ctx.stroke();
        }

        // ── Превью перетаскиваемой направляющей (новая ИЛИ существующая) ──
        if (this.draggingGuide) {
            const g = this.draggingGuide;
            const isNew = g.isNew;
            ctx.strokeStyle = isNew
                ? 'rgba(0, 170, 255, 1)'
                : 'rgba(0, 220, 255, 1)';   // ⭐ существующая — чуть ярче/голубее
            ctx.lineWidth = 2 / this.zoom;
            if (!isNew) {
                // для существующей — пунктир, чтобы отличать от зафиксированной
                ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
            } else {
                ctx.setLineDash([]);
            }

            if (g.axis === 'v') {
                const gx = m.x + g.pos;
                ctx.beginPath();
                ctx.moveTo(gx, worldTop);
                ctx.lineTo(gx, worldBottom);
                ctx.stroke();
            } else {
                const gy = m.y + g.pos;
                ctx.beginPath();
                ctx.moveTo(worldLeft, gy);
                ctx.lineTo(worldRight, gy);
                ctx.stroke();
            }
            ctx.setLineDash([]);
        }

        ctx.restore();
    }

    drawGroupSelection(list) {
        if (list.length === 0) return;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const c of list) {
            const cx = c.x || 0, cy = c.y || 0;
            const cw = c.width || c.actualSize || 20;
            const ch = c.height || c.actualSize || 20;
            if (cx < x0) x0 = cx;
            if (cy < y0) y0 = cy;
            if (cx + cw > x1) x1 = cx + cw;
            if (cy + ch > y1) y1 = cy + ch;
        }
        const ctx = this.ctx;
        const pad = 3 / this.zoom;
        ctx.save();
        ctx.strokeStyle = '#0af';
        ctx.lineWidth = 2 / this.zoom;
        ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
        ctx.strokeRect(x0 - pad, y0 - pad, (x1 - x0) + 2 * pad, (y1 - y0) + 2 * pad);
        ctx.setLineDash([]);

        // индивидуальные тонкие контуры
        ctx.strokeStyle = 'rgba(0, 170, 255, 0.5)';
        ctx.lineWidth = 1 / this.zoom;
        for (const c of list) {
            const cx = c.x || 0, cy = c.y || 0;
            const cw = c.width || c.actualSize || 20;
            const ch = c.height || c.actualSize || 20;
            ctx.strokeRect(cx, cy, cw, ch);
        }
        ctx.restore();
    }

    _drawCollisionZones() {
        const pad = this.collisionPadding || 0;
        const comps = this.components.filter(c => !c._isNewDragging && hasCollisions(c));
        const ctx = this.ctx;

        for (let i = 0; i < comps.length; i++) {
            const a = comps[i];
            for (let j = i + 1; j < comps.length; j++) {
                const b = comps[j];
                // Пересечение расширенных bbox'ов
                const ax0 = a.x - pad, ax1 = a.x + a.width  + pad;
                const ay0 = a.y - pad, ay1 = a.y + a.height + pad;
                const bx0 = b.x - pad, bx1 = b.x + b.width  + pad;
                const by0 = b.y - pad, by1 = b.y + b.height + pad;
                if (ax0 >= bx1 || bx0 >= ax1 || ay0 >= by1 || by0 >= ay1) continue;

                // Область пересечения расширенных рамок
                const ix0 = Math.max(ax0, bx0);
                const iy0 = Math.max(ay0, by0);
                const ix1 = Math.min(ax1, bx1);
                const iy1 = Math.min(ay1, by1);

                ctx.save();
                ctx.fillStyle = 'rgba(232, 74, 74, 0.25)';
                ctx.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
                ctx.strokeStyle = 'rgba(232, 74, 74, 0.8)';
                ctx.lineWidth = 1 / this.zoom;
                ctx.strokeRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
                ctx.restore();
            }
        }
    }

    drawOverlays() {
        const ctx = this.ctx;

        ctx.save();
        // Меню рисуется в мировых координатах компонента,
        // поэтому снова входим в мировую систему.
        ctx.translate(this.offsetX, this.offsetY);
        ctx.scale(this.zoom, this.zoom);

        for (const comp of this.components) {
            if (comp._isNewDragging) continue;
            if (typeof comp.drawOverlay === 'function') {
                comp.drawOverlay(ctx);
            }
        }

        ctx.restore();
    }

    // рисует микросетку только внутри модуля
    drawMicroGrid(ctx) {
        if (!this.module) return;
        
        const step = this.snapGridSize;
        const startX = this.module.x;
        const startY = this.module.y;
        const endX = this.module.x + this.module.width;
        const endY = this.module.y + this.module.height;
        
        ctx.save();
        
        ctx.strokeStyle = 'rgba(0, 170, 255, 0.15)';
        ctx.lineWidth = 0.5 / this.zoom;
        
        // Вертикальные линии только внутри модуля
        for (let x = startX; x <= endX; x += step) {
            ctx.beginPath();
            ctx.moveTo(x, startY);
            ctx.lineTo(x, endY);
            ctx.stroke();
        }
        
        // Горизонтальные линии только внутри модуля
        for (let y = startY; y <= endY; y += step) {
            ctx.beginPath();
            ctx.moveTo(startX, y);
            ctx.lineTo(endX, y);
            ctx.stroke();
        }
        
        ctx.restore();
    }

    drawBackground() {
        const ctx = this.ctx;
        
        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, this.width, this.height);
    }

    drawModuleSizeOutside() {
        if (!this.module) return;
        
        const ctx = this.ctx;
        const info = `${this.module.gridWidth}×${this.module.gridHeight}`;
        
        const screenX = this.module.x * this.zoom + this.offsetX + this.module.width * this.zoom / 2;
        const screenY = this.module.y * this.zoom + this.offsetY + this.module.height * this.zoom + 16 * this.zoom;
        
        ctx.save();
        
        ctx.font = `${10 * this.zoom}px monospace`;
        const metrics = ctx.measureText(info);
        const padding = 8 * this.zoom;
        const bgWidth = metrics.width + padding * 2;
        const bgHeight = 18 * this.zoom;
        const bgX = screenX - bgWidth / 2;
        const bgY = screenY - bgHeight / 2;
        
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.fillRect(bgX, bgY, bgWidth, bgHeight);
        
        ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(info, screenX, screenY);
        
        ctx.restore();
    }

    drawZoomInfo() {
        const ctx = this.ctx;
        ctx.save();
        
        const text = `${this.zoom}x`;
        const x = this.width - 60;
        const y = 20;
        
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.fillRect(x - 10, y - 8, 50, 24);
        
        ctx.fillStyle = 'rgba(0, 170, 255, 0.8)';
        ctx.font = '12px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x + 15, y + 4);
        
        ctx.restore();
    }

    _hasCollision(comp, x = comp.x, y = comp.y) {
        if (this.allowOverlap) return false;          // ⭐ режим «без конфликтов»
        if (!hasCollisions(comp)) return false;       // сам ярлык — не проверяем
        const pad = this.collisionPadding || 0;
        for (const other of this.components) {
            if (other === comp) continue;
            if (other._isNewDragging) continue;
            if (!hasCollisions(other)) continue;      // ярлык не мешает
            if (x - pad < other.x + other.width &&
                x + comp.width + pad > other.x &&
                y - pad < other.y + other.height &&
                y + comp.height + pad > other.y) {
                return true;
            }
        }
        return false;
    }

    drawSelection(comp) {
        const ctx = this.ctx;
        ctx.save();
        ctx.strokeStyle = '#0af';
        ctx.lineWidth = 2 / this.zoom;
        ctx.setLineDash([4 / this.zoom, 4 / this.zoom]);

        const x = comp.x || 0;
        const y = comp.y || 0;
        const w = comp.width || comp.actualSize || 20;
        const h = comp.height || comp.actualSize || 20;

        // ⭐ auto-size компоненты (TextLabel) — без отступа
        const def = ComponentRegistry[getTypeOf(comp)];
        const pad = def?.autoSize ? 0 : 3;

        ctx.strokeRect(
            x - pad / this.zoom,
            y - pad / this.zoom,
            w + 2 * pad / this.zoom,
            h + 2 * pad / this.zoom
        );
        ctx.setLineDash([]);
        ctx.restore();
    }

    _guidesStorageKey() {
        const title = this.module?.title || 'NewModule';
        return `csmodular:editor-guides:${title}`;
    }

    /**
     * Перенести гайды со старого ключа на новый (при переименовании модуля).
     * Старый ключ удаляется, чтобы не копить мусор в localStorage.
     */
    renameGuides(oldTitle, newTitle) {
        if (!oldTitle || !newTitle || oldTitle === newTitle) return;
        const oldKey = `csmodular:editor-guides:${oldTitle}`;
        const newKey = `csmodular:editor-guides:${newTitle}`;
        if (oldKey === newKey) return;

        try {
            const raw = localStorage.getItem(oldKey);
            if (raw !== null) {
                localStorage.setItem(newKey, raw);
                localStorage.removeItem(oldKey);
            }
            // Если старых не было — не создаём пустой; loadGuides вернёт [].
        } catch { /* ignore quota */ }

        this._guidesKey = newKey;
    }

    /**
     * Скопировать гайды текущего модуля под новое имя (при save-as / copy).
     * НЕ удаляет старый ключ — оригинал остаётся как есть.
     * Переключает якорь `_guidesKey` на новое имя (редактор продолжает
     * работать с копией под новым именем).
     */
    copyGuidesTo(newTitle, srcTitle = null) {
        if (!this.module || !newTitle) return;
        const src = srcTitle || this._guidesKey || this._guidesStorageKey();
        const dstKey = `csmodular:editor-guides:${newTitle}`;
        if (src === dstKey) return;

        try {
            const raw = localStorage.getItem(src);
            const data = raw !== null ? raw : JSON.stringify(this.guides);
            localStorage.setItem(dstKey, data);
        } catch { /* ignore quota */ }

        this._guidesKey = dstKey;
    }

    /**
     * Единая точка смены имени модуля.
     * Переносит гайды, обновляет Csound-код и Properties Panel.
     */
    setModuleTitle(newTitle) {
        if (!this.module || !newTitle) return;
        const oldTitle = this.module.title;
        if (oldTitle === newTitle) return;

        this.module.title = newTitle;
        this.renameGuides(oldTitle, newTitle);

        if (this.codeViewerWindow) this.codeViewerWindow.updateCode();
        if (this.propertiesPanel?.activeTab === 'module') this.propertiesPanel._render();
    }

    loadGuides() {
        const key = this._guidesStorageKey();
        this._guidesKey = key;
        try {
            const raw = localStorage.getItem(key);
            if (!raw) { this.guides = { v: [], h: [] }; return; }
            const data = JSON.parse(raw);
            this.guides = {
                v: Array.isArray(data.v) ? data.v.filter(n => Number.isFinite(n)) : [],
                h: Array.isArray(data.h) ? data.h.filter(n => Number.isFinite(n)) : [],
            };
        } catch {
            this.guides = { v: [], h: [] };
        }
    }

    saveGuides() {
        if (!this._guidesKey) this._guidesKey = this._guidesStorageKey();
        try {
            localStorage.setItem(this._guidesKey, JSON.stringify(this.guides));
        } catch { /* ignore quota */ }
    }

    addGuide(axis, pos) {
        const list = this.guides[axis];
        if (!list) return false;
        if (list.length >= this.maxGuidesPerAxis) {
            this.uiManager.showNotification(`⚠️ Max ${this.maxGuidesPerAxis} ${axis} guides`);
            return false;
        }
        const p = Math.round(pos);
        if (list.some(v => Math.abs(v - p) < 2)) return false; // почти дубль
        list.push(p);
        list.sort((a, b) => a - b);
        this.saveGuides();
        return true;
    }

    removeGuide(axis, index) {
        const list = this.guides[axis];
        if (!list || index < 0 || index >= list.length) return false;
        list.splice(index, 1);
        this.saveGuides();
        return true;
    }

    clearGuides() {
        this.guides = { v: [], h: [] };
        this.saveGuides();
    }

    /**
     * Возвращает скорректированные (x, y) для bbox, прилипая к направляющим,
     * краям/центрам других компонентов и краям/центрам модуля.
     *
     * @param {{x:number,y:number,w:number,h:number}} bbox — предлагаемый bbox (в мировых px, относительно module.x/y)
     * @param {Set<object>} exclude — компоненты, которые не учитываем (двигаемая группа)
     * @returns {{x:number, y:number, hits:Array<{axis:'v'|'h', pos:number}>}}
     */
    _snapBBox(bbox, exclude = new Set()) {
        const result = { x: bbox.x, y: bbox.y, hits: [] };
        if (this.snapRadius <= 0) return result;

        // Радиус в мировых пикселях — зависит от зума
        const r = this.snapRadius / this.zoom;

        // ── Кандидаты по X (вертикальные линии) ──
        // Каждая запись: { pos, kind: 'guide'|'comp'|'module', source }
        const xCandidates = [];
        // направляющие
        for (const gx of this.guides.v) {
            xCandidates.push({ pos: gx, kind: 'guide' });
        }
        // края/центры других компонентов
        for (const c of this.components) {
            if (c._isNewDragging) continue;
            if (exclude.has(c)) continue;
            const cx = c.relX ?? 0;
            const cw = c.width ?? 0;
            xCandidates.push({ pos: cx,             kind: 'comp' });
            xCandidates.push({ pos: cx + cw / 2,    kind: 'comp' });
            xCandidates.push({ pos: cx + cw,        kind: 'comp' });
        }
        // края/центры модуля
        if (this.module) {
            xCandidates.push({ pos: 0,                    kind: 'module' });
            xCandidates.push({ pos: this.module.width / 2, kind: 'module' });
            xCandidates.push({ pos: this.module.width,     kind: 'module' });
        }

        // «Якоря» двигаемого bbox по X
        const xAnchors = [bbox.x, bbox.x + bbox.w / 2, bbox.x + bbox.w];

        // Найти лучший сдвиг по X
        let bestDx = 0;
        let bestDistX = Infinity;
        for (const cand of xCandidates) {
            for (const anchor of xAnchors) {
                const d = cand.pos - anchor;
                const ad = Math.abs(d);
                if (ad > r) continue;
                // приоритет: guide < comp < module (при равенстве расстояния)
                const prio = cand.kind === 'guide' ? 0 : cand.kind === 'comp' ? 1 : 2;
                const score = ad + prio * 0.001;
                if (score < bestDistX) {
                    bestDistX = score;
                    bestDx = d;
                }
            }
        }
        result.x += bestDx;

        // ── Кандидаты по Y (горизонтальные) ──
        const yCandidates = [];
        for (const gy of this.guides.h) {
            yCandidates.push({ pos: gy, kind: 'guide' });
        }
        for (const c of this.components) {
            if (c._isNewDragging) continue;
            if (exclude.has(c)) continue;
            const cy = c.relY ?? 0;
            const ch = c.height ?? 0;
            yCandidates.push({ pos: cy,             kind: 'comp' });
            yCandidates.push({ pos: cy + ch / 2,    kind: 'comp' });
            yCandidates.push({ pos: cy + ch,        kind: 'comp' });
        }
        if (this.module) {
            yCandidates.push({ pos: 0,                     kind: 'module' });
            yCandidates.push({ pos: this.module.height / 2, kind: 'module' });
            yCandidates.push({ pos: this.module.height,     kind: 'module' });
        }

        const yAnchors = [bbox.y, bbox.y + bbox.h / 2, bbox.y + bbox.h];

        let bestDy = 0;
        let bestDistY = Infinity;
        for (const cand of yCandidates) {
            for (const anchor of yAnchors) {
                const d = cand.pos - anchor;
                const ad = Math.abs(d);
                if (ad > r) continue;
                const prio = cand.kind === 'guide' ? 0 : cand.kind === 'comp' ? 1 : 2;
                const score = ad + prio * 0.001;
                if (score < bestDistY) {
                    bestDistY = score;
                    bestDy = d;
                }
            }
        }
        result.y += bestDy;

        // ── Собираем «попадания» для подсветки направляющих ──
        // Если после сдвига какой-то якорь совпал с направляющей — она активна
        const eps = 0.5 / this.zoom;
        const xAfter = [result.x, result.x + bbox.w / 2, result.x + bbox.w];
        for (const gx of this.guides.v) {
            if (xAfter.some(a => Math.abs(a - gx) < eps)) {
                result.hits.push({ axis: 'v', pos: gx });
            }
        }
        const yAfter = [result.y, result.y + bbox.h / 2, result.y + bbox.h];
        for (const gy of this.guides.h) {
            if (yAfter.some(a => Math.abs(a - gy) < eps)) {
                result.hits.push({ axis: 'h', pos: gy });
            }
        }

        return result;
    }

    setSnapRadius(px) {
        this.snapRadius = Math.max(0, Math.min(40, Math.round(px) || 0));
        localStorage.setItem('csmodular:editor-snap-radius', String(this.snapRadius));
        if (this.propertiesPanel?.activeTab === 'module') this.propertiesPanel._render();
    }

    setMaxGuides(n) {
        this.maxGuidesPerAxis = Math.max(1, Math.min(40, Math.round(n) || 1));
        localStorage.setItem('csmodular:editor-max-guides', String(this.maxGuidesPerAxis));
        if (this.propertiesPanel?.activeTab === 'module') this.propertiesPanel._render();
    }

    _loadNumber(key, def) {
        const v = parseFloat(localStorage.getItem(key));
        return Number.isFinite(v) ? v : def;
    }

    _loadBool(key, def) {
        const v = localStorage.getItem(key);
        return v === null ? def : v === '1';
    }

    setCollisionPadding(px) {
        this.collisionPadding = Math.max(0, Math.min(40, Math.round(px) || 0));
        localStorage.setItem('csmodular:editor-collision-padding', String(this.collisionPadding));
        if (this.propertiesPanel?.activeTab === 'module') this.propertiesPanel._render();
    }

    setAllowOverlap(flag) {
        this.allowOverlap = !!flag;
        localStorage.setItem('csmodular:editor-allow-overlap', this.allowOverlap ? '1' : '0');
        if (this.propertiesPanel?.activeTab === 'module') this.propertiesPanel._render();
    }
}