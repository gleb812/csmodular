// tests/csound-version.test.js
//
// Verifies that CSOUND_VERSION in CsoundEngine.js matches the installed
// @csound/browser package version. Prevents drift between code and deps.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

describe('Csound version consistency', () => {
    it('CSOUND_VERSION in CsoundEngine.js matches installed @csound/browser', () => {
        // 1. Read version from source code (no import — avoids DOM deps)
        const engineSource = readFileSync(
            join(ROOT, 'src', 'csound', 'CsoundEngine.js'),
            'utf-8'
        );
        // ⭐ Добавлен ^ и флаг m, чтобы игнорировать закомментированные строки
        const match = engineSource.match(/^export const CSOUND_VERSION = ['"]([^'"]+)['"]/m);
        expect(match, 'CSOUND_VERSION not found in CsoundEngine.js').not.toBeNull();
        const codeVersion = match[1];

        // 2. Read version from installed package
        const pkg = JSON.parse(readFileSync(
            join(ROOT, 'node_modules', '@csound', 'browser', 'package.json'),
            'utf-8'
        ));
        const pkgVersion = pkg.version;

        // 3. Compare
        expect(codeVersion).toBe(pkgVersion);
    });

    it('CSOUND_VERSION is the expected pinned version', () => {
        const engineSource = readFileSync(
            join(ROOT, 'src', 'csound', 'CsoundEngine.js'),
            'utf-8'
        );
        const match = engineSource.match(/^export const CSOUND_VERSION = ['"]([^'"]+)['"]/m);
        expect(match[1]).toBe('7.0.0-beta33');
    });
});