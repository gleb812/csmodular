// components/Slider.js
import { BaseComponent } from './BaseComponent.js';
import { getCurrentTheme } from '../theme/currentTheme.js';

export class Slider extends BaseComponent {
    constructor(x, y, width = 12, height = 60, min = 0, max = 127, value = 64) {
        super(x, y, width, height);
        
        this.supportsDrag = true;
        this.isInteractive = true;
        
        this.min = min;
        this.max = max;
        this.value = value;

        this.mappingTable = null;   // имя таблицы из value_maps.json, например 'Level_dB'
        
        // Просто прямоугольник для начала
        this.trackColor = '#475569';
        this.trackBorderColor = '#94a3b8';
        this.thumbColor = '#1e293b';
        this.thumbHeight = 6;
        
        // Перетаскивание
        this.isDragging = false;
        this.startValue = 0;
        this.startMouseY = 0;
        
        // Ховер
        this.isHovered = false;
        
        // Тултип
        this.showTooltip = false;
        this.tooltipTimeout = null;
    }
    
    draw(ctx) {
        const theme = getCurrentTheme();
        const isLcd = theme.isLcd;
        const lineColor = theme.getLineColor();

        ctx.save();

        // === ТРЕК ===
        if (isLcd) {
            ctx.fillStyle = theme.getElementBgColor(this.isHovered ? 1.0 : 0.2);
        } else {
            ctx.fillStyle = this.isHovered ? '#5a6b7e' : this.trackColor;
        }
        ctx.fillRect(this.x, this.y, this.width, this.height);

        // === ОБВОДКА ТРЕКА ===
        if (isLcd) {
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 1 * theme.getLineWeight();
            theme.applyGlow(ctx);
        } else {
            ctx.strokeStyle = this.trackBorderColor;
            ctx.lineWidth = 1;
        }
        ctx.strokeRect(this.x, this.y, this.width, this.height);
        theme.clearGlow(ctx);

        // === ПОЛЗУНОК ===
        const normalizedValue = (this.value - this.min) / (this.max - this.min);
        const thumbY = this.y + (1 - normalizedValue) * (this.height - this.thumbHeight);

        if (isLcd) {
            ctx.fillStyle = theme.getActiveFillColor();
            theme.applyGlow(ctx);
        } else {
            ctx.fillStyle = this.isDragging ? '#2d3748' : this.thumbColor;
        }
        ctx.fillRect(this.x + 1, thumbY, this.width - 2, this.thumbHeight);
        theme.clearGlow(ctx);

        // === ТУЛТИП ===
        if (this.showTooltip || this.isDragging) {
            this.drawSimpleTooltip(ctx, thumbY);
        }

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
    }

    applyMidiValue(ccValue) {
        const clamped = Math.max(0, Math.min(127, Number(ccValue) || 0));
        const range = this.max - this.min;
        const value = this.min + (clamped / 127) * range;
        this.setValue(value);
    }

    drawSimpleTooltip(ctx, thumbY) {
        const theme = getCurrentTheme();
        const isLcd = theme.isLcd;
        const lineColor = theme.getLineColor();

        const valueText = Math.round(this.value).toString();

        ctx.font = '12px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const textWidth = ctx.measureText(valueText).width;

        const tooltipX = this.x + this.width / 2;
        const tooltipY = thumbY - 15;
        const tooltipWidth = textWidth + 10;
        const tooltipHeight = 20;

        // Фон
        ctx.fillStyle = isLcd ? theme.getTooltipBgColor() : 'rgba(30, 30, 30, 0.9)';
        ctx.fillRect(
            tooltipX - tooltipWidth / 2,
            tooltipY,
            tooltipWidth,
            tooltipHeight
        );

        // Обводка (только LCD)
        if (isLcd) {
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 1;
            theme.applyGlow(ctx);
            ctx.strokeRect(
                tooltipX - tooltipWidth / 2,
                tooltipY,
                tooltipWidth,
                tooltipHeight
            );
            theme.clearGlow(ctx);
        }

        // Текст
        ctx.fillStyle = isLcd ? lineColor : '#fff';
        if (isLcd) theme.applyGlow(ctx);
        ctx.fillText(valueText, tooltipX, tooltipY + tooltipHeight / 2);
        theme.clearGlow(ctx);
    }

    static getPropertySchema() {
        return [
            {
                key: 'width',
                label: 'Width',
                type: 'number',
                min: 6, max: 40, step: 1,
                afterChange: (comp, v) => { comp.width = v; },
                help: 'Slider width in pixels',
            },
            {
                key: 'height',
                label: 'Height',
                type: 'number',
                min: 20, max: 200, step: 1,
                afterChange: (comp, v) => { comp.height = v; },
                help: 'Slider height in pixels',
            },
            {
                key: 'value',
                label: 'Default Value',
                type: 'number',
                afterChange: (comp, v) => {
                    // ⭐ Клампим в [min, max]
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
        ];
    }

    
    // === ПРОСТАЯ ПРОВЕРКА HOVER ===
    handleMouseMove(x, y) {
        // Простая проверка попадания в прямоугольник
        const wasHovered = this.isHovered;
        const nowHovered = this.isPointInside(x, y);
        
        //console.log(`Slider handleMouseMove: x=${x}, y=${y}, inside=${nowHovered}, was=${wasHovered}`);
        
        if (nowHovered !== this.isHovered) {
            this.isHovered = nowHovered;
            
            if (this.isHovered && !wasHovered) {
                //console.log("Slider: Mouse entered");
                this.clearTooltipTimeout();
                this.tooltipTimeout = setTimeout(() => {
                    this.showTooltip = true;
                }, 300);
            } else if (!this.isHovered && wasHovered) {
                //console.log("Slider: Mouse left");
                this.hideTooltip();
            }
        }
        
        return this.isHovered;
    }
    
    // === ПРОСТОЙ CLICK И DRAG ===
    handleClick(x, y) {
        //console.log(`Slider handleClick: x=${x}, y=${y}, inside=${this.isPointInside(x, y)}`);
        
        if (this.isPointInside(x, y)) {
            this.startDrag(x, y);
            
            // Сразу обновляем значение
            this.updateFromMouse(x, y);
            
            return {
                handleDrag: (x, y) => this.handleDrag(x, y),
                endDrag: () => this.endDrag(),
                type: 'component-drag',
                component: this,
                componentType: 'slider'
            };
        }
        return false;
    }
    
    startDrag(x, y) {
        //console.log("Slider startDrag");
        this.isDragging = true;
        this.startValue = this.value;
        this.startMouseY = y;
        this.showTooltip = true;
        this.clearTooltipTimeout();
    }
    
    handleDrag(x, y) {
        if (!this.isDragging) return;
        //console.log(`Slider handleDrag: y=${y}`);
        this.updateFromMouse(x, y);
    }
    
    updateFromMouse(x, y) {
        // Простая логика: мышь внизу = min, мышь вверху = max
        const relativeY = y - this.y;
        const normalized = 1 - Math.max(0, Math.min(1, relativeY / this.height));
        const newValue = this.min + normalized * (this.max - this.min);
        
        //console.log(`Slider update: relativeY=${relativeY}, normalized=${normalized.toFixed(2)}, newValue=${newValue.toFixed(2)}`);
        
        this.setValue(newValue);
    }
    
    endDrag() {
        //console.log("Slider endDrag");
        this.isDragging = false;
        
        // Через 0.5 сек скрываем тултип если не ховер
        setTimeout(() => {
            if (!this.isHovered) {
                this.showTooltip = false;
            }
        }, 500);
    }
    
    // === ВСПОМОГАТЕЛЬНЫЕ МЕТОДЫ ===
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
        
        if (Math.abs(clampedValue - oldValue) > 0.001) {
            this.value = clampedValue;
            
            // Csound
            if (window.csound && this.csoundChannel) {
                window.csound.setControlChannel(this.csoundChannel, this.value)
                    .then(() => {}, () => {});
            }
            
            // Колбэк
            if (this.onChange) {
                this.onChange(this.value);
            }
        }
    }
    
    destroy() {
        this.clearTooltipTimeout();
    }
}