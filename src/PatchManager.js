// src/PatchManager.js
import { Cable } from './Cable.js';
import { getCurrentTheme } from './theme/currentTheme.js';
import { CABLE_COLORS } from './constants.js';

export class PatchManager {
  constructor(system) {
    this.system = system;
    this.cables = [];
    this.draggingCable = null;
    this.startJack = null;
    this.hoverJack = null;

    // ⭐ CABLE_COLORS теперь из constants.js
    this.CABLE_COLORS = CABLE_COLORS;
  }

  // === ОСНОВНЫЕ ОПЕРАЦИИ С КАБЕЛЯМИ ===

  /**
   * @param {BaseJack} fromJack
   * @param {BaseJack} toJack
   * @returns {Promise<Cable|null>}
   */
  async addCable(fromJack, toJack) {
      if (this.system?.locked) {
          this.system.showNotification?.('🔒 Patch is locked');
          return null;
      }
      if (!this.canConnect(fromJack, toJack)) {
          return null;
      }

      let actualFrom = fromJack;
      let actualTo = toJack;
      // Нормализуем направление: всегда от Output к Input
      if (fromJack.direction === 'input' && toJack.direction === 'output') {
          actualFrom = toJack;
          actualTo = fromJack;
      }

      // Если на вход уже что-то подключено, удаляем старый кабель (silent, чтобы не триггерить undo/recompile дважды)
      const existingTo = this.cables.find(c => c.toJack === actualTo);
      if (existingTo) {
          await this.removeCable(existingTo, { silent: true });
      }

      const cableColor = this.determineCableColor(actualFrom);
      const cable = new Cable(actualFrom, actualTo, cableColor);

      // ⭐ Снимок ДО изменения для корректного Undo
      const snapshot = this.system.exportPatchToJson();

      // ⭐ Атомарная транзакция: мутация состояния + уведомление подписчиков
      await this.system.patch.transaction('Add cable', async () => {
          this.cables.push(cable);
          this.system.patch.addCable(cable);
      });

      this.updateJackConnection(actualFrom, cable);
      this.updateJackConnection(actualTo, cable);
      console.log(`✅ Cable added (color: ${cableColor}). Total: ${this.cables.length}`);

      if (this.system) this.system.renderer.invalidate('cables');
      if (this.system?.csoundGen) this.system.csoundGen.addCable(cable);

      // ⭐ recomputeVariantUI обновляет UI, но больше не должен вызывать recompile вручную,
      // так как подписчик Patch уже запланировал его один раз при 'cable' change.
      if (this.system?.recomputeVariantUI) {
          this.system.recomputeVariantUI([actualFrom.parentModule, actualTo.parentModule]);
      }

      // ⭐ Передаём снимок ДО изменения в UndoManager
      if (this.system?.undoManager) {
          this.system.undoManager.push('Add cable', snapshot);
      }

      return cable;
  }

  /**
   * @param {Cable} cable
   * @param {{ silent?: boolean, force?: boolean }} [opts]
   * @returns {Promise<void>}
   */
  async removeCable(cable, opts = {}) {
      if (this.system?.locked && !opts.force) {
          this.system.showNotification?.('🔒 Patch is locked');
          return;
      }

      const index = this.cables.indexOf(cable);
      if (index === -1) return;

      const fromJack = cable.fromJack;
      const toJack = cable.toJack;

      // ⭐ Снимок ДО изменения для корректного Undo
      const snapshot = this.system.exportPatchToJson();

      // ⭐ Атомарная транзакция
      await this.system.patch.transaction('Remove cable', async () => {
          this.cables.splice(index, 1);
          this.system.patch.removeCable(cable.id);
      });

      // Визуальная и логическая очистка джеков
      if (fromJack) fromJack.removeCable(cable);
      if (toJack) toJack.removeCable(cable);
      cable.disconnect();
      if (fromJack) fromJack.updateCenterColor(fromJack.getEffectiveColor());
      if (toJack) toJack.updateCenterColor(toJack.getEffectiveColor());

      if (this.system) this.system.renderer.invalidate('cables');
      if (this.system?.csoundGen) this.system.csoundGen.removeCable(cable);

      // ⭐ Осциллограф: убираем канал, привязанный к этому кабелю
      if (this.system?.scopeWindow?.removeChannel) {
          this.system.scopeWindow.removeChannel(cable.id);
      }
      if (this.system?.csoundEngine?.unregisterScopeTable) {
          this.system.csoundEngine.unregisterScopeTable(cable.id);
      }

      // ⭐ Внутренний вызов (например, из addCable при замене кабеля) — не дёргаем вариант/recompile/undo
      if (opts.silent) return;

      if (this.system?.recomputeVariantUI) {
          this.system.recomputeVariantUI(
              [fromJack?.parentModule, toJack?.parentModule].filter(Boolean)
          );
      }

      // ⭐ Передаём снимок ДО изменения в UndoManager
      if (this.system?.undoManager) {
          this.system.undoManager.push('Delete cable', snapshot);
      }
  }

  /**
   * Начать перетаскивание конца существующего кабеля.
   * @param {Cable} cable
   * @param {'from'|'to'} endpoint — какой конец тащим
   * @param {number} mouseX
   * @param {number} mouseY
   */
  startCableEndpointDrag(cable, endpoint, mouseX, mouseY) {
      // ⭐ Для обоих случаев startJack = выход (fromJack)
      // - Если тащим ВЫХОД (from) → создаём НОВЫЙ кабель от того же выхода
      // - Если тащим ВХОД (to) → переподключаем существующий кабель (начинаем от выхода)
      this.startJack = cable.fromJack;
      
      this.draggingCable = {
          from: cable.fromJack,
          to: { x: mouseX, y: mouseY },
          isDragging: true,
          existingCable: cable,
          endpoint: endpoint,
      };

      // ⭐ РАЗЛИЧИЕМ поведение:
      // - ВЫХОД (from) → старый кабель НЕ трогаем, создаём новый
      // - ВХОД (to) → старый кабель скрываем (будем переподключать или удалять)
      if (endpoint === 'to') {
          cable.isActive = false;
          if (this.system) this.system.renderer.invalidate('cables');
      }
      // Для 'from' — ничего не делаем, старый кабель остаётся видимым

      return true;
  }

  getCablesForJack(jack) {
    return this.cables.filter(
      (cable) => cable.fromJack === jack || cable.toJack === jack,
    );
  }

  disconnectJack(jack) {
    const cables = this.getCablesForJack(jack);
    console.log(
      `Отключаем ${cables.length} кабелей от джека ${jack.label || jack.id}`,
    );

    cables.forEach((cable) => {
      this.removeCable(cable);
    });

    return cables.length;
  }

  changeCableColor(jack, colorHex, isVisual = true) {
      if (!isVisual) {
          console.warn('Functional cable color is determined by jack type');
          return 0;
      }
      const cables = this.getCablesForJack(jack);
      cables.forEach(c => c.setVisualColor(colorHex));
      if (this.system) {
          this.system.renderer.invalidate('cables');
      }
      return cables.length;
  }

  resetCableColors(jack) {
      const cables = this.getCablesForJack(jack);
      cables.forEach(c => c.resetVisualColor());
      jack.updateCenterColor(jack.getEffectiveColor());
      if (this.system) {
          this.system.renderer.invalidate('cables');
      }
      return cables.length;
  }

  determineCableColor(fromJack) {
      return CABLE_COLORS[fromJack.type] || CABLE_COLORS.other;
  }


  updateJackConnection(jack, cable) {
      jack.addCable(cable);
      // ⭐ цвет центра = тип самого джека, не цвет кабеля
      jack.updateCenterColor(jack.getEffectiveColor());
  }

  clear() {
      this.cables.forEach(cable => {
          if (cable.fromJack) cable.fromJack.removeCable(cable);
          if (cable.toJack) cable.toJack.removeCable(cable);
          cable.disconnect();
      });

      this.cables = [];

      // ⭐ Patch transaction — генерирует событие onChange
      if (this.system?.patch) {
          this.system.patch.transaction('Clear cables', () => {
              this.system.patch.clearCables();
          });
      }

      if (this.system) {
          this.system._cablesDirty = true;
          if (this.system.forceRedraw) this.system.forceRedraw();
      }

      if (this.system?.csoundGen) this.system.csoundGen.clearCables();
      // ⭐ один recompute на весь clear
      if (this.system?.recomputeVariantUI) this.system.recomputeVariantUI();
      if (this.system?.csoundEngine?.state === 'running') {
          this.system._recompileDebounced();
      }
  }

  // === ПРОВЕРКИ СОЕДИНЕНИЙ ===
  canConnect(jack1, jack2) {
    if (!jack1 || !jack2) return false;
    if (!jack1.parentModule || !jack2.parentModule) {
        console.error('❌ Jacks must have parent modules');
        return false;
    }

    // Нельзя подключить к самому себе
    if (jack1 === jack2) {
      console.log('❌ Cannot connect to itself');
      return false;
    }

    // в canConnect, после проверки jack1 === jack2:
    if (jack1.parentModule === jack2.parentModule) {
        console.log('❌ Cannot connect within same module');
        return false;
    }

    // Нельзя подключить выход к выходу
    if (jack1.direction === 'output' && jack2.direction === 'output') {
      console.log('❌ Cannot connect output to output');
      return false;
    }

    // Проверяем слои (только если модули в разных слоях)
    if (jack1.parentModule.layer !== jack2.parentModule.layer) {
      console.error(
        `❌ Cross-layer cable: ${jack1.parentModule.layer} ↔ ${jack2.parentModule.layer}`,
      );

      if (this.system && this.system.showNotification) {
        const layerNames = { voice: 'VA', fx: 'FX' };
        this.system.showNotification(
          `❌ Cannot connect ${layerNames[jack1.parentModule.layer]} ↔ ${layerNames[jack2.parentModule.layer]}`,
        );
      }

      return false;
    }

    return true;
  }

  // === ПЕРЕТАСКИВАНИЕ КАБЕЛЕЙ ===
  startCableDrag(jack, mouseX, mouseY) {
    // Используем безопасный метод получения центра
    const jackCenter = jack.getCenter
      ? jack.getCenter()
      : jack.center || { x: mouseX, y: mouseY };

    this.startJack = jack;
    this.draggingCable = {
      from: jack,
      to: { x: mouseX, y: mouseY }, // Используем мировые координаты мыши
      isDragging: true,
    };

    return true;
  }

  updateCableDrag(mouseX, mouseY) {
    if (this.draggingCable) {
      this.draggingCable.to = { x: mouseX, y: mouseY };
    }
  }

  /**
   * Проверить, можно ли переподключить указанный конец кабеля к новому джеку.
   * Правила те же, что и для нового соединения, но с учётом того, что второй
   * конец кабеля уже занят.
   */
  _canReconnectEndpoint(cable, newJack, endpoint) {
      if (!newJack || !newJack.parentModule) return false;

      const fixedJack = (endpoint === 'from') ? cable.toJack : cable.fromJack;
      if (!fixedJack || !fixedJack.parentModule) return false;

      // Направление: from — всегда output, to — всегда input
      if (endpoint === 'from' && newJack.direction !== 'output') return false;
      if (endpoint === 'to'   && newJack.direction !== 'input')  return false;

      // Нельзя в тот же джек, где сейчас сидит зафиксированный конец
      if (newJack === fixedJack) return false;

      // Нельзя в тот же джек, который мы оторвали (бессмысленно)
      const draggedJack = (endpoint === 'from') ? cable.fromJack : cable.toJack;
      if (newJack === draggedJack) return false;

      // Нельзя внутри одного модуля
      if (fixedJack.parentModule === newJack.parentModule) return false;

      // Нельзя跨层
      if (fixedJack.parentModule.layer !== newJack.parentModule.layer) return false;

      return true;
  }

  /**
   * Проверить, кликнули ли по концу кабеля (рядом с джеком).
   * Возвращает { cable, endpoint } или null.
   * @param {number} x
   * @param {number} y
   * @param {number} threshold — радиус захвата
   */
  checkCableEndpointClick(x, y, threshold = 18) {
      // Перебираем в обратном порядке — верхние кабели приоритетнее
      for (let i = this.cables.length - 1; i >= 0; i--) {
          const cable = this.cables[i];
          const endpoint = cable.getEndpointAt?.(x, y, threshold);
          if (endpoint) return { cable, endpoint };
      }
      return null;
  }

  /**
   * Переподключить конец кабеля к новому джеку.
   * @param {Cable} cable
   * @param {BaseJack} newJack
   * @param {'from'|'to'} endpoint
   */
  async reconnectCable(cable, newJack, endpoint) {
      const oldJack = (endpoint === 'from') ? cable.fromJack : cable.toJack;

      // Если на вход уже что-то подключено — silently убираем старый кабель-конкурент
      if (endpoint === 'to') {
          const existingTo = this.cables.find(
              c => c !== cable && c.toJack === newJack
          );
          if (existingTo) {
              await this.removeCable(existingTo, { silent: true });
          }
      }

      // ⭐ Снимок ДО для Undo
      const snapshot = this.system?.exportPatchToJson?.();

      // Мутация + уведомление подписчиков
      await this.system.patch.transaction('Reconnect cable', async () => {
          if (endpoint === 'from') {
              cable.fromJack = newJack;
          } else {
              cable.toJack = newJack;
          }
          // тип/цвет кабеля пересчитываем от нового output
          cable.typeColor = this.determineCableColor(cable.fromJack);
      });

      // Развязываем старый джек
      if (oldJack) oldJack.removeCable(cable);
      // Привязываем новый
      newJack.addCable(cable);
      newJack.updateCenterColor(newJack.getEffectiveColor());
      if (oldJack) oldJack.updateCenterColor(oldJack.getEffectiveColor());

      if (this.system) this.system.renderer.invalidate('cables');

      // Csound-генератор: пересобрать этот кабель
      if (this.system?.csoundGen) {
          this.system.csoundGen.removeCable?.({ id: cable.id }); // если есть такая логика
          this.system.csoundGen.addCable(cable);
      }

      // UI
      if (this.system?.recomputeVariantUI) {
          const affectedModules = [
              cable.fromJack?.parentModule,
              cable.toJack?.parentModule,
              oldJack?.parentModule,
          ].filter(Boolean);
          this.system.recomputeVariantUI(affectedModules);
      }

      // Undo
      if (this.system?.undoManager && snapshot) {
          this.system.undoManager.push('Reconnect cable', snapshot);
      }

      console.log(
          `🔀 Cable ${cable.id.slice(0, 8)}… reconnected (${endpoint} → ${newJack.label || newJack.id})`
      );
  }


  endCableDrag(endJack) {
      if (!this.startJack) {
          this.cancelCableDrag();
          return null;
      }

      // ⭐ ВЕТКА: перетаскивали конец существующего кабеля
      if (this.draggingCable?.existingCable) {
          const cable    = this.draggingCable.existingCable;
          const endpoint = this.draggingCable.endpoint;

          if (endpoint === 'from') {
              // ⭐ ТАЩИМ ВЫХОД → ДУБЛИРОВАНИЕ: создаём НОВЫЙ кабель
              // Старый кабель уже на месте (не трогали)
              
              if (!endJack) {
                  // Отпустили в пустоту → просто отменяем drag
                  this.cancelCableDrag();
                  return cable;
              }

              const fromJack = this.startJack; // выход (cable.fromJack)
              const toJack   = endJack;        // новый вход

              if (toJack.direction !== 'input') {
                  this.cancelCableDrag();
                  return cable;
              }

              if (!this.canConnect(fromJack, toJack)) {
                  this.cancelCableDrag();
                  return cable;
              }

              // Создаём НОВЫЙ кабель (старый остаётся)
              const newCable = this.addCable(fromJack, toJack);
              this.cancelCableDrag();
              return newCable;

          } else {
              // ⭐ ТАЩИМ ВХОД → ПЕРЕПОДКЛЮЧЕНИЕ или УДАЛЕНИЕ
              // Старый кабель был скрыт (isActive = false)
              
              // Восстанавливаем видимость (на случай отмены)
              cable.isActive = true;

              if (!endJack) {
                  // Отпустили в пустоту → удаляем
                  this.removeCable(cable);
                  this.cancelCableDrag();
                  return null;
              }

              if (this._canReconnectEndpoint(cable, endJack, endpoint)) {
                  // Переподключаем к новому входу
                  this.reconnectCable(cable, endJack, endpoint);
                  this.cancelCableDrag();
                  return cable;
              }

              // Не удалось переподключить → удаляем
              this.removeCable(cable);
              this.cancelCableDrag();
              return null;
          }
      }

      // === Обычная ветка: создание нового кабеля ===
      if (!endJack) {
          this.cancelCableDrag();
          return null;
      }

      let fromJack = this.startJack;
      let toJack   = endJack;

      if (fromJack.direction === 'input' && toJack.direction === 'output') {
          fromJack = endJack;
          toJack   = this.startJack;
      }

      if (fromJack.direction !== 'output' || toJack.direction !== 'input') {
          this.cancelCableDrag();
          return null;
      }

      if (!this.canConnect(fromJack, toJack)) {
          this.cancelCableDrag();
          return null;
      }

      const cable = this.addCable(fromJack, toJack);
      this.cancelCableDrag();
      return cable;
  }
  
  cancelCableDrag() {
    this.draggingCable = null;
    this.startJack = null;
    this.hoverJack = null;
  }

  // === ОТРИСОВКА ===
  draw(ctx, layerName = null) {
    // Рисуем кабели указанного слоя
    //console.log('🎨 PatchManager.draw() called');
    //console.log('  Total cables:', this.cables.length);
    //console.log('  Layer filter:', layerName);
    if (layerName) {
      this.cables.forEach((cable) => {
        const fromModule = cable.fromJack?.parentModule;
        const toModule = cable.toJack?.parentModule;

        if (!fromModule || !toModule) return;

        if (fromModule.layer === layerName && toModule.layer === layerName) {
          cable.draw(ctx);
        }
      });
    } else {
      // Рисуем все кабели
      this.cables.forEach((cable) => cable.draw(ctx));
    }

    // Рисуем перетаскиваемый кабель поверх всего
    if (this.draggingCable && this.draggingCable.isDragging) {
      this.drawDraggingCable(ctx);
    }
  }

  drawDraggingCable(ctx, offsetX = 0, offsetY = 0, scale = 1) {
    if (!this.draggingCable) return;

    const theme = getCurrentTheme();
    const isLcd = theme.isLcd;
    const jack = this.draggingCable.from;
    const cableType = jack?.type || 'audio';

    const from = jack.center || { x: 0, y: 0 };
    const to = this.draggingCable.to;

    // Простое преобразование в экранные координаты
    const screenFrom = {
      x: from.x * scale + offsetX,
      y: from.y * scale + offsetY,
    };

    const screenTo = {
      x: to.x * scale + offsetX,
      y: to.y * scale + offsetY,
    };

    // ⭐ Цвет как у обычного кабеля: LCD → из темы, classic → из палитры
    const strokeColor = isLcd
      ? theme.getCableColor(cableType)
      : (this.CABLE_COLORS[cableType] || this.CABLE_COLORS.other);

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = theme.getCableWidth(cableType);
    ctx.lineCap = 'round';

    // ⭐ Свечение в LCD
    if (theme.shouldGlowCable()) {
      theme.applyGlow(ctx);
    }

    ctx.setLineDash([5, 3]);

    ctx.beginPath();
    ctx.moveTo(screenFrom.x, screenFrom.y);

    const midX = (screenFrom.x + screenTo.x) / 2;
    const dx = Math.abs(screenTo.x - screenFrom.x);
    const dy = Math.abs(screenTo.y - screenFrom.y);

    const sagBase = Math.min(dx * 0.3, 100) + dy * 0.15;
    const sag = sagBase;   // для перетаскивания без randomFactor — детерминированно

    const ctrl1Y = screenFrom.y + sag;
    const ctrl2Y = screenTo.y   + sag;

    ctx.bezierCurveTo(
        midX, ctrl1Y,
        midX, ctrl2Y,
        screenTo.x, screenTo.y
    );
    ctx.stroke();
    ctx.setLineDash([]);

    theme.clearGlow(ctx);
  }


  /**
   * Сдвинуть все кабели патча в случайные положения.
   * @param {number} range — максимальный сдвиг в px
   */
  shakeAllCables(range = 80) {
    this.cables.forEach((cable, i) => {
      // Небольшая задержка — эффект «волны»
      const delay = i * 40;
      setTimeout(() => cable.nextShape(range), delay);
    });
  }

  /**
   * Сдвинуть только кабели, подключённые к джеку.
   */
  shakeJackCables(jack, range = 80) {
    const cables = this.getCablesForJack(jack);
    cables.forEach((cable, i) => {
      const delay = i * 30;
      setTimeout(() => cable.nextShape(range), delay);
    });
    return cables.length;
  }

  /** Есть ли хоть один активный переход формы. */
  hasActiveTransitions() {
    return this.cables.some((c) => c.isTransitioning());
  }

  /** Обновить все активные переходы (вызывается из animate). */
  updateShapes() {
    this.cables.forEach((c) => c.updateShape());
  }

  /** Сбросить форму всех кабелей в базовую. */
  resetAllShapes() {
    this.cables.forEach((c, i) => {
      setTimeout(() => c.resetShape(), i * 30);
    });
  }


  // === УТИЛИТЫ ===

  findCableById(id) {
    return this.cables.find((c) => c.id === id);
  }

  findCablesByModule(moduleId) {
    return this.cables.filter((cable) => {
      const fromModuleId = cable.fromJack?.parentModule?.moduleId;
      const toModuleId = cable.toJack?.parentModule?.moduleId;

      return fromModuleId === moduleId || toModuleId === moduleId;
    });
  }

  checkCableClick(x, y) {
    for (let i = this.cables.length - 1; i >= 0; i--) {
      if (this.cables[i].contains(x, y)) {
        return this.cables[i];
      }
    }
    return null;
  }
}
