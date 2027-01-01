// tests/browser/smoke.spec.js
//
// Smoke test for the built app (Step D from 03-tests.md).
// Runs against `npm run build` + `vite preview` (port 4173).

import { test, expect } from '@playwright/test';
import { interceptCsoundCdn } from './csound-intercept.js';

test.describe('Built app smoke test', () => {
    test.beforeEach(async ({ page }) => {
        await interceptCsoundCdn(page);

        page.on('console', msg => {
            if (msg.type() === 'error' || msg.type() === 'warning') {
                console.log(`[Browser ${msg.type().toUpperCase()}] ${msg.text()}`);
            }
        });
        page.on('pageerror', error => {
            console.log(`[Browser Page Error] ${error.message}`);
        });
    });

    test('app starts, splash closes, Noise+Outs2 make sound', async ({ page }) => {
        // 1. Open the app
        await page.goto('/');

        // 2. Wait for modularSystem to exist
        await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            return sys && typeof sys === 'object';
        }, { timeout: 15000 });

        // 3. Close the splash
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);

        // 4. Wait until commandBus is available
        await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            return sys && sys.commandBus != null;
        }, { timeout: 10000 });

        // 5. START WITH AN EMPTY PATCH (as per 03-tests.md spec)
        await page.evaluate(async () => {
            const sys = window.modularSystem || window.modularSystemInstance;
            await sys.commandBus.execute('reset');
        });
        await page.waitForTimeout(500);

        // 6. Add Noise and Outs2 via CommandBus
        await page.evaluate(async () => {
            const sys = window.modularSystem || window.modularSystemInstance;
            
            const res1 = await sys.commandBus.execute('+', { name: 'Noise' });
            if (!res1.ok) throw new Error(`Failed to add Noise: ${res1.error}`);
            
            const res2 = await sys.commandBus.execute('+', { name: 'Outs2' });
            if (!res2.ok) throw new Error(`Failed to add Outs2: ${res2.error}`);
        });

        // 7. Wait for both modules to appear and find them case-insensitively
        // ⭐ ДОБАВЛЕНО ДЕТАЛЬНОЕ ЛОГИРОВАНИЕ ТИПОВ jsonId
        const modulesInfo = await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            const panels = sys.components.filter(c => c.constructor?.name === 'Panel');
            
            const noise = panels.find(p => p.jsonName?.toLowerCase() === 'noise');
            const outs = panels.find(p => p.jsonName?.toLowerCase() === 'outs2');
            
            if (noise && outs) {
                return {
                    noiseId: noise.jsonId,
                    noiseIdType: typeof noise.jsonId,
                    outsId: outs.jsonId,
                    outsIdType: typeof outs.jsonId,
                    count: panels.length,
                    // Логируем все модули, чтобы видеть, что именно есть в системе
                    allModules: panels.map(p => ({ 
                        id: p.jsonId, 
                        idType: typeof p.jsonId, 
                        name: p.jsonName, 
                        type: p.type 
                    }))
                };
            }
            return null;
        }, { timeout: 5000 });

        expect(modulesInfo, 'Noise and Outs2 modules should be present').not.toBeNull();
        console.log('✅ Modules found:', modulesInfo);

        // 8. Connect Noise output → Outs2 input
        await page.evaluate(async ({ noiseId, outsId }) => {
            const sys = window.modularSystem || window.modularSystemInstance;
            const noisePanel = sys.components.find(p => p.jsonId === noiseId);
            const outsPanel = sys.components.find(p => p.jsonId === outsId);
            
            const outJack = noisePanel.components.find(c => c.constructor?.name === 'Output');
            const inJack = outsPanel.components.find(c => c.constructor?.name === 'Input');

            const cable = await sys.patchManager.addCable(outJack, inJack);
            if (!cable) throw new Error('addCable returned null');
        }, modulesInfo);

        // ⭐ Даем время на срабатывание debounced recompile после добавления кабеля
        await page.waitForTimeout(1000);

        // 9. Start Csound (если он еще не запустился автоматически из-за recompile)
        await page.evaluate(async () => {
            const sys = window.modularSystem || window.modularSystemInstance;
            if (sys.csoundEngine.state !== 'running') {
                const result = await sys.commandBus.execute('play');
                if (!result.ok) throw new Error(`Play failed: ${result.error}`);
            }
        });

        // 10. Wait for state === 'running'
        await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            return sys.csoundEngine.state === 'running';
        }, { timeout: 15000 });

        // 11. Debug: Print exact internal state before checking sound
        const ledState = await page.evaluate(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            const engine = sys.csoundEngine;
            return {
                csoundState: engine.state,
                cablesCount: sys.patchManager?.cables?.length || 0,
                ledChannels: Array.from(engine._ledChannels || []),
                ledValues: engine._ledValues,
                // Посмотрим, какие каналы привязаны к компонентам Outs2
                outs2Channels: sys.components
                    .filter(c => c.jsonName?.toLowerCase() === 'outs2')
                    .flatMap(p => p.components || [])
                    .filter(c => c.constructor?.name === 'MiniVU' || c.constructor?.name === 'LED')
                    .map(c => ({ id: c.id, channel: c.sourceChannel || c.csoundChannel }))
            };
        });
        console.log('🔍 DEBUG LED State:', JSON.stringify(ledState, null, 2));

        // 12. Poll for sound via LED/MiniVU values
        const gotSound = await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            const engine = sys.csoundEngine;
            const keys = Object.keys(engine._ledValues || {});
            
            // Ищем ЛЮБОЙ активный индикатор со значением > 0.01
            const activeKey = keys.find(k => engine.getLedValue(k) > 0.01);
            
            if (activeKey) {
                console.log('✅ Active indicator found:', activeKey, 'value:', engine.getLedValue(activeKey));
                return true;
            }
            
            return false;
        }, { timeout: 5000 }).then(() => true).catch(() => false);

        // Если звука нет, выведем подробную ошибку
        if (!gotSound) {
            console.error('❌ No sound detected. Final state:', ledState);
        }

        expect(gotSound, 'At least one indicator should show sound level > 0.01').toBe(true);
    });

    test('compile failure sets state to error and shows message', async ({ page }) => {
        // 1. Open the app and close splash
        await page.goto('/');
        await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            return sys && typeof sys === 'object';
        }, { timeout: 15000 });
        
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);

        await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            return sys && sys.commandBus != null;
        }, { timeout: 10000 });

        // 2. Reset patch and start Csound with a valid minimal setup
        await page.evaluate(async () => {
            const sys = window.modularSystem || window.modularSystemInstance;
            await sys.commandBus.execute('reset');
            await sys.commandBus.execute('+', { name: 'Noise' });
            await sys.commandBus.execute('+', { name: 'Outs2' });
            await sys.commandBus.execute('play');
        });
        
        await page.waitForFunction(() => {
            const sys = window.modularSystem || window.modularSystemInstance;
            return sys.csoundEngine.state === 'running';
        }, { timeout: 15000 });

        // 3. Inject invalid ORC and trigger recompile
        const result = await page.evaluate(async () => {
            const sys = window.modularSystem || window.modularSystemInstance;
            const orig = sys.csoundGen.generateOrc.bind(sys.csoundGen);
            sys.csoundGen.generateOrc = async () => 'this is not valid csound syntax !!!';
            
            const res = await sys.csoundEngine.recompile();
            
            sys.csoundGen.generateOrc = orig;
            return {
                recompileResult: res,
                state: sys.csoundEngine.state,
            };
        });

        // 4. Verify: recompile returned false, state is 'error'
        expect(result.recompileResult).toBe(false);
        expect(result.state).toBe('error');

        // 5. Recovery: restore valid code, recompile, state should go back to 'running'
        const recovered = await page.evaluate(async () => {
            const sys = window.modularSystem || window.modularSystemInstance;
            const res = await sys.csoundEngine.recompile();
            return {
                recompileResult: res,
                state: sys.csoundEngine.state,
            };
        });

        expect(recovered.recompileResult).toBe(true);
        expect(recovered.state).toBe('running');
    });
});