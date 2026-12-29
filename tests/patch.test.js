// tests/patch.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import { Patch } from '../src/patch/Patch.js';

describe('Patch', () => {
    let patch;
    let events;

    beforeEach(() => {
        patch = new Patch();
        events = [];
        patch.onChange((e) => events.push(e));
    });

    describe('transaction', () => {
        it('emits a single aggregated event for multiple changes', async () => {
            await patch.transaction('Add module and cable', async () => {
                patch.addModule({ jsonId: 1, name: 'Noise' });
                patch.addCable({ id: 'c1', from: 1, to: 2 });
            });

            expect(events).toHaveLength(1);
            expect(events[0].label).toBe('Add module and cable');
            expect(events[0].kinds.has('module')).toBe(true);
            expect(events[0].kinds.has('cable')).toBe(true);
        });

        it('does not emit if no changes occurred', async () => {
            await patch.transaction('Do nothing', async () => {
                // no ops
            });
            expect(events).toHaveLength(0);
        });

        it('flattens nested transactions', async () => {
            await patch.transaction('Outer', async () => {
                patch.addModule({ jsonId: 1, name: 'Noise' });
                await patch.transaction('Inner', async () => {
                    patch.addCable({ id: 'c1', from: 1, to: 2 });
                });
            });

            expect(events).toHaveLength(1);
            expect(events[0].label).toBe('Outer');
            expect(events[0].kinds.has('module')).toBe(true);
            expect(events[0].kinds.has('cable')).toBe(true);
        });
    });

    describe('state mutations', () => {
        it('adds and removes modules', () => {
            patch.addModule({ jsonId: 1, name: 'Noise' });
            expect(patch.modules.has(1)).toBe(true);
            
            patch.removeModule(1);
            expect(patch.modules.has(1)).toBe(false);
            expect(events.some(e => e.kinds.has('module'))).toBe(true);
        });

        it('adds and removes cables', () => {
            patch.addCable({ id: 'c1' });
            expect(patch.cables.length).toBe(1);

            patch.removeCable('c1');
            expect(patch.cables.length).toBe(0);
            expect(events.some(e => e.kinds.has('cable'))).toBe(true);
        });

        it('adds and removes stickers', () => {
            patch.addSticker({ id: 's1' });
            expect(patch.stickers.length).toBe(1);

            patch.removeSticker('s1');
            expect(patch.stickers.length).toBe(0);
        });

        it('manages wavetables', () => {
            patch.setWavetable(1000, { gen: 10, params: [1], size: 4096 });
            expect(patch.wavetables.has(1000)).toBe(true);

            patch.removeWavetable(1000);
            expect(patch.wavetables.has(1000)).toBe(false);
        });
    });
});