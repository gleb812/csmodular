// src/midi/NoteScheduler.js
//
// Планировщик MIDI-нот: разовые, hold, ритмические.
// Шлёт через MidiManager.send(0x90/0x80, note, vel).
//
// Ключ активной ноты: `${ch}:${note}`.
// Одна нота на канал — повторный note on перезаписывает (старый таймер гасится).

export class NoteScheduler {
    constructor(system) {
        this.system = system;
        this.active = new Map();   // key → { timers: [], interval, ch, note, hold }
    }

    _midi() {
        return this.system?.midiManager;
    }

    _key(note, ch) {
        return `${ch}:${note}`;
    }

    _noteOn(note, vel, ch) {
        const status = 0x90 | ((ch - 1) & 0x0F);
        const evt = { status, data1: note & 0x7F, data2: vel & 0x7F };
        this.system?.voiceAllocator?.handleMidiMessage?.(evt);
    }

    _noteOff(note, ch) {
        const status = 0x80 | ((ch - 1) & 0x0F);
        const evt = { status, data1: note & 0x7F, data2: 0 };
        this.system?.voiceAllocator?.handleMidiMessage?.(evt);
    }

    _clearEntry(key) {
        const e = this.active.get(key);
        if (!e) return;
        for (const t of e.timers) clearTimeout(t);
        if (e.interval) clearInterval(e.interval);
        this.active.delete(key);
    }

    /**
     * Разовая нота: on → wait dur → off.
     * @param {{note:number, delay?:number, dur?:number, vel?:number, ch?:number}} opts
     */
    playNote({ note, delay = 0, dur = 1, vel = 127, ch = 1 }) {
        const key = this._key(note, ch);
        this._clearEntry(key);   // перезапись

        const entry = { timers: [], interval: null, ch, note, hold: false };
        this.active.set(key, entry);

        const start = () => {
            this._noteOn(note, vel, ch);
            const t = setTimeout(() => {
                this._noteOff(note, ch);
                this._clearEntry(key);
            }, Math.max(0, dur * 1000));
            entry.timers.push(t);
        };

        if (delay > 0) {
            const t = setTimeout(start, delay * 1000);
            entry.timers.push(t);
        } else {
            start();
        }

        return { key, note, delay, dur, vel, ch };
    }

    /**
     * Hold: on без off. Снимается через noteOff() / stopAll().
     */
    holdNote({ note, delay = 0, vel = 127, ch = 1 }) {
        const key = this._key(note, ch);
        this._clearEntry(key);

        const entry = { timers: [], interval: null, ch, note, hold: true };
        this.active.set(key, entry);

        const start = () => this._noteOn(note, vel, ch);
        if (delay > 0) {
            const t = setTimeout(start, delay * 1000);
            entry.timers.push(t);
        } else {
            start();
        }
        return { key, note, delay, vel, ch, hold: true };
    }

    /**
     * Ритм: каждые `every` сек on → wait dur → off.
     * @param {{note:number, delay?:number, dur?:number, vel?:number, ch?:number, every:number}} opts
     */
    startRhythm({ note, delay = 0, dur = 1, vel = 127, ch = 1, every }) {
        const key = this._key(note, ch);
        this._clearEntry(key);

        const entry = { timers: [], interval: null, ch, note, hold: false };
        this.active.set(key, entry);

        const cycle = () => {
            this._noteOn(note, vel, ch);
            const t = setTimeout(() => {
                this._noteOff(note, ch);
            }, Math.max(0, dur * 1000));
            entry.timers.push(t);
        };

        const start = () => {
            cycle();
            entry.interval = setInterval(cycle, Math.max(1, every * 1000));
        };

        if (delay > 0) {
            const t = setTimeout(start, delay * 1000);
            entry.timers.push(t);
        } else {
            start();
        }

        return { key, note, delay, dur, vel, ch, every };
    }

    /** Снять конкретную ноту (и остановить её ритм/таймеры). */
    noteOff(note, ch = 1) {
        const key = this._key(note, ch);
        const e = this.active.get(key);
        const wasHold = e?.hold === true;
        this._clearEntry(key);
        this._noteOff(note, ch);
        return { note, ch, wasHold };
    }

    /** Снять все ноты и остановить все ритмы. */
    stopAll() {
        const keys = [...this.active.keys()];
        const notes = [];
        for (const key of keys) {
            const e = this.active.get(key);
            if (e) notes.push({ note: e.note, ch: e.ch });
        }
        for (const key of keys) this._clearEntry(key);
        for (const { note, ch } of notes) this._noteOff(note, ch);
        return { stopped: notes.length };
    }

    /** Остановить только ритмы (ноты, если звучат, дозвучат). */
    stopRhythms() {
        let n = 0;
        for (const [key, e] of [...this.active]) {
            if (e.interval) {
                clearInterval(e.interval);
                e.interval = null;
                n++;
            }
        }
        return { stopped: n };
    }

    list() {
        return [...this.active.entries()].map(([key, e]) => ({
            key,
            note: e.note,
            ch: e.ch,
            hold: e.hold,
            rhythmic: !!e.interval,
        }));
    }
}