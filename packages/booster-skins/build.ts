#!/usr/bin/env bun
import { build } from 'bun';
import { mkdirSync, existsSync, readFileSync, writeFileSync, watch } from 'node:fs';
import { resolve } from 'node:path';
import { validatePluginMeta } from '@steambalance/booster-framework/testing';
import { pluginMeta as baseMeta } from './src/plugin-meta';
// Resolved here (Bun runtime, sees SB_FRONT_URL) and handed to the bundle as
// a define — src/urls.ts has no other way to learn the origin once bundled.
import { FRONT_ORIGIN } from './src/urls';
import { loadCss } from '../../tools/load-css';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
// Version source-of-truth: package.json::version. NO env-var override —
// release.ts also reads package.json::version; one source of truth.
const version: string = (pkg as { version: string }).version;
const pluginMeta = { ...baseMeta, version };
const isProd = process.env['SB_PRODUCTION'] === '1';

// Validate at startup before doing any heavy build work.
const vr = validatePluginMeta(pluginMeta);
if (!vr.ok) {
  console.error('[booster-skins] plugin-meta invalid:', vr.error);
  process.exit(1);
}

if (!existsSync('out')) mkdirSync('out');

async function buildOnce(): Promise<void> {
  // Scoped stylesheets — minified in prod (comments + whitespace stripped),
  // raw in dev. The components fold these into the bundle so the raw text
  // import is tree-shaken out of the shipped bundle.
  const badgeCss = await loadCss(resolve(import.meta.dir, 'src/components/skins-badge.css'), isProd);
  const offersCss = await loadCss(resolve(import.meta.dir, 'src/components/skins-offers.css'), isProd);
  // White SteamBooster mark for the min-price badge — same asset as
  // booster-checkout's header button (assets/icons/sb.svg). Trimmed so no
  // trailing newline leaks into the badge markup.
  const logoSvg = readFileSync(resolve(import.meta.dir, 'assets/icons/sb.svg'), 'utf8').trim();

  // White «STEAM BOOSTER» wordmark for the tag on our trade offers.
  const wordmarkSvg = readFileSync(resolve(import.meta.dir, 'assets/icons/steambooster-text.svg'), 'utf8').trim();

  // SBP payment logo, inlined as base64 (src/components/sbp-logo.ts).
  const sbpPng = readFileSync(resolve(import.meta.dir, 'assets/icons/sbp.png')).toString('base64');

  const result = await build({
    entrypoints: ['src/index.ts'],
    outdir: resolve(import.meta.dir, 'out'),
    naming: `booster-skins-${version}.js`,
    format: 'iife',
    target: 'browser',
    minify: isProd,
    sourcemap: isProd ? 'none' : 'external',
    define: {
      __SB_SKINS_BADGE_CSS__:  JSON.stringify(badgeCss),
      __SB_SKINS_OFFERS_CSS__: JSON.stringify(offersCss),
      __SB_SKINS_LOGO_SVG__:   JSON.stringify(logoSvg),
      __SB_SKINS_WORDMARK_SVG__: JSON.stringify(wordmarkSvg),
      __SB_SKINS_SBP_PNG__:    JSON.stringify(sbpPng),
      __SB_PLUGIN_VERSION__:   JSON.stringify(version),
      __SB_PRODUCTION__:       JSON.stringify(isProd),
      __SB_FRONT_ORIGIN__:     JSON.stringify(FRONT_ORIGIN),
    },
  });

  if (!result.success) {
    for (const m of result.logs) console.error(m);
    throw new Error('build failed');
  }

  const sidecarName = `booster-skins-${version}.meta.json`;
  writeFileSync(
    resolve(import.meta.dir, 'out', sidecarName),
    JSON.stringify(pluginMeta, null, 2) + '\n'
  );

  console.log(`built: out/booster-skins-${version}.js + ${sidecarName}${isProd ? ' [prod]' : ' [dev]'}`);
}

const WATCH_DEBOUNCE_MS = 100;
const SRC_DIR = resolve(import.meta.dir, 'src');

async function watchAndRebuild(): Promise<void> {
  console.log(`[booster-skins build:watch] watching ${SRC_DIR}/**`);
  let inFlight = false;
  let pending = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function fire(): void {
    if (inFlight) { pending = true; return; }
    inFlight = true;
    void buildOnce()
      .catch((e) => { console.error('[booster-skins build:watch] build failed:', e); })
      .finally(() => {
        inFlight = false;
        if (pending) { pending = false; fire(); }
      });
  }

  const w = watch(SRC_DIR, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    // Ignore generated outputs to avoid rebuild loops.
    if (filename.startsWith('generated' + (process.platform === 'win32' ? '\\' : '/'))) return;
    // Trigger on .ts/.svelte/.css/.json edits only.
    if (!/\.(ts|svelte|css|json)$/.test(filename)) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(fire, WATCH_DEBOUNCE_MS);
  });

  // Keep process alive in watch mode until Ctrl+C / SIGTERM.
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      if (debounceTimer) clearTimeout(debounceTimer);
      w.close();
      resolve();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

async function main(): Promise<void> {
  const watchMode = process.argv.includes('--watch');
  await buildOnce();
  if (!watchMode) return;
  await watchAndRebuild();
}

if (import.meta.main) await main();
