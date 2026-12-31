// src/managers/EventManager.js
import { MIN_SCALE, MAX_SCALE } from '../constants.js';

export class EventManager {
  constructor(canvas, system) {
    this.canvas = canvas;
    this.system = system;

    this.lastMouseX = null;
    this.lastMouseY = null;

    //  throttling mousemove
    this.mouseMovePending = false;
    this.lastMouseEvent = null;

    // Кэш для определения типа под курсором (чтобы не вызывать тяжёлые функции каждый кадр)
    this._cursorCacheValid = false;
    this._cursorCache = { jack: null, module: null };

    this.setupEventListeners();
  }
  setupEventListeners() {
    this.canvas.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.handlePointerMove(e));
    this.canvas.addEventListener('pointerup',   (e) => this.handlePointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.handlePointerUp(e)); // ⭐ как mouseup
    this.canvas.addEventListener('wheel', (e) => this.handleMouseWheel(e));
    this.canvas.addEventListener('contextmenu', (e) => this.handleContextMenu(e),
    );
    this.canvas.addEventListener('dblclick', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const worldX = (x - this.system.offsetX) / this.system.scale;
        const worldY = (y - this.system.offsetY) / this.system.scale;

        const sticker = this.system.getStickerAtPosition(worldX, worldY, 'front')
            || this.system.getStickerAtPosition(worldX, worldY, 'behind');

        if (sticker) {
            if (this.system.locked) {
                this.system.showNotification?.('🔒 Patch is locked');
                return;
            }
            this.system.selectSticker(sticker);
            this.system.stickerProperties?.show(sticker);
            e.preventDefault();
        }
    });

    // Space+drag (like in Figma)
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.repeat && 
          e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
        this._spacePressed = true;
        this.canvas.style.cursor = 'grab';
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this._spacePressed = false;
        this.canvas.style.cursor = 'default';
      }
    });
  }

  // === MAIN PROCESSORS ===
  handlePointerDown(e) {
      const now = performance.now();
      const TAP_TAP_MS = 350;
      const TAP_SLOP_PX = 20;

      // ⭐ Стилус — только long-press (tap-tap не нужен, у пера нет системного меню)
      if (e.pointerType === 'pen') {
          this._penLongPressStart = { x: e.clientX, y: e.clientY };
          this._penLongPressTimer = setTimeout(() => {
              this._penLongPressTimer = null;
              if (!this._penLongPressStart) return;
              const evt = new MouseEvent('contextmenu', {
                  bubbles: true,
                  cancelable: true,
                  clientX: this._penLongPressStart.x,
                  clientY: this._penLongPressStart.y,
                  button: 2,
              });
              this.canvas.dispatchEvent(evt);
          }, 500);

          // всё равно продолжаем — чтобы drag стилусом работал
          try { this.canvas.setPointerCapture(e.pointerId); } catch {}
          this.handleMouseDown(e);
          return;
      }

      // ⭐ Палец / мышь — tap-tap
      if (this._lastTap) {
          const dt = now - this._lastTap.time;
          const dx = e.clientX - this._lastTap.x;
          const dy = e.clientY - this._lastTap.y;
          const dist2 = dx * dx + dy * dy;

          if (dt < TAP_TAP_MS && dist2 < TAP_SLOP_PX * TAP_SLOP_PX) {
              this._lastTap = null;
              this._dragMoved = false;
              e.preventDefault();

              const evt = new MouseEvent('contextmenu', {
                  bubbles: true,
                  cancelable: true,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  button: 2,
              });
              this.canvas.dispatchEvent(evt);
              return;
          }
      }

      this._lastTap = { time: now, x: e.clientX, y: e.clientY };
      this._dragMoved = false;

      try { this.canvas.setPointerCapture(e.pointerId); } catch {}
      this.handleMouseDown(e);
  }

  handlePointerMove(e) {
      // ⭐ Стилус: движение отменяет long-press
      if (this._penLongPressStart) {
          const dx = e.clientX - this._penLongPressStart.x;
          const dy = e.clientY - this._penLongPressStart.y;
          if (dx * dx + dy * dy > 100) {
              if (this._penLongPressTimer) {
                  clearTimeout(this._penLongPressTimer);
                  this._penLongPressTimer = null;
              }
              this._penLongPressStart = null;
          }
      }

      // ⭐ Палец/мышь: движение помечает drag (чтобы tap-tap не склеился)
      if (this._lastTap && !this._dragMoved) {
          const dx = e.clientX - this._lastTap.x;
          const dy = e.clientY - this._lastTap.y;
          if (dx * dx + dy * dy > 100) this._dragMoved = true;
      }

      this.handleMouseMove(e);
  }

  handlePointerUp(e) {
      // ⭐ Стилус: сброс long-press
      if (this._penLongPressTimer) {
          clearTimeout(this._penLongPressTimer);
          this._penLongPressTimer = null;
      }
      this._penLongPressStart = null;

      // ⭐ Палец/мышь: если был drag — сбрасываем tap-tap
      if (this._dragMoved) {
          this._lastTap = null;
          this._dragMoved = false;
      }

      try { this.canvas.releasePointerCapture(e.pointerId); } catch {}
      this.handleMouseUp(e);
  }

  handleMouseDown(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // ⭐ SPACE+DRAG → pan мира
    if (this._spacePressed || e.button === 1) {
      this.system.isPanning = true;
      this.system.startPanX = x;
      this.system.startPanY = y;
      this.system.startOffsetX = this.system.offsetX;
      this.system.startOffsetY = this.system.offsetY;
      this.canvas.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }
    // ⭐ Вычисляем мировые координаты
    const worldX = (x - this.system.offsetX) / this.system.scale;
    const worldY = (y - this.system.offsetY) / this.system.scale;

    // ⭐ NEW: обработать открытые меню (PartSelector и др. overlay-компоненты)
    //    Должно идти ДО стикеров / джеков / панелей — иначе клик по пункту меню
    //    уйдёт в панель и начнёт её drag.
    for (const panel of this.system.components) {
      if (!panel.components) continue;
      for (const comp of panel.components) {
        if (typeof comp.closeIfClickOutside !== 'function') continue;
        if (!comp.isExpanded) continue;

        // клик по пункту меню?
        const idx = comp.getClickedMenuItemIndex?.(worldX, worldY) ?? -1;
        if (idx >= 0) {
          comp.selectItem(idx);
          comp.closeMenu();
          if (this.system.forceRedraw) this.system.forceRedraw();
          e.preventDefault();
          return;
        }
        // клик мимо меню — закрыть
        comp.closeIfClickOutside(worldX, worldY);
        if (this.system.forceRedraw) this.system.forceRedraw();
      }
    }

    // ⭐ 1. FRONT-стикеры (они визуально над модулями)
    const frontSticker = this.system.getStickerAtPosition(worldX, worldY, 'front');
    if (frontSticker && !e.shiftKey && e.button === 0) {
        if (this.system.locked) {
            this.system.showNotification?.('🔒 Patch is locked');
            return;
        }
        this.system.deselectModule();
        this.system.selectSticker(frontSticker);
        const dragResult = frontSticker.startDrag(worldX, worldY, this.system);
        if (dragResult) this.system.draggingComponent = dragResult;
        e.preventDefault();
        return;
    }
    // 1C. Удаление кабелей (Shift+клик)
    if (e.shiftKey) {
      const clickedCable = this.system.patchManager.checkCableClick(
        worldX,
        worldY,
      );
      if (clickedCable) {
        this.system.patchManager.removeCable(clickedCable);
        e.preventDefault();
        return;
      }
    }

    // === ВЫТАСКИВАНИЕ КОНЦА КАБЕЛЯ ===
    const endpointHit = this.system.patchManager.checkCableEndpointClick(worldX, worldY);
    if (endpointHit) {
      this.system.patchManager.startCableEndpointDrag(
        endpointHit.cable,
        endpointHit.endpoint,
        worldX,
        worldY
      );
      e.preventDefault();
      return;
    }

    // === ДЖЕК-ПОРТЫ ===
    let jackClicked = false;
    for (let panel of this.system.components) {
      const jack = panel.checkJackClick(worldX, worldY);
      if (jack) {
        this.system.patchManager.startCableDrag(jack, worldX, worldY);
        jackClicked = true;
        e.preventDefault();
        break;
      }
    }
    if (jackClicked) return;

    // === ПАНЕЛИ И ИХ ЭЛЕМЕНТЫ ===
    for (let i = this.system.components.length - 1; i >= 0; i--) {
        const panel = this.system.components[i];
        if (panel.isPointInsidePanel(worldX, worldY)) {
            // Проверка элементов панели
            let elementClicked = false;
            for (let j = panel.components.length - 1; j >= 0; j--) {
                const element = panel.components[j];
                const isJack =
                    element.constructor?.name === 'Input' ||
                    element.constructor?.name === 'Output';
                if (isJack) continue;
                if (element.isPointInside(worldX, worldY)) {
                    if (element.handleClick) {
                        const result = element.handleClick(worldX, worldY);
                        elementClicked = true;
                        if (
                            result &&
                            typeof result === 'object' &&
                            result.type === 'component-drag'
                        ) {
                            this.system.draggingComponent = result;
                        }
                        e.preventDefault();
                        return;
                    }
                }
            }
            
            // Клик на фоне панели
            if (!elementClicked) {
                // ⭐ Shift+клик — добавить к выделению
                const addToSelection = e.shiftKey;
                
                // Если модуль уже выделен и не Shift — просто начинаем drag
                if (this.system.isModuleSelected(panel) && !addToSelection) {
                    const dragResult = panel.startDrag(worldX, worldY, this.system);
                    if (dragResult) this.system.draggingComponent = dragResult;
                    e.preventDefault();
                    return;
                }
                
                // Иначе — обновляем выделение
                this.system.selectModule(panel, addToSelection);
                const dragResult = panel.startDrag(worldX, worldY, this.system);
                if (dragResult) this.system.draggingComponent = dragResult;
                e.preventDefault();
                return;
            }
            break;
        }
    }

    // ⭐ 2. BEHIND-стикеры (клик мимо модулей, но в область подложки)
    const behindSticker = this.system.getStickerAtPosition(worldX, worldY, 'behind');
    if (behindSticker && !e.shiftKey && e.button === 0) {
        if (this.system.locked) {
            this.system.showNotification?.('🔒 Patch is locked');
            return;
        }
        this.system.deselectModule();
        this.system.selectSticker(behindSticker);
        const dragResult = behindSticker.startDrag(worldX, worldY, this.system);
        if (dragResult) this.system.draggingComponent = dragResult;
        e.preventDefault();
        return;
    }

    // === КЛИК НА ПУСТОМ МЕСТЕ ===
    if (e.button === 2 || e.ctrlKey) {
      e.preventDefault();
      this.openContextMenuAtPosition(e.clientX, e.clientY);
      this.system.deselectModule();
      return;
    }

    // === MARQUEE SELECTION ===
    // Если клик на пустом месте (не модуль, не джек, не стикер)
    if (e.button === 0 && !e.shiftKey) {
        this.system.startMarquee(worldX, worldY);
        e.preventDefault();
        return;
    }
  }

  handleMouseMove(e) {
    this.lastMouseEvent = e;
    this._cursorCacheValid = false; // кэш устаревает при новом движении
    if (!this.mouseMovePending) {
      this.mouseMovePending = true;
      requestAnimationFrame(() => this.processMouseMove());
    }
  }

  processMouseMove() {
    this.mouseMovePending = false;
    if (!this.lastMouseEvent) return;

    const e = this.lastMouseEvent;
    this.lastMouseEvent = null;

    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    this.lastMouseX = x;
    this.lastMouseY = y;
    this.updateMousePosition(x, y);

    const worldX = (x - this.system.offsetX) / this.system.scale;
    const worldY = (y - this.system.offsetY) / this.system.scale;

    // === ПЕРЕТАСКИВАНИЕ КАБЕЛЯ ===
    if (this.system.patchManager.draggingCable) {
      this.system.patchManager.updateCableDrag(worldX, worldY);
      let hoverJack = null;
      for (let panel of this.system.components) {
        const jack = panel.checkJackClick(worldX, worldY);
        if (jack && jack !== this.system.patchManager.startJack) {
          hoverJack = jack;
          break;
        }
      }
      this.system.patchManager.hoverJack = hoverJack;
      this.canvas.style.cursor = hoverJack ? 'crosshair' : 'default';
      e.preventDefault();
      return;
    }

    // === ПЕРЕТАСКИВАНИЕ КОМПОНЕНТА (ручки и т.д.) ===
    if (
      this.system.draggingComponent &&
      this.system.draggingComponent.type === 'component-drag'
    ) {
      if (this.system.draggingComponent.handleDrag) {
        this.system.draggingComponent.handleDrag(worldX, worldY);
      }
      e.preventDefault();
      return;
    }

    // === ПЕРЕТАСКИВАНИЕ СТИКЕРА ===
    if (
        this.system.draggingComponent &&
        this.system.draggingComponent.type === 'sticker-drag' &&
        this.system.draggingComponent.sticker
    ) {
        if (this.system.draggingComponent.handleDrag) {
            this.system.draggingComponent.handleDrag(worldX, worldY);
        }
        e.preventDefault();
        return;
    }

    // === ПЕРЕТАСКИВАНИЕ ПАНЕЛИ ===
    if (
      this.system.draggingComponent &&
      this.system.draggingComponent.type === 'drag' &&
      this.system.draggingComponent.module
    ) {
      if (this.system.draggingComponent.handleDrag) {
        this.system.draggingComponent.handleDrag(worldX, worldY);
      }
      e.preventDefault();
      return;
    }

    // === ПАНОРАМИРОВАНИЕ ===
    if (this.system.isPanning) {
        this.system.offsetX = this.system.startOffsetX + (x - this.system.startPanX);
        this.system.offsetY = this.system.startOffsetY + (y - this.system.startPanY);

        // ⭐ Панорамирование меняет вид — форсируем полную перерисовку каждый кадр
        if (this.system.forceRedraw) {
            this.system.forceRedraw();
        }

        e.preventDefault();
        return;
    }

    // === MARQUEE SELECTION ===
    if (this.system.marquee && this.system.marquee.active) {
        this.system.updateMarquee(worldX, worldY);
        e.preventDefault();
        return;
    }

    // === ПРАВЫЙ КЛИК НА ДЖЕКЕ ===
    if (e.button === 2 || e.ctrlKey) {
      const jack = this._getJackAtPositionFast(worldX, worldY);
      if (jack) {
        e.preventDefault();
        e.stopPropagation();
        if (this.system.jackContextMenu) {
          this.system.jackContextMenu.show(jack, e.clientX, e.clientY);
        }
        return;
      }
    }

    // === ОБНОВЛЕНИЕ HOVER-СОСТОЯНИЙ ===
    this.system.components.forEach((module) => {
      if (module.handleMouseMove) module.handleMouseMove(worldX, worldY);
    });

    // === ИЗМЕНЕНИЕ КУРСОРА (с кэшированием) ===
    const { jack, module } = this._getCursorInfo(worldX, worldY);
    if (jack) {
      this.canvas.style.cursor = 'pointer';
    } else if (module) {
      this.canvas.style.cursor = 'context-menu';
    } else if (
      !this.system.patchManager.draggingCable &&
      !this.system.isPanning
    ) {
      this.canvas.style.cursor = 'default';
    }
  }

  _getCursorInfo(worldX, worldY) {
    if (this._cursorCacheValid) {
      return this._cursorCache;
    }
    const jack = this._getJackAtPositionFast(worldX, worldY);
    const module = jack ? null : this._getModuleAtPositionFast(worldX, worldY);
    this._cursorCache = { jack, module };
    this._cursorCacheValid = true;
    return this._cursorCache;
  }

  _getModuleAtPositionFast(worldX, worldY) {
    for (let i = this.system.components.length - 1; i >= 0; i--) {
      const module = this.system.components[i];
      if (!module.isPointInsidePanel) continue;
      if (
        worldX >= module.x &&
        worldX <= module.x + module.width &&
        worldY >= module.y &&
        worldY <= module.y + module.height
      ) {
        return module;
      }
    }
    return null;
  }

  _getJackAtPositionFast(worldX, worldY) {
    for (let i = this.system.components.length - 1; i >= 0; i--) {
      const module = this.system.components[i];
      if (!module.components) continue;
      for (let j = module.components.length - 1; j >= 0; j--) {
        const comp = module.components[j];
        if (
          (comp.constructor.name === 'Input' ||
            comp.constructor.name === 'Output') &&
          comp.isPointInside &&
          comp.isPointInside(worldX, worldY)
        ) {
          return comp;
        }
      }
    }
    return null;
  }

  handleMouseUp(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const worldX = (x - this.system.offsetX) / this.system.scale;
    const worldY = (y - this.system.offsetY) / this.system.scale;

    // ⭐ Component-level mouseup (momentary buttons, etc.).
    //    No-op for most components; only ButtonText (mode='momentary')
    //    uses it to restore `returnState` after release.
    for (const panel of this.system.components) {
      if (!panel.components) continue;
      for (const comp of panel.components) {
        if (typeof comp.handleMouseUp === 'function') {
          try {
            comp.handleMouseUp(worldX, worldY);
          } catch (err) {
            console.warn('[EventManager] comp.handleMouseUp failed:', err);
          }
        }
      }
    }

    // Завершение перетаскивания кабеля
    if (
      this.system.patchManager.draggingCable ||
      this.system.patchManager.startJack
    ) {
      let endJack = null;
      for (let panel of this.system.components) {
        const jack = panel.checkJackClick(worldX, worldY);
        if (jack && jack !== this.system.patchManager.startJack) {
          endJack = jack;
          break;
        }
      }
      const cableCreated = this.system.patchManager.endCableDrag(endJack);
      if (!cableCreated && !endJack) {
        this.system.patchManager.cancelCableDrag();
      }

      if (this.system.forceRedraw) {
        this.system.forceRedraw();
      }

      e.preventDefault();
      return;
    }

    // Завершение перетаскивания компонента
    if (
      this.system.draggingComponent &&
      this.system.draggingComponent.type === 'component-drag'
    ) {
      if (this.system.draggingComponent.endDrag)
        this.system.draggingComponent.endDrag();
      this.system.draggingComponent = null;

      if (this.system.forceRedraw) {
        this.system.forceRedraw();
      }

      e.preventDefault();
      return;
    }

    // Завершение перетаскивания стикера
    if (
        this.system.draggingComponent &&
        this.system.draggingComponent.type === 'sticker-drag'
    ) {
        if (this.system.draggingComponent.endDrag) {
            this.system.draggingComponent.endDrag();
        }
        this.system.draggingComponent = null;
        if (this.system.forceRedraw) this.system.forceRedraw();
        e.preventDefault();
        return;
    }

    // Завершение перетаскивания панели
    if (
      this.system.draggingComponent &&
      this.system.draggingComponent.type === 'drag'
    ) {
      if (this.system.draggingComponent.endDrag)
        this.system.draggingComponent.endDrag();
      this.system.draggingComponent = null;

      if (this.system.forceRedraw) {
        this.system.forceRedraw();
      }

      e.preventDefault();
      return;
    }

    // Завершение панорамирования
    if (this.system.isPanning) {
      this.system.isPanning = false;
      this.canvas.style.cursor = 'default';
      e.preventDefault();
      return;
    }

    // === MARQUEE SELECTION ===
    if (this.system.marquee && this.system.marquee.active) {
        const addToSelection = e.shiftKey;
        this.system.endMarquee(addToSelection);
        e.preventDefault();
        return;
    }

    this.canvas.style.cursor = 'default';
  }

  handleMouseWheel(e) {
    e.preventDefault();

    const system = this.system;

    // Ctrl+колесо → zoom
    if (e.ctrlKey || e.metaKey) {
      const delta = -e.deltaY * 0.001;
      const oldScale = system.scale;
      system.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, system.scale + delta));

      // Zoom вокруг курсора
      const rect = this.canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const scaleFactor = system.scale / oldScale;
      system.offsetX = mouseX - (mouseX - system.offsetX) * scaleFactor;
      system.offsetY = mouseY - (mouseY - system.offsetY) * scaleFactor;

      system.forceRedraw();
      return;
    }

    // Shift+колесо → горизонтальный скролл
    // Обычное колесо → вертикальный скролл мира
    if (e.shiftKey) {
      system.offsetX -= e.deltaY;
    } else {
      system.offsetY -= e.deltaY;
    }

    system.forceRedraw();
  }

  handleContextMenu(e) {
    e.preventDefault();
    this.openContextMenuAtPosition(e.clientX, e.clientY);
    if (this.system.patchManager.startJack) {
      this.system.patchManager.cancelCableDrag();
    }
  }

  // === ВСПОМОГАТЕЛЬНЫЕ МЕТОДЫ ===

  openContextMenuAtPosition(screenX, screenY) {
    const rect = this.canvas.getBoundingClientRect();
    const canvasX = screenX - rect.left;
    const canvasY = screenY - rect.top;
    const worldPos = this.getWorldPosition(canvasX, canvasY);

    // ⭐ Сначала — стикеры (front, потом behind)
    const sticker = this.system.getStickerAtPosition(worldPos.x, worldPos.y, 'front')
        || this.system.getStickerAtPosition(worldPos.x, worldPos.y, 'behind');
    if (sticker) {
        this.system.selectSticker(sticker);
        this.system.stickerContextMenu?.show(sticker, screenX, screenY);
        return 'sticker';
    }

    const jack = this.getJackAtPosition(worldPos.x, worldPos.y);
    if (jack) {
      if (this.system.jackContextMenu) {
        this.system.jackContextMenu.show(jack, screenX, screenY);
      }
      return 'jack';
    }

    // ⭐ Компоненты с параметром (Knob/Slider) — приоритет выше модуля
    const comp = this.getComponentAtPosition(worldPos.x, worldPos.y);
    if (comp) {
      if (this.system.componentContextMenu) {
        this.system.componentContextMenu.show(comp, screenX, screenY);
      }
      return 'component';
    }

    const module = this.getModuleAtPosition(worldPos.x, worldPos.y);
    if (module) {
      if (this.system.moduleContextMenu) {
        this.system.moduleContextMenu.show(module, screenX, screenY);
      }
      return 'module';
    }

    if (this.system.contextMenu) {
      this.system.contextMenu.show(screenX, screenY);
    }
    return 'main';
  }


  updateMousePosition(x, y) {
    this.lastMouseX = x;
    this.lastMouseY = y;
  }

  /**
   * Найти компонент с параметром (Knob/Slider) по world-координатам.
   * @returns {Knob|Slider|null}
   */
  getComponentAtPosition(worldX, worldY) {
      for (let i = this.system.components.length - 1; i >= 0; i--) {
          const panel = this.system.components[i];
          if (!panel.components) continue;
          for (let j = panel.components.length - 1; j >= 0; j--) {
              const comp = panel.components[j];
              const name = comp.constructor?.name;
              if (name !== 'Knob' && name !== 'Slider') continue;
              if (comp.isPointInside && comp.isPointInside(worldX, worldY)) {
                  return comp;
              }
          }
      }
      return null;
  }

  getModuleAtPosition(worldX, worldY) {
    for (let i = this.system.components.length - 1; i >= 0; i--) {
      const module = this.system.components[i];
      if (
        module.isPointInsidePanel &&
        module.isPointInsidePanel(worldX, worldY)
      ) {
        return module;
      }
    }
    return null;
  }

  getJackAtPosition(worldX, worldY) {
    for (let panel of this.system.components) {
      const jack = panel.checkJackClick(worldX, worldY);
      if (jack) return jack;
    }
    return null;
  }

  getMousePosition() {
    return { x: this.lastMouseX, y: this.lastMouseY };
  }

  getWorldPosition(canvasX, canvasY) {
    return {
      x: (canvasX - this.system.offsetX) / this.system.scale,
      y: (canvasY - this.system.offsetY) / this.system.scale,
    };
  }
}
