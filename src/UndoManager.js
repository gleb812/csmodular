// src/UndoManager.js
export class UndoManager {
    constructor(system) {
        this.system = system;
        this.history = [];
        this.redoStack = [];
        this.maxHistory = 50;
    }

    /**
     * Push a state to the history.
     * @param {string} label - Action description
     * @param {object} snapshot - The patch state *before* the action
     */
    push(label, snapshot) {
        this.history.push({ label, snapshot });
        if (this.history.length > this.maxHistory) {
            this.history.shift();
        }
        this.redoStack = []; // Clear redo stack on new action
        console.log(`[Undo] Pushed: ${label}`);
        this.system.bottomBar?.refreshState?.();
    }

    async undo() {
        if (this.history.length === 0) {
            console.log('[Undo] Nothing to undo');
            return false;
        }
        
        // Снимок текущего состояния становится точкой для Redo
        const currentSnapshot = this.system.exportPatchToJson();
        const action = this.history.pop();
        this.redoStack.push({ label: action.label, snapshot: currentSnapshot });
        
        console.log(`[Undo] Undoing: ${action.label}`);
        await this.system.loadPatchFromSnapshot(action.snapshot);
        this.system.bottomBar?.refreshState?.();
        return true;
        }

    async redo() {
        if (this.redoStack.length === 0) {
            console.log('[Undo] Nothing to redo');
            return false;
        }
        
        const currentSnapshot = this.system.exportPatchToJson();
        const action = this.redoStack.pop();
        this.history.push({ label: action.label, snapshot: currentSnapshot });
        
        console.log(`[Undo] Redoing: ${action.label}`);
        await this.system.loadPatchFromSnapshot(action.snapshot);
        this.system.bottomBar?.refreshState?.();
        return true;
    }

    clear() {
        this.history = [];
        this.redoStack = [];
    }
}