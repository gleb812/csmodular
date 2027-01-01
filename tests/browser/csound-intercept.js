// tests/browser/csound-intercept.js
//
// Intercepts CDN requests for @csound/browser and serves them from node_modules.
// This makes browser tests offline-capable and deterministic.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSOUND_DIR = join(process.cwd(), 'node_modules', '@csound', 'browser', 'dist');

/**
 * Attach CDN interception to a Playwright page.
 * Must be called BEFORE page.goto().
 */
export async function interceptCsoundCdn(page) {
    await page.route('**/unpkg.com/@csound/browser@**', async route => {
        const url = route.request().url();
        const match = url.match(/@csound\/browser@[^/]+\/(.+)$/);
        if (!match) {
            return route.continue();
        }

        const filePath = join(CSOUND_DIR, match[1]);
        try {
            const body = readFileSync(filePath);
            const contentType = url.endsWith('.wasm')
                ? 'application/wasm'
                : url.endsWith('.js')
                    ? 'application/javascript'
                    : 'application/octet-stream';

            await route.fulfill({
                status: 200,
                body,
                contentType,
            });
        } catch (e) {
            console.warn('[csound-intercept] Failed to serve local file:', filePath, e.message);
            return route.continue();
        }
    });
}