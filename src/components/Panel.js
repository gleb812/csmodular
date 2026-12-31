import { getCurrentTheme } from '../theme/currentTheme.js';
import {
  PANEL_WIDTH,
  PANEL_GRID_WIDTH,
  BASE_STEP_X,
  BASE_STEP_Y,
  MAX_SANE_DISTANCE_GRID
} from '../constants.js';

export class Panel {
  constructor(gridX, gridY, gridWidth, gridHeight, title, bgImage = null) {
    this.gridX = gridX;
    this.gridY = gridY;
    this.gridWidth = gridWidth || PANEL_GRID_WIDTH;
    this.gridHeight = gridHeight;
    this.pixelX = null; // будет вычисляться
    this.pixelY = null; // будет вычисляться

    // Pixel координаты из grid
    this.width = PANEL_WIDTH;
    this.height = this.gridHeight * BASE_STEP_Y;

    this.title = title;
    this.components = [];
    this.bgImage = bgImage;
    this.originalWidth = this.width;
    this.originalHeight = this.height;

    this.opacity = 1.0;
    this.bgOpacity = 1.0;
    this.isDragging = false;
    this._dragStartGridX = this.gridX;
    this._dragStartGridY = this.gridY;
    this.dragOffsetX = 0;
    this.dragOffsetY = 0;
    this.isResizing = false;
    this.resizeHandleSize = 10;

    this.lastValidGridX = gridX; // Добавь это
    this.lastValidGridY = gridY; // Добавь это
    this.dragOffsetGridX = 0; // Добавь это
    this.dragOffsetGridY = 0; // Добавь это
    this.isSelected = false;

    this.customColor = null; // ← ДОБАВЛЯЕМ! null = использовать дефолт '#606060'
    this.defaultColor = '#606060'; // дефолтный серый
    this.dirty = true; // по умолчанию true, чтобы отрисовался при создании
    this.parentSystem = null; // ссылка на систему (устанавливается при создании)

    this.componentType = this.constructor.name;
  }

  addComponent(component) {
    this.components.push(component);
    // Сортируем компоненты по zIndex
    this.sortComponentsByZIndex();
    return component;
  }

  sortComponentsByZIndex() {
    if (this.components.length === 0) return;
    // Сортируем от меньшего к большему (от фона к переднему плану)
    this.components.sort((a, b) => {
      const aZ = a.zIndex || 0;
      const bZ = b.zIndex || 0;
      // Если zIndex одинаковые, сохраняем исходный порядок
      if (aZ === bZ) {
        return this.components.indexOf(a) - this.components.indexOf(b);
      }
      return aZ - bZ;
    });
  }

  // Метод для установки выделения
  setSelected(selected) {
    this.isSelected = selected;
  }

  setPixelPosition(x, y) {
    this.pixelX = x;
    this.pixelY = y;

    if (this.components) {
      this.components.forEach((comp, idx) => {
        if (comp.relX !== undefined && comp.relY !== undefined) {
          // ВАЖНО: x, y должны быть мировыми координатами!
          comp.x = x + comp.relX;
          comp.y = y + comp.relY;
        }
      });
    }
    // ===== ДОБАВИТЬ =====
    this.setDirty(true);
  }

  draw(ctx) {
    if (!this.dirty) return;
    if (this.pixelX === null || this.pixelY === null) return;

    const theme = getCurrentTheme();
    const isLcd = theme.isLcd;

    ctx.save();
    ctx.globalAlpha = this.opacity;

    // === ФОН ПАНЕЛИ ===
    if (isLcd) {
      ctx.fillStyle = theme.getSurfaceColor();
    } else {
      const bgColor = this.customColor || this.defaultColor || '#606060';
      ctx.fillStyle = bgColor;
    }
    ctx.fillRect(this.pixelX, this.pixelY, this.width, this.height);

    // === FX-ПОЛОСКА (слева, внутри панели) ===
    if (this.layer === 'fx') {
      const stripeWidth = 3;
      if (isLcd) {
        ctx.fillStyle = theme.getAccentColor();
        theme.applyGlow(ctx);
      } else {
        ctx.fillStyle = '#f59e0b';   // amber для classic
      }
      ctx.fillRect(this.pixelX, this.pixelY, stripeWidth, this.height);
      theme.clearGlow(ctx);
    }

    // === РАМКА ===
    if (isLcd) {
      ctx.strokeStyle = theme.getLineColor();
      ctx.lineWidth = theme.lineWidth(1.5);
      theme.applyGlow(ctx);
    } else {
      ctx.strokeStyle = '#444';
      ctx.lineWidth = 2;
    }
    ctx.strokeRect(this.pixelX, this.pixelY, this.width, this.height);
    theme.clearGlow(ctx);

    // === ТЕКСТ (название модуля) ===
    if (isLcd) {
      ctx.fillStyle = theme.getTextColor();
      ctx.font = '12px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      theme.applyGlow(ctx);
      ctx.fillText(this.title, this.pixelX + 4, this.pixelY + 12);
      theme.clearGlow(ctx);
    } else {
      ctx.fillStyle = '#fff';
      ctx.font = '12px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(this.title, this.pixelX + 4, this.pixelY + 12);
    }

    // === ТЕКСТ ПРОЗРАЧНОСТИ (только при bgImage) ===
    if (this.bgImage) {
      ctx.fillStyle = isLcd ? theme.getTextColor() : 'rgba(255, 255, 255, 0.8)';
      ctx.font = '10px Arial';
      ctx.textAlign = 'left';
      ctx.fillText(
        `UI: ${Math.round(this.opacity * 100)}%`,
        this.pixelX + 5,
        this.pixelY + this.height - 8,
      );
    }

    // ⭐ Динамические компоненты (LED, MiniVU, Graph) рисуются на отдельном слое
    const DYNAMIC_TYPES = ['LED', 'MiniVU', 'Graph'];
    this.components.forEach((comp) => {
        if (DYNAMIC_TYPES.includes(comp.constructor.name)) return;
        comp._panelHeight = this.height;
        comp.draw(ctx);
    });

    ctx.restore();
    this.dirty = false;
  }


  drawOverlays(ctx) {
      this.components.forEach(comp => {
          if (typeof comp.drawOverlay === 'function') {
              comp.drawOverlay(ctx);
          }
      });
  }

  setUIOpacity(opacity) {
    this.opacity = Math.max(0, Math.min(1, opacity));
  }

  // В Panel.js - добавь метод

  setDirty(dirty = true) {
      this.dirty = dirty;

      if (this.components) {
          this.components.forEach((comp) => {
              if (typeof comp.setDirty === 'function') {
                  comp.setDirty(dirty);
              } else {
                  comp.dirty = dirty;
              }
          });
      }

      if (this.parentSystem) {
          this.parentSystem.renderer.invalidate(this.layer);
      }
  }


  setLedDirty() {
      this.dirty = true;
      if (this.parentSystem) {
          // Изменение LED затрагивает и слой модуля, и кабели (из-за overlay)
          this.parentSystem.renderer.invalidate('all');
      }
  }

  setBackground(image) {
    this.bgImage = image;
    if (image) {
      this.originalWidth = image.width;
      this.originalHeight = image.height;
      this.width = image.width;
      this.height = image.height;
    }
  }

  checkJackClick(x, y) {
    // Проверяем клик на джеках
    for (const component of this.components) {
      if (
        (component.constructor?.name === 'Input' ||
          component.constructor?.name === 'Output') &&
        component.contains(x, y, this)
      ) {
        // Добавляем ссылку на модуль
        component.module = this;
        component.moduleId = this.moduleId;

        return component;
      }
    }
    return null;
  }

  handleMouseMove(x, y) {
    this.components.forEach((comp) => {
      if (comp.handleMouseMove) comp.handleMouseMove(x, y);
    });
  }

// Panel.js — ЗАМЕНИТЬ startDrag целиком

  startDrag(startX, startY, systemRef) {
      if (!this.isPointInsidePanel(startX, startY)) return null;
      
      this.isDragging = true;
      
      const grid = systemRef?.grid;
      if (!grid) {
          console.warn('startDrag: no grid in system');
          return null;
      }
      
      // ⭐ Запоминаем НАЧАЛЬНУЮ позицию курсора в grid-координатах
      const snapped = grid.snapToGrid(startX, startY);
      this._dragStartCursorGridX = snapped.gridX;
      this._dragStartCursorGridY = snapped.gridY;
      
      // ⭐ Запоминаем НАЧАЛЬНУЮ позицию модуля
      this._dragStartModuleGridX = this.gridX;
      this._dragStartModuleGridY = this.gridY;
      
      // ⭐ Если это group drag — запоминаем начальные позиции всех выбранных модулей
      const selectedModules = systemRef?.getSelectedModules?.() || [];
      const groupStartPositions = new Map();
      
      if (selectedModules.length > 1 && systemRef.isModuleSelected(this)) {
          for (const module of selectedModules) {
              groupStartPositions.set(module, {
                  startX: module.gridX,
                  startY: module.gridY,
              });
          }
      }
      
      return {
          handleDrag: (x, y) => this.handlePanelDrag(x, y, systemRef, groupStartPositions),
          endDrag: () => {
              this.isDragging = false;
          },
          type: 'drag',
          module: this,
      };
  }

  // Временная отладка в Panel.js
  isPointInsidePanel(px, py) {
    if (this.pixelX === null || this.pixelY === null) {
      return false;
    }

    const isInside =
      px >= this.pixelX &&
      px <= this.pixelX + this.width &&
      py >= this.pixelY &&
      py <= this.pixelY + this.height;
    return isInside;
  }

  // Panel.js — ЗАМЕНИТЬ handlePanelDrag целиком

  handlePanelDrag(x, y, systemRef = null, groupStartPositions = null) {
      const sys = systemRef || this.parentSystem;
      if (sys?.locked) return;
      if (!this.isDragging) return;
      
      const grid = systemRef?.grid;
      if (!grid) return;
      
      // ⭐ Текущая позиция курсора в grid-координатах
      const snapped = grid.snapToGrid(x, y);
      
      // ⭐ Считаем смещение курсора от НАЧАЛЬНОЙ позиции (в grid-единицах)
      const cursorDeltaX = snapped.gridX - this._dragStartCursorGridX;
      const cursorDeltaY = snapped.gridY - this._dragStartCursorGridY;
      
      // ⭐ Целевая позиция = начальная позиция модуля + смещение курсора
      let targetGridX = this._dragStartModuleGridX + cursorDeltaX;
      let targetGridY = this._dragStartModuleGridY + cursorDeltaY;
      
      // ⭐ Округляем до разрешённой сетки (multX/multY)
      if (grid.snap) {
          targetGridX = Math.round(targetGridX / grid.multX) * grid.multX;
          targetGridY = Math.round(targetGridY / grid.multY) * grid.multY;
      }
      
      // ⭐ Group drag: перемещаем все выбранные модули
      if (groupStartPositions && groupStartPositions.size > 1) {
          const deltaX = targetGridX - this._dragStartModuleGridX;
          const deltaY = targetGridY - this._dragStartModuleGridY;
          
          // Проверяем коллизии ТОЛЬКО для основного модуля
          if (systemRef && this.layer) {
              const canMove = systemRef.isGridCellFree(
                  this.layer,
                  targetGridX,
                  targetGridY,
                  this.gridWidth,
                  this.gridHeight,
                  this,
              );
              if (!canMove) return;
              
              // SOFT LIMIT
              const sane = systemRef.layerManager?.checkSaneDistance(
                  this.layer,
                  targetGridX,
                  targetGridY,
                  this.gridWidth,
                  this.gridHeight,
                  this,
              );
              if (sane && !sane.ok) {
                  const now = performance.now();
                  if (!systemRef._lastSaneWarnAt || now - systemRef._lastSaneWarnAt > 600) {
                      systemRef._lastSaneWarnAt = now;
                      systemRef.showNotification?.(
                          `📏 Слишком далеко от ближайшего модуля ` +
                          `(${sane.distance} > ${MAX_SANE_DISTANCE_GRID})`,
                      );
                  }
                  return;
              }
          }
          
          // Перемещаем все модули синхронно
          for (const [module, startPositions] of groupStartPositions) {
              module.gridX = startPositions.startX + deltaX;
              module.gridY = startPositions.startY + deltaY;
              module.lastValidGridX = module.gridX;
              module.lastValidGridY = module.gridY;
              module.setDirty(true);
          }
          systemRef.minimap?._markDirty();
          
          return;
      }
      
      // ⭐ Одиночный drag (старая логика, но с новым расчётом)
      if (systemRef && this.layer) {
          const canMove = systemRef.isGridCellFree(
              this.layer,
              targetGridX,
              targetGridY,
              this.gridWidth,
              this.gridHeight,
              this,
          );
          if (!canMove) return;
          
          // SOFT LIMIT
          const sane = systemRef.layerManager?.checkSaneDistance(
              this.layer,
              targetGridX,
              targetGridY,
              this.gridWidth,
              this.gridHeight,
              this,
          );
          if (sane && !sane.ok) {
              const now = performance.now();
              if (!systemRef._lastSaneWarnAt || now - systemRef._lastSaneWarnAt > 600) {
                  systemRef._lastSaneWarnAt = now;
                  systemRef.showNotification?.(
                      `📏 Слишком далеко от ближайшего модуля ` +
                      `(${sane.distance} > ${MAX_SANE_DISTANCE_GRID})`,
                  );
              }
              return;
          }
          
          this.gridX = targetGridX;
          this.gridY = targetGridY;
          this.lastValidGridX = targetGridX;
          this.lastValidGridY = targetGridY;
          this.setDirty(true);
          systemRef.minimap?._markDirty();
      } else {
          this.gridX = targetGridX;
          this.gridY = targetGridY;
          this.setDirty(true);
          systemRef.minimap?._markDirty();
      }
  }

  endPanelDrag() {
      const moved = this.isDragging &&
          (this.gridX !== this._dragStartGridX || this.gridY !== this._dragStartGridY);
      this.isDragging = false;
      this.isResizing = false;
      if (moved) {
          this.parentSystem?.undoManager?.push('Move module');
      }
  }

  setOpacity(opacity) {
    this.opacity = Math.max(0, Math.min(1, opacity));
  }
}
