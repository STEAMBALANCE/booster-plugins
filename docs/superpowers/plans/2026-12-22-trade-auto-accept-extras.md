# Автопринятие трейда — трей, уведомления, логотип: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункт «Автопринятие трейда» в трее, уведомления Windows о результате автопринятия и логотип SteamBalance у наших офферов на /tradeoffers.

**Architecture:** Injector (C++) сам читает/пишет настройку `booster-checkout/trade_auto_accept` из своего configs store для меню трея и получает новый op `trades_notify` (Capability.Trades, только booster-checkout), который показывает balloon по одному из трёх шаблонов. Framework отдаёт `sb.trades.notify`. Опросчик booster-checkout уведомляет о финальных решениях и запоминает номера трейдов своих заказов; booster-skins на странице трейдов спрашивает их по шине и ставит логотип.

**Tech Stack:** C++20 / Win32 / Catch2 / CMake (booster-injector), TypeScript / Bun test (booster-framework, booster-plugins), Svelte popup.

**Spec:** `docs/superpowers/specs/2026-12-22-trade-auto-accept-extras-design.md` (booster-plugins). Базовая спека: `docs/superpowers/specs/2026-12-20-trade-auto-accept-design.md`.

## Global Constraints

- Репозитории: `C:/Users/Ant/Documents/booster/booster-injector`, `…/booster-framework`, `…/booster-plugins`; ветка `feat/trade-auto-accept` в каждом (уже checked out).
- Коммиты только локально, без push, автор и коммиттер jack1one: префикс `GIT_AUTHOR_NAME=jack1one GIT_AUTHOR_EMAIL=jack1one@steambalance.cc GIT_COMMITTER_NAME=jack1one GIT_COMMITTER_EMAIL=jack1one@steambalance.cc git commit …`. Без трейлера `Co-Authored-By`. Стиль сообщений — как в `git log` репозитория (`feat(scope): …`).
- Кириллица только в `strings/ru.json` (injector — корневой `strings/ru.json`, плагины — `packages/<plugin>/strings/ru.json`), после правки — `just gen-strings` (injector) / генератор строк плагина; в коде — через сгенерированные константы.
- Настройка: plugin id `booster-checkout`, ключ `trade_auto_accept`, значение `{"enabled": <bool>, "changed_at": "<ISO-8601>"}`. Включено только при `enabled === true`; отсутствие/битый JSON = выключено.
- Тексты (ru.json):
  - меню трея: `Автопринятие трейда`;
  - balloon `accepted`: `Трейд принят автоматически: {item}`;
  - balloon `needs_confirmation`: `Трейд принят: {item}. Подтвердите его в Steam`;
  - balloon `not_accepted`: `Трейд не принят автоматически: {item}. Проверьте его в Steam`;
  - заголовок balloon — имя продукта (`kGeneralProductDisplayName`), как у существующих balloon'ов;
  - подсказка логотипа: `Трейд SteamBalance`.
- Op `trades_notify`: args `{kind: "accepted"|"needs_confirmation"|"not_accepted", item: string}`; `OpCap::Trades` + закрепление за `booster-checkout` (как `trades_accept`); `item`: trim, управляющие символы → пробел, не длиннее 64 символов (длиннее — обрезать до 63 + `…`), пустой → ошибка `bad-args`. Не больше 10 уведомлений в минуту, сверх — `{ok:false, error:"trades_notify: rate_limited"}`.
- Шина: запрос `booster-skins.our-trades.request` `{reqId: string}`, ответ `booster-checkout.our-trades.result` `{reqId, ids: string[]}`. booster-checkout добавляет `booster-skins.our-trades.request` в `subscribeTopics`, booster-skins — `booster-checkout.our-trades.result`.
- `our_trades`: config key booster-checkout, массив строк `tradeofferid` (1–20 цифр), последние 100, без дублей.
- Безопасность из базовой спеки остаётся в силе: куки Steam и JWT не попадают в ответы, логи и другие хосты.
- `steambooster.exe` сейчас не запущен; dev-loop не запускать (e2e делает контроллер).

## Review Focus

1. Настройку переключили в трее при незапущенном Steam → значение сохранено, следующее окно оплаты и popup показывают его (Task 1, Task 5).
2. Файла настройки нет или в нём мусор → галочка в трее снята, клик записывает `enabled: true` (Task 1).
3. Название предмета с переводами строк, управляющими символами или длиной 500 символов → balloon с чистой обрезанной строкой; пустое → `bad-args` (Task 2).
4. Трейд приняли вручную или отменили (`not_active`/`not_found` до лимита попыток) → уведомления «не принят» нет (Task 4).
5. Страница трейдов при молчащем booster-checkout (старая версия) → без логотипов и ошибок; повторный проход по той же странице не дублирует логотип; `/tradeoffers/sent/` не трогается (Task 6).

---

### Task 1: Injector — пункт «Автопринятие трейда» в трее

**Files:**
- Create: `injector/src/configs/trade_auto_accept_setting.h`, `.cpp` — чтение/запись настройки через configs store.
- Modify: `injector/src/tray/menu.h`, `menu.cpp` (новый `cmd_id::kToggleTradeAutoAccept`, пункт над «Автозапуском» в той же группе, `MF_CHECKED` по флагу), `injector/src/tray/tray_icon.h/.cpp` (callback `OnToggleTradeAutoAccept`, provider текущего значения, вызываемый при каждом `ShowMenu`), `injector/src/core/lifecycle_tray.cpp` + событие/обработчик lifecycle (по образцу `ToggleAutostartRequested`), `strings/ru.json` + `just gen-strings`, CMake-списки источников/тестов.
- Test: `injector/tests/unit/tray/…` (меню), `injector/tests/unit/configs/…` (настройка).

**Interfaces:**
- Produces: `namespace sb::configs { bool ReadTradeAutoAccept(<configs store>&); bool WriteTradeAutoAccept(<configs store>&, bool enabled, std::chrono::system_clock::time_point now); }` — тип store взять из `configs_store.h`; Write возвращает false при ошибке записи. `BuildContextMenu(...)` получает дополнительный `bool trade_auto_accept_enabled`.

- [ ] **Step 1: Failing tests.**
  - `ReadTradeAutoAccept`: нет записи → false; `{"enabled":true,...}` → true; `{"enabled":"yes"}` / не-JSON → false.
  - `WriteTradeAutoAccept(store, true, t)` → после неё Read → true, а сырой JSON содержит `"enabled":true` и `"changed_at"` в ISO-8601 UTC.
  - Меню: во всех состояниях `State` есть пункт `kToggleTradeAutoAccept` с текстом из строк; `MF_CHECKED` ⇔ флаг; стоит непосредственно перед `kToggleAutostart`.
  - Обработчик события: читает текущее значение, пишет инвертированное; при ошибке записи — `spdlog::warn` без значения настройки и без изменения.
- [ ] **Step 2:** Собрать тесты (`cmake --build injector/build/Debug --config Debug --target <test target> --parallel`), запустить `ctest --test-dir injector/build/Debug -C Debug -R <фильтр> --output-on-failure` → FAIL.
- [ ] **Step 3:** Реализация. Галочку читать в момент открытия меню (provider), не кэшировать.
- [ ] **Step 4:** Тесты → PASS; затем полный `ctest --test-dir injector/build/Debug -C Debug --output-on-failure --timeout 180` → PASS.
- [ ] **Step 5:** Commit: `feat(tray): trade auto-accept toggle in the tray menu`.

### Task 2: Injector — op `trades_notify` и balloon

**Files:**
- Create: `injector/src/ipc/ops/trades_notify_op.h`, `.cpp`.
- Modify: `injector/src/core/app.cpp` (регистрация рядом с `trades_accept`), событие lifecycle для показа balloon на UI-потоке (по образцу существующих `tray_.ShowBalloon` в `lifecycle_handlers_*.cpp`), `strings/ru.json` + `just gen-strings`, `injector/tests/cmake/run_guard_op_cap_wiring.cmake` (добавить `trades_notify:Trades`), CMake-списки.
- Test: `injector/tests/unit/ipc/…trades_notify…`.

**Interfaces:**
- Consumes: роутер/`OpCap::Trades`/закрепление плагина — как в `trades_accept_op.cpp`.
- Produces: op `trades_notify`, ответ `{ok:true, result:{shown:true}}` после постановки balloon в очередь; ошибки `{ok:false, error:"trades_notify: <bad-args|forbidden|rate_limited>"}`. Фабрика `MakeTradesNotifyHandler(<post fn>)`, где post fn принимает готовые `title`/`body` (`std::wstring`) и потокобезопасно передаёт их на UI-поток.

- [ ] **Step 1: Failing tests.**
  - каждый `kind` → body по своему шаблону с подставленным `item`, title = имя продукта;
  - `item` `"  AK\n-47 \x01 "` → `"AK -47"` (trim + управляющие → пробел + схлопывание пробелов допустимо, но тест фиксирует выбранное поведение); 500 символов → 63 + `…`;
  - неизвестный `kind`, не-строка `item`, пустой после очистки `item` → `bad-args`, post fn не вызван;
  - вызов от плагина ≠ booster-checkout → ошибка, post fn не вызван;
  - 11-й вызов за минуту → `rate_limited` (часы — через test seam);
  - guard op-cap wiring тест знает `trades_notify:Trades`.
- [ ] **Step 2:** Сборка тестов + `ctest -R` → FAIL.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** `ctest -R` → PASS; полный `ctest` → PASS.
- [ ] **Step 5:** Commit: `feat(trades): trades_notify op shows the auto-accept result balloon`.

### Task 3: Framework — `sb.trades.notify`

**Files:**
- Modify: `src/api/trades.ts`, `src/api/api-types.ts` (`TradesApi.notify`), документация контракта плагина, где описан `trades.accept`.
- Test: рядом с тестами `trades.accept`.

**Interfaces:**
- Produces: `TradesApi.notify(kind: 'accepted' | 'needs_confirmation' | 'not_accepted', item: string): Promise<void>` → `bridge.call('trades_notify', {kind, item})`; ошибка моста пробрасывается reject'ом.

- [ ] **Step 1:** Failing test: `notify('accepted', 'Tormented Staff')` вызывает `bridge.call('trades_notify', {kind:'accepted', item:'Tormented Staff'})` и резолвится `undefined`; reject моста → reject.
- [ ] **Step 2:** `bun test` → FAIL.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** `bun test` и проверка типов, как в CI репозитория → PASS.
- [ ] **Step 5:** Commit: `feat(trades): sb.trades.notify for the auto-accept result`.

### Task 4: booster-checkout — опросчик: уведомления и `our_trades`

**Files:**
- Modify: `packages/booster-checkout/src/main/trade-poller.ts`, `install.ts` (передать `notify`), новый `src/main/our-trades.ts` (чтение/добавление списка).
- Test: `packages/booster-checkout/tests/…trade-poller…`, `…our-trades…`.

**Interfaces:**
- Consumes: `sb.trades.notify` (Task 3) — может отсутствовать.
- Produces: `OUR_TRADES_KEY = 'our_trades'`; `readOurTrades(configs): Promise<string[]>` (битое/нет → `[]`); `rememberOurTrade(configs, id): Promise<void>` (без дублей, последние 100, ошибки глотает с `log.warn`). `TradePollerDeps` получает `notify?: (kind, item) => Promise<void>`.

- [ ] **Step 1: Failing tests.**
  - выключенная настройка: тик всё равно запрашивает заказы и запоминает `tradeofferid` (в т. ч. при финальном статусе и при `auto_accept: false`), но `trades.accept` не вызывается;
  - `accepted` → `notify('accepted', market_hash_name)`; `accepted` + `needs_confirmation` → `notify('needs_confirmation', …)`;
  - финальный skip безопасности (`our_offer`, `gives_items`, `item_count`, `item_mismatch`) → `notify('not_accepted', …)`;
  - лимит попыток с причиной `network` → `not_accepted`; с `not_active`/`not_found` → уведомления нет;
  - `notify` отсутствует или бросает → поведение опросчика и отчёт `trade-result` не меняются;
  - `rememberOurTrade`: дубль не добавляется, 101-й вытесняет самый старый, мусорный id (`"12a"`) игнорируется.
- [ ] **Step 2:** `bun test --cwd packages/booster-checkout` → FAIL.
- [ ] **Step 3:** Реализация. Уведомление — после `markDone` и отчёта, fire-and-forget.
- [ ] **Step 4:** `bun test --cwd packages/booster-checkout` → PASS.
- [ ] **Step 5:** Commit: `feat(checkout): notify trade auto-accept results and remember our trade offers`.

### Task 5: booster-checkout — popup перечитывает настройку, ответ `our-trades`

**Files:**
- Modify: `packages/booster-checkout/src/main/install.ts` (при открытии popup перечитать `readTradeAutoAccept` и разослать; подписка на `booster-skins.our-trades.request`), `src/plugin-meta.ts` (`subscribeTopics` += `booster-skins.our-trades.request`).
- Test: тесты install/popup и новый тест ответа по шине.

**Interfaces:**
- Consumes: `readOurTrades` (Task 4), `trade_accept_done` (`TRADE_ACCEPT_DONE_KEY`).
- Produces: на `booster-skins.our-trades.request {reqId: string}` публикует `booster-checkout.our-trades.result {reqId, ids}`, где `ids` — объединение `our_trades` и `trade_accept_done` без дублей; запрос без строкового `reqId` игнорируется.

- [ ] **Step 1: Failing tests:** настройку изменили в хранилище в обход плагина → следующее открытие popup получает `{kind:'trade-auto-accept', enabled:true}`; запрос по шине → ответ с объединённым списком; без `reqId` → ответа нет; `pluginMeta.subscribeTopics` содержит новый топик.
- [ ] **Step 2:** `bun test --cwd packages/booster-checkout` → FAIL.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** `bun test --cwd packages/booster-checkout` → PASS.
- [ ] **Step 5:** Commit: `feat(checkout): re-read trade auto-accept on popup open and answer our-trades requests`.

### Task 6: booster-skins — логотип на /tradeoffers

**Files:**
- Create: `packages/booster-skins/src/pages/tradeoffers.ts` (+ CSS по образцу существующих компонентов с логотипом), клиент шины `our-trades` в `src/lib/`.
- Modify: регистрация страницы (как у `pages/item.ts` / `search.ts`), `src/plugin-meta.ts` (`subscribeTopics: ['booster-checkout.our-trades.result']`), `strings/ru.json` + генерация.
- Test: `packages/booster-skins/tests/…tradeoffers…` с HTML-фикстурой.

**Interfaces:**
- Consumes: топики из Global Constraints; `SB_SKINS_LOGO_SVG` из `components/logo.ts`.
- Produces: `isTradeOffersUrl(href: string): boolean` — true для `https://steamcommunity.com/id/<x>/tradeoffers/` и `/profiles/<digits>/tradeoffers/` с любым query (в т. ч. `?history=1`), false для `/tradeoffers/sent/` и прочего; `markOurTradeOffers(root: ParentNode, ids: ReadonlySet<string>): number` — ставит логотип в шапку каждого `.tradeoffer` с `id="tradeofferid_<id>"` из набора, возвращает число новых; повторный вызов не дублирует. `requestOurTrades(bus, timeoutMs = 5000): Promise<Set<string>>` — таймаут/мусор → пустой набор.

- [ ] **Step 1: Failing tests:** URL-матрица; фикстура с тремя офферами (два наших) → 2 логотипа с `title`/`aria-label` «Трейд SteamBalance», третий без; второй вызов → 0 и всё ещё 2 логотипа; ответ с чужим `reqId` игнорируется; таймаут → пустой набор и ни одного логотипа.
- [ ] **Step 2:** `bun test --cwd packages/booster-skins` → FAIL.
- [ ] **Step 3:** Реализация. Разметку оффера Steam взять из `div.tradeoffer#tradeofferid_<id>`; логотип вставить в шапку оффера (`.tradeoffer_header`), размер как у логотипа на кнопке «Купить».
- [ ] **Step 4:** `bun test --cwd packages/booster-skins` → PASS; сборка плагина `bun run --cwd packages/booster-skins build` → OK.
- [ ] **Step 5:** Commit: `feat(skins): SteamBalance logo on our trade offers`.

### Task 7: e2e (контроллер вместе с пользователем)

Сборка dev-бустера на `sbb.cybermid.dev`, проверка: пункт в трее синхронен с popup и окном оплаты; balloon после автопринятия; логотип во входящих и в истории.
