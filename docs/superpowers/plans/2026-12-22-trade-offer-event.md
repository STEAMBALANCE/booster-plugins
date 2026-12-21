# Мгновенный запуск автопринятия по событию Steam: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Опросчик booster-checkout делает тик сразу, когда Steam сообщает о росте счётчика входящих офферов, не дожидаясь 20 с.

**Architecture:** Relay фреймворка в SharedJSContext следит за `NotificationCounts.trade_offers` и шлёт событие в relay-канал; `sb.trades.onIncomingOffer` доставляет его плагину; опросчик по событию вызывает `poke()`.

**Tech Stack:** TypeScript/Bun (booster-framework, booster-plugins).

**Spec:** `docs/superpowers/specs/2026-12-22-trade-offer-event-design.md` (booster-plugins).

## Global Constraints

- Репозитории: `C:/Users/Ant/Documents/booster/booster-framework`, `C:/Users/Ant/Documents/booster/booster-plugins`, ветка `feat/trade-auto-accept`. Коммиты локально, без push, автор и коммиттер jack1one (`GIT_AUTHOR_NAME=jack1one GIT_AUTHOR_EMAIL=jack1one@steambalance.cc GIT_COMMITTER_NAME=jack1one GIT_COMMITTER_EMAIL=jack1one@steambalance.cc`), без `Co-Authored-By`. Версии пакетов не поднимать.
- Relay-сообщение: `{kind: 'trade-offers-increased', count: number}`; отправляется только когда `NotificationCounts.trade_offers` — целое ≥ 0 и строго больше прошлого известного значения того же аккаунта.
- API: `TradesApi.onIncomingOffer(cb: () => void): () => void`.
- Опросчик: `poke(): void` — запуск тика сразу или один отложенный повтор после текущего; по событию `poke()` сразу и ещё раз через `5000` мс (один таймер на окно).

## Review Focus

1. Steam шлёт колбэк с неизменным `trade_offers` (меняются другие поля) → события нет (Task 1).
2. Смена аккаунта с большим счётчиком → события нет, база обновлена (Task 1).
3. Событие во время идущего тика → ровно один дополнительный тик после него, не параллельно (Task 2).
4. Пачка событий подряд → не больше одного отложенного 5-секундного таймера (Task 2).
5. Старый фреймворк без `onIncomingOffer` → плагин стартует и работает по таймеру (Task 2).

---

### Task 1: Framework — событие роста `trade_offers` и `sb.trades.onIncomingOffer`

**Files:** `src/relay/user-data.ts`, `src/api/trades.ts`, `src/api/api-types.ts`, `src/index.ts` (передать registry и relaySecret в `makeTradesApi`, как для `makeSteamApi`), `src/testing/index.ts` (мок: `onIncomingOffer` возвращает no-op), `docs/capabilities.md`, `docs/plugin-contract.md`; тесты `tests/relay-user-data.test.ts`, `tests/trades-api.test.ts`.

**Interfaces:**
- Produces: relay message `{kind:'trade-offers-increased', count}`; `TradesApi.onIncomingOffer(cb): () => void`.

- [ ] **Step 1: Failing tests:**
  - relay: колбэки с `trade_offers` 0 → 1 → событие `{kind:'trade-offers-increased', count:1}`; 1 → 1 (сменился баланс) → только `user-snapshot`, без события; 2 → 1 → без события; первый колбэк с 3 → без события; смена `strAccountName` с 0 на 5 → без события, затем 5 → 6 → событие; `NotificationCounts` отсутствует / `trade_offers` не число → без события и без падения; существующий тест «NotificationCounts-only change → no broadcast» по-прежнему не шлёт `user-snapshot`.
  - api: подписчик вызывается на сообщение `trade-offers-increased` (с правильным секретом), не вызывается на сообщение без секрета, когда секрет задан, и на другие kind; unsubscribe работает; исключение в одном колбэке не мешает второму; откат registry очищает подписки.
- [ ] **Step 2:** `bun test` → FAIL.
- [ ] **Step 3:** Реализация (relay-канал — `createRelayChannel(relaySecret)` из `src/relay/channel.ts`, как в `api/steam.ts`).
- [ ] **Step 4:** `bun test`, `bunx tsc --noEmit`, `bun run build` → PASS.
- [ ] **Step 5:** Commit `feat(trades): sb.trades.onIncomingOffer from the Steam trade-offer counter`.

### Task 2: booster-checkout — тик по событию

**Files:** `packages/booster-checkout/src/main/trade-poller.ts`, `packages/booster-checkout/src/main/install.ts`, тесты опросчика и install.

**Interfaces:**
- Consumes: `sb.trades.onIncomingOffer?` (тип объявить локально, как `find`, если копия фреймворка в пакете старая).
- Produces: `createTradePoller(...)` возвращает также `poke(): void` и `onIncomingOffer(): void` (poke сейчас + poke через 5000 мс, один таймер; таймер очищается в stop из `start()`).

- [ ] **Step 1: Failing tests:** `poke()` без идущего тика → тик запущен; `poke()` дважды во время тика → после него ровно один тик; `onIncomingOffer()` → тик сразу и ещё один через 5 с (фейковые таймеры или инъекция `setTimeout`); три `onIncomingOffer()` подряд → один отложенный тик; stop очищает таймер; install: при наличии `onIncomingOffer` подписка создаётся и снимается в cleanup, при отсутствии — плагин стартует без ошибок.
- [ ] **Step 2:** `bun test --cwd packages/booster-checkout` → FAIL. **Step 3:** реализация. **Step 4:** тесты + `bun run --cwd packages/booster-checkout build` → PASS.
- [ ] **Step 5:** Commit `feat(checkout): run the trade poller as soon as Steam reports a new offer`.
