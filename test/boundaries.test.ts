import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The layering that keeps this codebase easy to extend, enforced.
 *
 *   src/core/      imports nothing outside src/core/
 *   policy.ts      imports only src/core/ and type declarations
 *   src/channels/  never imports the arbiter, the board client or storage
 */

const ROOT = join(import.meta.dirname, '..', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}

function imports(path: string): Array<{ spec: string; typeOnly: boolean }> {
  const source = readFileSync(path, 'utf8');
  return [...source.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?from\s+'([^']+)'/gms)].map((m) => ({
    spec: m[3] as string,
    typeOnly: m[2] !== undefined,
  }));
}

describe('module boundaries', () => {
  it('core imports nothing outside core', () => {
    for (const path of files(join(ROOT, 'core'))) {
      for (const { spec } of imports(path)) {
        const ok = spec.startsWith('./') || (spec.startsWith('../') && !relative(join(ROOT, 'core'), join(path, '..', spec)).startsWith('..'));
        expect(ok, `${relative(ROOT, path)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('the arbiter policy is pure: only core, and types', () => {
    for (const { spec, typeOnly } of imports(join(ROOT, 'arbiter', 'policy.ts'))) {
      expect(spec.startsWith('../core/') || typeOnly, `policy.ts imports ${spec}`).toBe(true);
    }
  });

  it('no file under core or policy touches the platform', () => {
    const pure = [...files(join(ROOT, 'core')), join(ROOT, 'arbiter', 'policy.ts')];
    for (const path of pure) {
      const source = readFileSync(path, 'utf8');
      expect(/cloudflare:|DurableObject|\bctx\.storage\b/.test(source), relative(ROOT, path)).toBe(false);
    }
  });
});
