// src/render/Renderer.js
import { BASE_STEP_X, BASE_STEP_Y } from '../constants.js';
import { drawSticker, drawStickerSelection } from '../stickers/StickerRenderer.js';

const DYNAMIC_COMPONENT_TYPES = new Set(['LED', 'MiniVU', 'Graph']);

export class Renderer {
    constructor(system) {
        this.system = system;
        this.canvas = system.canvas;
        this.ctx = system.ctx;
        this.dynamicCanvas = system.dynamicCanvas;
        this.dynamicCtx = system.dynamicCtx;
        this.stickerCanvas = system.stickerCanvas;
        this.stickerCtx = system.stickerCtx;
        this.overlayCanvas = system.overlayCanvas;
        this.overlayCtx = system.overlayCtx;

        this._voiceDirty = true;
        this._fxDirty = true;
        this._cablesDirty = true;
        this._stickerDirty = true;
        this._forceRedraw = true;

        this.frameCount = 0;
        this.lastFrameTime = 0;
        this.lastFPSUpdate = 0;
        this.currentFPS = 0;

        this.profiler = {
            enabled: true,
            marks: {},
            times: { total: 0, clear: 0, drawVoice: 0, drawFx: 0, drawDivider: 0, drawCables: 0, stickers: 0 },
            frameCount: 0,
            lastLogTime: performance.now(),
        };

        this.animate = this.animate.bind(this);
        this.startMeasure = this.startMeasure.bind(this);
        this.endMeasure = this.endMeasure.bind(this);
        this.logPerformance = this.logPerformance.bind(this);
    }

    invalidate(target = 'all') {
        if (target === 'all' || target === 'voice') this._voiceDirty = true;
        if (target === 'all' || target === 'fx') this._fxDirty = true;
        if (target === 'all' || target === 'cables') this._cablesDirty = true;
        if (target === 'all' || target === 'stickers') this._stickerDirty = true;
        if (target === 'all') this._forceRedraw = true;
    }

    forceRedraw() {
        this.invalidate('all');
    }

    requestMainRedraw() {
        this._voiceDirty = true;
        this._fxDirty = true;
    }

    setupCanvas() {
        this.resizeCanvasToWindow();
        this.overlayCanvas.style.backgroundColor = 'transparent';
        this.overlayCanvas.style.border = 'none';
        this.overlayCanvas.style.zIndex = '4';
        this.overlayCanvas.style.position = 'fixed';
        this.overlayCanvas.style.left = '0';
        this.overlayCanvas.style.top = '0';
        this.overlayCanvas.style.pointerEvents = 'none';

        this.stickerCanvas.style.backgroundColor = 'transparent';
        this.stickerCanvas.style.border = 'none';
        this.stickerCanvas.style.zIndex = '3';
        this.stickerCanvas.style.position = 'fixed';
        this.stickerCanvas.style.left = '0';
        this.stickerCanvas.style.top = '0';
        this.stickerCanvas.style.pointerEvents = 'none';

        this.dynamicCanvas.style.backgroundColor = 'transparent';
        this.dynamicCanvas.style.border = 'none';
        this.dynamicCanvas.style.zIndex = '2';
        this.dynamicCanvas.style.position = 'fixed';
        this.dynamicCanvas.style.left = '0';
        this.dynamicCanvas.style.top = '0';
        this.dynamicCanvas.style.pointerEvents = 'none';

        this.canvas.style.backgroundColor = 'transparent';
        this.canvas.style.border = 'none';
        this.canvas.style.zIndex = '1';
        this.canvas.style.position = 'fixed';
        this.canvas.style.left = '0';
        this.canvas.style.top = '0';
        this.canvas.style.transform = 'none';
        this.canvas.style.objectFit = 'none';

        this.baseCanvasWidth = this.canvas.width;
        this.baseCanvasHeight = this.canvas.height;

        setTimeout(() => {
            if (this.system.uiManager && this.system.uiManager.updatePosition) {
                this.system.uiManager.updatePosition();
            }
        }, 100);

        window.addEventListener('resize', () => {
            this.resizeCanvasToWindow();
            this.forceRedraw();
            if (this.system.uiManager && this.system.uiManager.updatePosition) {
                setTimeout(() => this.system.uiManager.updatePosition(), 50);
            }
        });

        this.canvas.addEventListener('contextmenu', (e) => {
            e.preventDefault();
        });
    }

    resizeCanvasToWindow() {
        const dpr = 1;
        const w = window.innerWidth;
        const h = window.innerHeight;

        this.canvas.width = w * dpr;
        this.canvas.height = h * dpr;
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        if (this.dynamicCanvas) {
            this.dynamicCanvas.width = w * dpr;
            this.dynamicCanvas.height = h * dpr;
            this.dynamicCanvas.style.width = `${w}px`;
            this.dynamicCanvas.style.height = `${h}px`;
            this.dynamicCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        if (this.stickerCanvas) {
            this.stickerCanvas.width = w * dpr;
            this.stickerCanvas.height = h * dpr;
            this.stickerCanvas.style.width = `${w}px`;
            this.stickerCanvas.style.height = `${h}px`;
            this.stickerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        if (this.overlayCanvas) {
            this.overlayCanvas.width = w * dpr;
            this.overlayCanvas.height = h * dpr;
            this.overlayCanvas.style.width = `${w}px`;
            this.overlayCanvas.style.height = `${h}px`;
            this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        this.system.minimap?._markDirty();
    }

    updateCanvasDisplay() {
        if (!this.canvas) return;
        if (!this.baseCanvasWidth || !this.baseCanvasHeight) {
            this.baseCanvasWidth = this.canvas.width;
            this.baseCanvasHeight = this.canvas.height;
        }
        const container = this.canvas.parentElement || document.body;
        const containerWidth = container.clientWidth;
        const containerHeight = container.clientHeight;
        const baseAspect = this.baseCanvasWidth / this.baseCanvasHeight;
        const containerAspect = containerWidth / containerHeight;
        let displayWidth, displayHeight;
        if (containerAspect > baseAspect) {
            displayHeight = containerHeight;
            displayWidth = displayHeight * baseAspect;
        } else {
            displayWidth = containerWidth;
            displayHeight = displayWidth / baseAspect;
        }
        this.canvas.style.width = `${displayWidth}px`;
        this.canvas.style.height = `${displayHeight}px`;
        this.canvas.style.margin = 'auto';
        this.canvas.style.display = 'block';
        this.canvas.style.position = 'absolute';
        this.canvas.style.left = '50%';
        this.canvas.style.top = '50%';
        this.canvas.style.transform = 'translate(-50%, -50%)';
    }

    startMeasure(name) {
        if (!this.profiler || !this.profiler.enabled) return;
        this.profiler.marks[name] = performance.now();
    }

    endMeasure(name) {
        if (!this.profiler || !this.profiler.enabled) return 0;
        const start = this.profiler.marks[name];
        if (!start) return 0;
        const duration = performance.now() - start;
        if (!this.profiler.times[name]) this.profiler.times[name] = 0;
        const alpha = 0.3;
        this.profiler.times[name] = this.profiler.times[name] * (1 - alpha) + duration * alpha;
        delete this.profiler.marks[name];
        return duration;
    }

    resetProfiler() {
        if (!this.profiler) return;
        this.profiler.times = { total: 0, clear: 0, drawVoice: 0, drawFx: 0, drawDivider: 0, drawCables: 0, stickers: 0 };
        this.profiler.frameCount = 0;
        this.profiler.lastLogTime = performance.now();
    }

    toggleProfiler(enabled) {
        if (!this.profiler) return;
        this.profiler.enabled = enabled !== undefined ? enabled : !this.profiler.enabled;
        console.log(`📊 Profiler ${this.profiler.enabled ? 'enabled' : 'disabled'}`);
        return this.profiler.enabled;
    }

    logPerformance() {
        if (!this.profiler) return;
        const now = performance.now();
        const elapsed = now - (this.profiler.lastLogTime || now);
        if (elapsed < 1000) return;
        this.profiler.times = { total: 0, clear: 0, drawVoice: 0, drawFx: 0, drawDivider: 0, drawCables: 0, stickers: 0 };
        this.profiler.frameCount = 0;
        this.profiler.lastLogTime = now;
    }

    updateFPS(now) {
        if (this.lastFPSUpdate === undefined) {
            this.lastFPSUpdate = now;
            this.frameCount = 0;
            return;
        }
        this.frameCount++;
        if (now - this.lastFPSUpdate >= 1000) {
            this.currentFPS = this.frameCount;
            this.frameCount = 0;
            this.lastFPSUpdate = now;
        }
    }

    _hasAnimatedStickers() {
        for (const s of this.system.stickers) {
            if (s.type === 'text' && s.marquee?.enabled) return true;
        }
        return false;
    }

    _renderDynamic() {
        const ctx = this.dynamicCtx;
        if (!ctx) return;
        ctx.clearRect(0, 0, this.dynamicCanvas.width, this.dynamicCanvas.height);
        ctx.save();
        ctx.translate(this.system.offsetX, this.system.offsetY);
        ctx.scale(this.system.scale, this.system.scale);
        const layers = this.system.layerManager.layers;
        for (const layerName of ['voice', 'fx']) {
            const layer = layers[layerName];
            if (!layer) continue;
            for (const module of layer.modules) {
                if (module.pixelX == null || module.pixelY == null) continue;
                let comps = module._dynamicComps;
                if (comps === undefined) {
                    comps = (module.components || []).filter(c => DYNAMIC_COMPONENT_TYPES.has(c.constructor.name));
                    module._dynamicComps = comps;
                }
                if (comps.length === 0) continue;
                for (const comp of comps) comp.draw(ctx);
            }
        }
        ctx.restore();
    }

    _renderStickers() {
        const ctx = this.stickerCtx;
        if (!ctx) return;
        ctx.clearRect(0, 0, this.stickerCanvas.width, this.stickerCanvas.height);
        if (this.system.stickers.length === 0) return;
        ctx.save();
        ctx.translate(this.system.offsetX, this.system.offsetY);
        ctx.scale(this.system.scale, this.system.scale);
        const nowMs = performance.now();
        for (const s of this.system.stickers) {
            if (s.z === 'behind') drawSticker(ctx, s, nowMs);
        }
        for (const s of this.system.stickers) {
            if (s.z === 'front') drawSticker(ctx, s, nowMs);
        }
        if (this.system.selectedSticker) {
            drawStickerSelection(ctx, this.system.selectedSticker);
        }
        ctx.restore();
    }

    _renderCables() {
        const ctx = this.overlayCtx;
        if (!ctx) return;
        ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
        ctx.save();
        ctx.translate(this.system.offsetX, this.system.offsetY);
        ctx.scale(this.system.scale, this.system.scale);
        this.system.patchManager.cables.forEach((cable) => {
            cable.draw(ctx);
        });
        const layers = this.system.layerManager.layers;
        ['voice', 'fx'].forEach(layerName => {
            const layer = layers[layerName];
            if (!layer) return;
            layer.modules.forEach(module => {
                if (!module.components) return;
                module.components.forEach(comp => {
                    if (comp._isNewDragging) return;
                    if (typeof comp.drawOverlay === 'function') {
                        comp.drawOverlay(ctx);
                    }
                });
            });
        });
        ctx.restore();
        if (this.system.patchManager.draggingCable?.isDragging) {
            this.system.patchManager.drawDraggingCable(ctx, this.system.offsetX, this.system.offsetY, this.system.scale);
        }
    }

    drawModuleSelections() {
        const ctx = this.overlayCtx;
        if (!ctx) return;
        
        ctx.save();
        ctx.translate(this.system.offsetX, this.system.offsetY);
        ctx.scale(this.system.scale, this.system.scale);
        
        // Рисуем рамки вокруг всех выбранных модулей
        for (const panel of this.system.selectedModules) {
            if (panel.pixelX !== null && panel.pixelY !== null) {
                ctx.fillStyle = 'rgba(0, 170, 255, 0.1)';
                ctx.fillRect(panel.pixelX - 5, panel.pixelY - 5, panel.width + 10, panel.height + 10);
                
                ctx.strokeStyle = 'rgba(0, 170, 255, 0.8)';
                ctx.lineWidth = 2;
                ctx.strokeRect(panel.pixelX - 5, panel.pixelY - 5, panel.width + 10, panel.height + 10);
            }
        }
        
        ctx.restore();
    }

    drawLayer(layerName) {
        const layer = this.system.layerManager.getLayer(layerName);
        if (!layer) return;
        this.ctx.save();
        this.ctx.translate(this.system.offsetX, this.system.offsetY);
        this.ctx.scale(this.system.scale, this.system.scale);

        if (this.system.draggingComponent &&
            this.system.draggingComponent.type === 'drag' &&
            this.system.draggingComponent.module &&
            this.system.draggingComponent.module.layer === layerName) {
            
            const module = this.system.draggingComponent.module;
            const worldX = (this.system.lastMouseX - this.system.offsetX) / this.system.scale;
            const worldY = (this.system.lastMouseY - this.system.offsetY) / this.system.scale;
            const snapped = this.system.grid.snapToGrid(worldX, worldY);
            const targetGridX = snapped.gridX - module.dragOffsetGridX;
            const targetGridY = snapped.gridY - module.dragOffsetGridY;
            const isFree = this.system.isGridCellFree(layerName, targetGridX, targetGridY, module.gridWidth, module.gridHeight, module);
            const pixelX = targetGridX * BASE_STEP_X;
            const pixelY = targetGridY * BASE_STEP_Y;

            this.ctx.save();
            this.ctx.globalAlpha = 0.3;
            this.ctx.fillStyle = isFree ? '#00ff00' : '#ff0000';
            this.ctx.fillRect(pixelX, pixelY, module.width, module.height);
            this.ctx.restore();

            this.ctx.strokeStyle = isFree ? '#00ff00' : '#ff0000';
            this.ctx.lineWidth = 2;
            this.ctx.setLineDash([5, 5]);
            this.ctx.strokeRect(pixelX, pixelY, module.width, module.height);
            this.ctx.setLineDash([]);

            const currentPixelX = module.gridX * BASE_STEP_X;
            const currentPixelY = module.gridY * BASE_STEP_Y;
            this.ctx.strokeStyle = '#ffff00';
            this.ctx.lineWidth = 3;
            this.ctx.strokeRect(currentPixelX, currentPixelY, module.width, module.height);

            this.ctx.fillStyle = isFree ? '#00ff00' : '#ff0000';
            this.ctx.font = 'bold 12px Arial';
            this.ctx.textAlign = 'center';
            this.ctx.textBaseline = 'top';
            if (isFree) {
                this.ctx.fillText(`[${targetGridX}, ${targetGridY}] ✓`, pixelX + module.width / 2, pixelY + 5);
            } else {
                this.ctx.fillText(`[${targetGridX}, ${targetGridY}] ✗ BLOCKED`, pixelX + module.width / 2, pixelY + 5);
                this.ctx.fillStyle = '#ffff00';
                this.ctx.fillText(`Will return to [${module.lastValidGridX}, ${module.lastValidGridY}]`, pixelX + module.width / 2, pixelY + 25);
            }
        }

        layer.modules.forEach((module) => {
            const pixelX = module.gridX * BASE_STEP_X;
            const pixelY = module.gridY * BASE_STEP_Y;
            module.setPixelPosition(pixelX, pixelY);
            module.draw(this.ctx);
        });
        this.ctx.restore();
    }

    animate() {
        this.system.updateParallax();
        const now = performance.now();
        if (!this.lastFrameTime) this.lastFrameTime = now;
        if (now - this.lastFrameTime < 22) {
            requestAnimationFrame(this.animate);
            return;
        }
        this.lastFrameTime = now;
        if (!this.profiler) {
            this.profiler = { enabled: true, marks: {}, times: {}, frameCount: 0, lastLogTime: now };
        }
        this.profiler.frameCount = (this.profiler.frameCount || 0) + 1;
        if (typeof this.startMeasure === 'function') this.startMeasure('total');
        this.frameCount++;
        this.system.layerManager.frameCounter = this.frameCount;

        if (this.system.patchManager.hasActiveTransitions()) {
            this.system.patchManager.updateShapes();
            this._cablesDirty = true;
            this._voiceDirty = true;
            this._fxDirty = true;
        }

        const hasDragging = this.system.draggingComponent || this.system.patchManager.draggingCable?.isDragging || this.system.isPanning;
        if (hasDragging) this.system._wasDragging = true;

        const needsRedraw = hasDragging || this._voiceDirty || this._fxDirty || this._cablesDirty || this._forceRedraw || this._stickerDirty || this._hasAnimatedStickers() || this.frameCount % 30 === 0;
        const modulesNeedRedraw = this._voiceDirty || this._fxDirty || hasDragging || this._forceRedraw || this.frameCount % 30 === 0;

        if (modulesNeedRedraw) {
            if (typeof this.startMeasure === 'function') this.startMeasure('clear');
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            if (typeof this.endMeasure === 'function') this.endMeasure('clear');

            if (typeof this.startMeasure === 'function') this.startMeasure('drawVoice');
            this.drawLayer('voice');
            if (typeof this.endMeasure === 'function') this.endMeasure('drawVoice');
            this._voiceDirty = false;

            if (typeof this.startMeasure === 'function') this.startMeasure('drawFx');
            this.drawLayer('fx');
            if (typeof this.endMeasure === 'function') this.endMeasure('drawFx');
            this._fxDirty = false;
        }

        const stickerNeedsRedraw = this._stickerDirty || hasDragging || this._forceRedraw || this._hasAnimatedStickers();
        if (stickerNeedsRedraw) {
            if (typeof this.startMeasure === 'function') this.startMeasure('stickers');
            this._renderStickers();
            if (typeof this.endMeasure === 'function') this.endMeasure('stickers');
            this._stickerDirty = false;
        }

        const overlayNeedsRedraw = this._cablesDirty || hasDragging || this._forceRedraw || modulesNeedRedraw;
        if (overlayNeedsRedraw) {
            if (this.system.selectedModule) this.drawModuleSelections();
            this._renderCables();
            this._cablesDirty = false;
        }

        // === MARQUEE ===
        if (this.system.marquee && this.system.marquee.active) {
            const ctx = this.overlayCtx;
            if (ctx) {
                const { startX, startY, endX, endY } = this.system.marquee;
                
                // Конвертируем мировые координаты в экранные
                const screenStartX = startX * this.system.scale + this.system.offsetX;
                const screenStartY = startY * this.system.scale + this.system.offsetY;
                const screenEndX = endX * this.system.scale + this.system.offsetX;
                const screenEndY = endY * this.system.scale + this.system.offsetY;
                
                const x = Math.min(screenStartX, screenEndX);
                const y = Math.min(screenStartY, screenEndY);
                const w = Math.abs(screenEndX - screenStartX);
                const h = Math.abs(screenEndY - screenStartY);
                
                ctx.fillStyle = 'rgba(0, 170, 255, 0.15)';
                ctx.fillRect(x, y, w, h);
                
                ctx.strokeStyle = 'rgba(0, 170, 255, 0.8)';
                ctx.lineWidth = 1;
                ctx.setLineDash([5, 5]);
                ctx.strokeRect(x, y, w, h);
                ctx.setLineDash([]);
            }
        }

        this._renderDynamic();

        if (this.system.minimap && this.system.minimap.visible) {
            const minimapNeedsRedraw = this.system.minimap._boundsDirty || this.system.minimap._viewportDirty || this.system.minimap._arrowsDirty || this.system.minimap._isDragging;
            if (minimapNeedsRedraw) this.system.minimap.draw();
        }

        if (typeof this.endMeasure === 'function') this.endMeasure('total');
        if (this.frameCount % 60 === 0) this.updateFPS(now);

        requestAnimationFrame(this.animate);
    }
}