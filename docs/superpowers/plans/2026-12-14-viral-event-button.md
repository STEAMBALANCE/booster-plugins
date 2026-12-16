# booster-viral: кнопка «Новогодний ивент» — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New internal plugin `booster-viral` that adds a snowy «НОВОГОДНИЙ ИВЕНТ» supernav button opening `${FRONT_ORIGIN}/booster/viral`.

**Architecture:** Clone of `booster-rateaccount` layout (Main context, `addSuperNavButton`). The plugin injects its own versioned `<style>` targeting the framework-prefixed DOM id `booster-viral__button` (framework `prefixId` = `${pluginId}__${userId}`); snow is pure CSS (`::before` cap, `::after` multi-layer `radial-gradient` flakes animated via `background-position`).

**Tech Stack:** TypeScript, bun build/test, happy-dom (tests), typesafe-i18n.

**Spec:** `docs/superpowers/specs/2026-12-14-viral-event-button-design.md`

## Global Constraints
- Plugin id / dir: `booster-viral`; package `@booster-plugins/booster-viral`, version `1.0.0`.
- Prod URL `https://steambalance.cc/booster/viral`; `SB_FRONT_URL=https://sbb.cybermid.dev` build → `https://sbb.cybermid.dev/booster/viral`.
- URLs only in `src/urls.ts`; Cyrillic only in `strings/ru.json` / generated (or `// strings-allow-cyrillic`).
- Capabilities: `Ui, Steam` only. No framework changes.
- Snow: CSS-only, `prefers-reduced-motion: reduce` → no animation.

## Review Focus
- Double install / re-injection → exactly one `<style>` tag (idempotent by id).
- Teardown → style removed AND button handle removed.
- Trailing slash in `SB_FRONT_URL` → no `//booster/viral`.
- Label stays readable above flakes (label z-index over `::after`).
- Framework base CSS (`top:-3px`, 24px height) is kept; only background/colour/overflow overridden.

---

### Task 1: package + URL + strings + install with snow styles

**Files:**
- Create: `packages/booster-viral/{package.json,tsconfig.json,build.ts}` (copy of rateaccount, names replaced)
- Create: `packages/booster-viral/src/{index.ts,plugin-meta.ts,i18n.ts,urls.ts,main/install.ts,main/snow-styles.ts}`
- Create: `packages/booster-viral/strings/ru.json` (`viral.supernav.button_label = "Новогодний ивент"`, `general.product_display_name`)
- Modify: `scripts/gen-strings.ts` (add viral package)
- Test: `packages/booster-viral/tests/{install.test.ts,urls.test.ts}`

**Interfaces — Produces:**
- `urls.ts`: `resolveFrontOrigin(): string`, `viralEventUrl(origin: string): string`, `FRONT_ORIGIN`, `VIRAL_EVENT_URL`
- `snow-styles.ts`: `BUTTON_DOM_ID = 'booster-viral__button'`, `STYLE_ID = 'booster-viral-snow-v1'`, `SNOW_CSS: string`, `ensureSnowStyles(): void`, `removeSnowStyles(): void`
- `install.ts`: `installMain(ctx: PluginContext): Promise<() => void>`

- [ ] Tests: `urls.test.ts` — default origin → `https://steambalance.cc/booster/viral`; `SB_FRONT_URL='https://sbb.cybermid.dev/'` → `resolveFrontOrigin()==='https://sbb.cybermid.dev'`. `install.test.ts` — button opts `{id:'button', label:LL.viral.supernav.button_label(), variant:'default', placement:'after-profile'}`; click → `openUrl(VIRAL_EVENT_URL)`; one `<style id=STYLE_ID>` after two installs; teardown removes style + handle; `SNOW_CSS` contains `#booster-viral__button`, `@keyframes`, `prefers-reduced-motion`.
- [ ] Run `bun run scripts/gen-strings.ts`, then `bun test --cwd packages/booster-viral` → FAIL, implement, → PASS.
- [ ] Build checks: `bun --cwd packages/booster-viral run build` → bundle contains `https://steambalance.cc`; with `SB_FRONT_URL=https://sbb.cybermid.dev` → contains `https://sbb.cybermid.dev`.

### Task 2: wiring
- Modify: root `package.json` test script; `.github/workflows/test.yml` (test + build steps); `.github/workflows/release.yml` (tag `booster-viral-v*`); `CLAUDE.md` (package list, strings, capabilities).
- Modify (`booster-injector`): `justfile` (build-ts, test-ts, clean); `.github/workflows/test.yml` (sibling build).
- [ ] `bun run test` in booster-plugins passes; injector `scripts/tests/discover-plugins.test.ts` still passes.

### Task 3: visual check in Steam client (manual, by user) — tune colours/speed.
