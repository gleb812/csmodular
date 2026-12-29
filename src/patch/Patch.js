// src/patch/Patch.js

/**
 * Centralized patch state manager.
 * Owns modules, cables, stickers, and wavetables.
 * Announces changes via onChange callback after a transaction completes.
 */
export class Patch {
    constructor() {
        this.modules = new Map();       // jsonId -> moduleData
        this.cables = [];               // Array of cable objects
        this.stickers = [];             // Array of sticker objects
        this.wavetables = new Map();    // num -> { gen, params, size }

        this._onChangeListeners = [];
        this._inTransaction = false;
        this._transactionLabel = '';
        this._changedKinds = new Set();
    }

    /**
     * Subscribe to patch changes.
     * @param {Function} listener - receives { kinds: Set<string>, label: string }
     */
    onChange(listener) {
        this._onChangeListeners.push(listener);
        return () => {
            this._onChangeListeners = this._onChangeListeners.filter(l => l !== listener);
        };
    }

    /**
     * Execute a group of operations as a single atomic transaction.
     * Emits exactly one onChange event at the end, aggregating all changed kinds.
     * @param {string} label - Description of the transaction
     * @param {Function} fn - Function (can be async) containing the patch mutations
     */
    async transaction(label, fn) {
        if (this._inTransaction) {
            // Nested transactions are flattened into the outer one
            await fn();
            return;
        }

        this._inTransaction = true;
        this._transactionLabel = label;
        this._changedKinds.clear();

        try {
            await fn(); // ⭐ Поддержка async
        } finally {
            this._inTransaction = false;
            const kinds = new Set(this._changedKinds);
            const eventLabel = this._transactionLabel;
            this._transactionLabel = '';
            this._changedKinds.clear();

            if (kinds.size > 0) {
                for (const listener of this._onChangeListeners) {
                    listener({ kinds, label: eventLabel });
                }
            }
        }
    }


    _markChanged(kind) {
        if (this._inTransaction) {
            this._changedKinds.add(kind);
        } else {
            // Fallback for operations outside a transaction (should be avoided)
            for (const listener of this._onChangeListeners) {
                listener({ kinds: new Set([kind]), label: 'ungrouped change' });
            }
        }
    }

    // ─── Modules ───

    addModule(moduleData) {
        this.modules.set(moduleData.jsonId, moduleData);
        this._markChanged('module');
    }

    removeModule(jsonId) {
        if (this.modules.has(jsonId)) {
            this.modules.delete(jsonId);
            this._markChanged('module');
            this._markChanged('cable'); // Removing a module implicitly removes its cables
        }
    }

    updateModule(jsonId, updates) {
        if (this.modules.has(jsonId)) {
            Object.assign(this.modules.get(jsonId), updates);
            this._markChanged('module');
        }
    }

    // ─── Cables ───

    addCable(cable) {
        this.cables.push(cable);
        this._markChanged('cable');
    }

    removeCable(cableId) {
        const idx = this.cables.findIndex(c => c.id === cableId);
        if (idx !== -1) {
            this.cables.splice(idx, 1);
            this._markChanged('cable');
        }
    }

    clearCables() {
        if (this.cables.length > 0) {
            this.cables = [];
            this._markChanged('cable');
        }
    }

    // ─── Stickers ───

    addSticker(sticker) {
        this.stickers.push(sticker);
        this._markChanged('sticker');
    }

    removeSticker(stickerId) {
        const idx = this.stickers.findIndex(s => s.id === stickerId);
        if (idx !== -1) {
            this.stickers.splice(idx, 1);
            this._markChanged('sticker');
        }
    }

    // ─── Wavetables ───

    setWavetable(num, data) {
        this.wavetables.set(num, data);
        this._markChanged('wavetable');
    }

    removeWavetable(num) {
        if (this.wavetables.has(num)) {
            this.wavetables.delete(num);
            this._markChanged('wavetable');
        }
    }

    clearWavetables() {
        if (this.wavetables.size > 0) {
            this.wavetables.clear();
            this._markChanged('wavetable');
        }
    }
}