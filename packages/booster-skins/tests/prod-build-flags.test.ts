/**
 * Regression guard: the production build of booster-skins must ship
 * minified inlined stylesheets and no sourcemap.
 *
 * build.ts uses `sourcemap: isProd ? 'none' : 'external'` and injects
 * `__SB_SKINS_BADGE_CSS__` / `__SB_SKINS_OFFERS_CSS__` from `loadCss(..., isProd)`.
 * A .map file would expose production source, and a leaked define or raw
 * stylesheet text would mean the fold did not happen.
 *
 * This test runs `bun run build.ts` with SB_PRODUCTION=1 and asserts the
 * bundle contract. The inverse (dev build emits .map and unminified CSS)
 * is verified by any dev run of build.ts.
 */
import { test, expect, beforeAll, afterAll } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SKINS_ROOT = resolve(import.meta.dir, '..');
const OUT_DIR = join(SKINS_ROOT, 'out');

// Bundle filename embeds package.json::version (see build.ts) — read the
// version from the same source so a version bump doesn't break this test.
const PKG_VERSION = (
  JSON.parse(readFileSync(join(SKINS_ROOT, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;
const BUNDLE = join(OUT_DIR, `booster-skins-${PKG_VERSION}.js`);
const MAP_FILE = `${BUNDLE}.map`;

beforeAll(() => {
  // Remove any stale .map file so the assertion measures the build output,
  // not a leftover from a previous dev build.
  if (existsSync(MAP_FILE)) rmSync(MAP_FILE);
});

afterAll(() => {
  // Clean up map file if somehow created (shouldn't happen with correct fix).
  if (existsSync(MAP_FILE)) rmSync(MAP_FILE);
});

test('production build (SB_PRODUCTION=1) ships minified styles and no sourcemap', () => {
  if (existsSync(MAP_FILE)) rmSync(MAP_FILE);
  const r = spawnSync('bun', ['run', 'build.ts'], {
    cwd: SKINS_ROOT,
    env: { ...process.env, SB_PRODUCTION: '1' },
    stdio: 'pipe',
  });
  expect(r.status).toBe(0);
  expect(existsSync(BUNDLE)).toBe(true);
  // .map must NOT exist — a sourcemap leak would expose production source.
  expect(existsSync(MAP_FILE)).toBe(false);

  // Inlined offers stylesheet ships minified: the __SB_SKINS_OFFERS_CSS__
  // define folds in the CSS-minified copy and the raw `type: 'text'` import is
  // tree-shaken out. A source-only comment fragment must NOT survive, and the
  // selector must be minified (no space before `{`).
  const bundle = readFileSync(BUNDLE, 'utf8');
  expect(bundle).not.toContain('rule is rooted at');
  expect(bundle).not.toContain('__SB_SKINS_OFFERS_CSS__');
  expect(bundle).toContain('#booster-skins-offers.booster-skins-offers{');

  // Same folding contract for the badge stylesheet: the __SB_SKINS_BADGE_CSS__
  // define must fold in the CSS-minified copy and the raw define must not
  // survive, with the selector minified (no space before `{`).
  expect(bundle).not.toContain('clicks fall through');
  expect(bundle).not.toContain('__SB_SKINS_BADGE_CSS__');
  expect(bundle).toContain('.booster-skins-badge{');

  // The badge logo is folded in through __SB_SKINS_LOGO_SVG__ from
  // assets/icons/sb.svg; the raw define must not survive.
  expect(bundle).not.toContain('__SB_SKINS_LOGO_SVG__');
  expect(bundle).not.toContain('__SB_SKINS_WORDMARK_SVG__');
  // Quote style inside the minified string literal is up to the bundler.
  expect(bundle).toMatch(/viewBox=\\?["']0 0 15 12\\?["']/);
});
