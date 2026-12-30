// components/Knob.js
import { BaseComponent } from './BaseComponent.js';
import { getCurrentTheme } from '../theme/currentTheme.js';

export class Knob extends BaseComponent {
    static SIZES = {
        SMALL: 'small',
        MEDIUM: 'medium', 
        BIG: 'big'
    };
    
    static SIZE_VALUES = {
        small: 16,
        medium: 24,
        big: 36
    };

    constructor(x, y, size = 'medium', min = 0, max = 100, value = 50, showZeroIndicator = false, infoFunc = 0) {
        let actualSize;
        
        if (typeof size === 'string') {
            actualSize = Knob.SIZE_VALUES[size] || Knob.SIZE_VALUES.medium;
        } else {
            actualSize = size;
        }
        
        super(x, y, actualSize, actualSize);

        this.supportsDrag = true;
        this.isInteractive = true;
        
        this.sizeParam = size;
        this.actualSize = actualSize;
        this.min = min;
        this.max = max;
        this.value = value;
        this.showZeroIndicator = showZeroIndicator;
        this.infoFunc = infoFunc;
        this.mappingTable = null;   // имя таблицы из value_maps.json, например 'Level_dB'
        // Улучшенное состояние перетаскивания
        this.isDragging = false;
        this.startAngle = 0;
        this.startValue = 0;
        this.startMouseY = 0; // Добавляем для вертикального драга
        this.verticalSensitivity = 1.5; // Чувствительность по вертикали
        this.angularSensitivity = 3.0; // Множитель для угловой чувствительности
        
        this.onChange = null;
        this._changeListeners = [];
        // Тултип
        this.showTooltip = false;
        this.tooltipTimeout = null;
        this.tooltipDelay = 300;
        //console.log(`🌀 Knob created: value = ${this.value}, infoFunc = ${this.infoFunc}`);
    }

    draw(ctx) {
        const theme = getCurrentTheme();
        const lineColor = theme.getLineColor();
        const isLcd = theme.isLcd;

        ctx.save();
        ctx.translate(this.x + this.width/2, this.y + this.height/2);

        // === ФОН РУЧКИ ===
        ctx.beginPath();
        ctx.arc(0, 0, this.width/2, 0, Math.PI * 2);

        if (isLcd) {
            // LCD: почти прозрачный фон
            ctx.fillStyle = theme.getElementBgColor(this.isDragging ? 1.0 : 0.2);
        } else {
            // Classic: белый фон
            ctx.fillStyle = this.isDragging ? '#e0e0e0' : '#ffffff';
        }
        ctx.fill();

        // === ОБВОДКА ===
        if (isLcd) {
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = this.isHovered ? 2.5 : 1.5;
            theme.applyGlow(ctx);
        } else {
            ctx.strokeStyle = this.isHovered ? '#0af' : '#666';
            ctx.lineWidth = 2;
        }
        ctx.stroke();
        theme.clearGlow(ctx);

        // === УГОЛ ПОВОРОТА ===
        const angle = -Math.PI * 0.75
            + (this.value - this.min) / (this.max - this.min) * Math.PI * 1.5;

        // === МЕТКА ===
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -this.width/2);

        if (isLcd) {
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 2.5;
            theme.applyGlow(ctx);
        } else {
            ctx.strokeStyle = '#333';
            ctx.lineWidth = 2;
        }
        ctx.stroke();
        theme.clearGlow(ctx);

        // ⭐ Индикатор MIDI Learn
        if (this.midiMapping) {
            ctx.save();
            ctx.translate(this.x + this.width - 2, this.y + 2);
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath();
            ctx.arc(0, 0, 3, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        ctx.restore();

        // === ИНДИКАТОР НУЛЯ ===
        if (this.showZeroIndicator) {
            this.drawZeroIndicator(ctx);
        }

        // === ТУЛТИП ===
        if (this.showTooltip || this.isDragging) {
            this.drawTooltip(ctx);
        }
    }

    drawZeroIndicator(ctx) {
        const theme = getCurrentTheme();
        const isLcd = theme.isLcd;

        ctx.save();
        const centerX = this.x + this.width/2;
        const centerY = this.y + this.height/2;
        const radius = this.width/2;
        const triangleY = centerY - radius - 6;
        const triangleSize = 5;
        const isAtZero = Math.abs(this.value) < 1;

        if (isLcd) {
            ctx.fillStyle = isAtZero
                ? theme.getActiveFillColor()
                : theme.getAccentAlpha(0.15);
            if (isAtZero) theme.applyGlow(ctx);
        } else {
            ctx.fillStyle = isAtZero ? '#00FF00' : '#003000';
        }

        ctx.beginPath();
        ctx.moveTo(centerX, triangleY + triangleSize);
        ctx.lineTo(centerX - triangleSize, triangleY);
        ctx.lineTo(centerX + triangleSize, triangleY);
        ctx.closePath();
        ctx.fill();

        theme.clearGlow(ctx);
        ctx.restore();
    }

    drawTooltip(ctx) {
        const theme = getCurrentTheme();
        const isLcd = theme.isLcd;
        const lineColor = theme.getLineColor();

        const valueText = this.min >= 0 && this.max <= 1
            ? this.value.toFixed(2)
            : Math.round(this.value).toString();
        const padding = 10;
        const tooltipHeight = 25;
        const tooltipX = this.x + this.width / 2;
        const tooltipY = this.y - tooltipHeight - 10;

        ctx.font = '14px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const textWidth = ctx.measureText(valueText).width;
        const tooltipWidth = textWidth + padding * 2;

        ctx.fillStyle = isLcd ? theme.getTooltipBgColor() : 'rgba(30, 30, 30, 0.9)';

        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(tooltipX - tooltipWidth / 2, tooltipY, tooltipWidth, tooltipHeight, 5);
        } else {
            ctx.rect(tooltipX - tooltipWidth / 2, tooltipY, tooltipWidth, tooltipHeight);
        }
        ctx.fill();

        // Обводка
        if (isLcd) {
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 1;
            theme.applyGlow(ctx);
        } else {
            ctx.strokeStyle = '#666';
        }
        ctx.stroke();
        theme.clearGlow(ctx);

        // Текст
        ctx.fillStyle = isLcd ? theme.getTooltipTextColor() : '#fff';
        if (isLcd) theme.applyGlow(ctx);
        ctx.fillText(valueText, tooltipX, tooltipY + tooltipHeight / 2);
        theme.clearGlow(ctx);
    }

    // === УЛУЧШЕННАЯ ЛОГИКА ВРАЩЕНИЯ ===
    
    handleClick(x, y) {
        if (this.isPointInside(x, y)) {
            //console.log(`🌀 Knob clicked: infoFunc = ${this.infoFunc}`);
            
            // Начинаем перетаскивание
            this.startKnobDrag(x, y);
            
            // Возвращаем drag-объект для ModularSystem
            return {
                handleDrag: (x, y) => this.handleKnobDrag(x, y),
                endDrag: () => this.endKnobDrag(),
                type: 'component-drag',
                component: this,
                componentType: 'knob'
            };
        }
        return false;
    }

    /**
     * Применить значение MIDI CC (0..127) к knob.
     * @param {number} ccValue — 0..127
     */
    applyMidiValue(ccValue) {
        const clamped = Math.max(0, Math.min(127, Number(ccValue) || 0));
        const range = this.max - this.min;
        const value = this.min + (clamped / 127) * range;
        this.setValue(value);   // setValue уже шлёт в Csound и зовёт onChange/_changeListeners
    }

    // Улучшенный метод начала перетаскивания
    startKnobDrag(x, y) {
        this.isDragging = true;
        
        // Сохраняем начальный угол (для углового вращения)
        this.startAngle = Math.atan2(
            y - (this.y + this.height/2),
            x - (this.x + this.width/2)
        );
        
        // Сохраняем начальное значение и позицию мыши
        this.startValue = this.value;
        this.startMouseY = y;
        this.startMouseX = x;
        
        // Для лучшей работы также сохраняем текущее значение в диапазоне 0-1
        this.normalizedStartValue = (this.startValue - this.min) / (this.max - this.min);
        
        this.showTooltip = true;
        this.clearTooltipTimeout();
    }

    // Улучшенный метод обработки перетаскивания
    handleKnobDrag(x, y) {
        if (!this.isDragging) return;
        
        // СПОСОБ 1: Простое вертикальное управление (наиболее интуитивное)
        const deltaY = this.startMouseY - y; // Обратите внимание: вверх = увеличение
        const range = this.max - this.min;
        
        // Чувствительность: полный диапазон за ~400 пикселей
        const pixelRange = 400;
        const sensitivity = range / pixelRange * this.verticalSensitivity;
        
        let newValue = this.startValue + deltaY * sensitivity;
        
        // Применяем новое значение
        this.setValue(newValue);
        
        // ОБНОВЛЯЕМ: Фиксируем текущее положение как новую стартовую точку
        // Это предотвращает скачки при быстром движении
        this.startValue = this.value;
        this.startMouseY = y;
        this.startMouseX = x;
    }

    // Еще более простая альтернатива - линейное управление
    handleKnobDragLinear(x, y) {
        if (!this.isDragging) return;
        
        // Простое вертикальное управление
        const deltaY = this.startMouseY - y;
        const range = this.max - this.min;
        
        // Очень чувствительное управление: полный диапазон за 100 пикселей
        const pixelRange = 100;
        const sensitivity = range / pixelRange;
        
        const newValue = this.startValue + deltaY * sensitivity;
        this.setValue(newValue);
    }

    // Завершение перетаскивания
    endKnobDrag() {
        this.isDragging = false;
        
        // Плавно скрываем тултип
        setTimeout(() => {
            if (!this.isHovered) {
                this.showTooltip = false;
            }
        }, 500);
    }

    // === ВСПОМОГАТЕЛЬНЫЕ МЕТОДЫ ===
    
    handleMouseMove(x, y) {
        const wasHovered = this.isHovered;
        super.handleMouseMove(x, y);
        
        if (!wasHovered && this.isHovered) {
            this.clearTooltipTimeout();
            this.tooltipTimeout = setTimeout(() => {
                this.showTooltip = true;
            }, this.tooltipDelay);
        } else if (wasHovered && !this.isHovered) {
            this.hideTooltip();
        }
    }

    hideTooltip() {
        this.clearTooltipTimeout();
        if (!this.isDragging) {
            this.showTooltip = false;
        }
    }

    clearTooltipTimeout() {
        if (this.tooltipTimeout) {
            clearTimeout(this.tooltipTimeout);
            this.tooltipTimeout = null;
        }
    }

    setValue(newValue) {
        const oldValue = this.value;
        const clampedValue = Math.max(this.min, Math.min(this.max, newValue));
        
        if (clampedValue !== oldValue) {
            this.value = clampedValue;


            // 1. Вызываем всех слушателей из _changeListeners
            if (this._changeListeners && this._changeListeners.length > 0) {
                this._changeListeners.forEach((listener, i) => {
                    listener(this.value);
                });
            }
            
            // 2. Вызываем основной onChange (для совместимости)
            if (this.onChange && typeof this.onChange === 'function') {
                this.onChange(this.value);
            }
            // TODO: перенести в CsoundEngine
            // Отправляем в Csound
            if (window.csound && this.csoundChannel) {
                window.csound.setControlChannel(this.csoundChannel, this.value)
                    .then(() => {}, () => {});
            }
        }
    }

    static getPropertySchema() {
        return [
            {
                key: 'sizeParam',
                label: 'Size',
                type: 'select',
                options: [
                    { value: 'small',  label: 'Small' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'big',    label: 'Big' },
                ],
                afterChange: (comp, value) => {
                    const px = Knob.SIZE_VALUES[value] || Knob.SIZE_VALUES.medium;
                    comp.actualSize = px;
                    comp.width = px;
                    comp.height = px;
                },
                help: 'Knob diameter',
            },
            {
                key: 'value',
                label: 'Default Value',
                type: 'number',
                afterChange: (comp, v) => {
                    const clamped = Math.max(comp.min, Math.min(comp.max, v));
                    comp.value = clamped;
                },
                help: 'Initial value when module is instantiated',
            },
            {
                key: 'mappingTable',
                label: 'Mapping Table',
                type: 'mapping-select',
                optionsFrom: 'mappingTables',
                help: 'Value mapping table (0..127 → real value). Optional.',
            },
            {
                key: 'modulationSourceId',
                label: 'Modulation Input',
                type: 'select',
                optionsFrom: 'inputComponents',
                requiresMapping: true,
                help: 'Input jack for modulation. Signal scaled ×64 and added before table lookup. Table clamps to 0..127.',
            },
            {
                key: 'tableSelectorId',
                label: 'Table Selector',
                type: 'select',
                optionsFrom: 'controllerComponents',
                help: 'Component to switch between tables (toggle, knob, etc)'
            },
            {
                key: 'tableSelectorTables',
                label: 'Tables List',
                type: 'table-list-select',
                help: 'Comma-separated table names (e.g. "exp,lin,log")'
            }
        ];
    }

    // Метод для быстрой установки значения (например, для загрузки из JSON)
    setValueDirect(value) {
        this.value = Math.max(this.min, Math.min(this.max, value));
    }

    getValue() {
        return this.value;
    }

    addChangeListener(callback) {
        if (!this._changeListeners) {
            this._changeListeners = [];
        }
        this._changeListeners.push(callback);
    }

    destroy() {
        this.clearTooltipTimeout();
    }
}

// Полифил для roundRect
if (!CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function(x, y, width, height, radius) {
        if (width < 2 * radius) radius = width / 2;
        if (height < 2 * radius) radius = height / 2;
        
        this.beginPath();
        this.moveTo(x + radius, y);
        this.arcTo(x + width, y, x + width, y + height, radius);
        this.arcTo(x + width, y + height, x, y + height, radius);
        this.arcTo(x, y + height, x, y, radius);
        this.arcTo(x, y, x + width, y, radius);
        this.closePath();
        return this;
    };
}