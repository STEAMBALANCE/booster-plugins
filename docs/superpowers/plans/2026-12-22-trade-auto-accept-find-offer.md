# Автопринятие трейда — поиск оффера в Steam: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Бустер находит оффер SalesPanel во входящих Steam по `assetid` и `market_hash_name` и принимает его за один тик, не дожидаясь бэкенда; опрос бэкенда остаётся резервным путём.

**Architecture:** Новый native-op `trades_find` (injector) перебирает активные входящие офферы через `IEconService/GetTradeOffers` и возвращает номер единственного подходящего. Framework отдаёт `sb.trades.find`. Опросчик booster-checkout сначала ищет оффер сам, затем падает на номер от бэкенда. Бэкенд принимает отчёт, пока сам не знает `tradeofferid`, и шлёт алерт при расхождении.

**Tech Stack:** C++20/Catch2/CMake (booster-injector), TypeScript/Bun (booster-framework, booster-plugins), PHP 8/Laravel 13/Pest-or-PHPUnit (sb_back_laravel на mac-ank).

**Spec:** `docs/superpowers/specs/2026-12-22-trade-auto-accept-find-offer-design.md` (booster-plugins).

## Global Constraints

- Репозитории booster: `C:/Users/Ant/Documents/booster/{booster-injector,booster-framework,booster-plugins}`, ветка `feat/trade-auto-accept`. Коммиты локально, без push, автор и коммиттер jack1one (`GIT_AUTHOR_NAME=jack1one GIT_AUTHOR_EMAIL=jack1one@steambalance.cc GIT_COMMITTER_NAME=jack1one GIT_COMMITTER_EMAIL=jack1one@steambalance.cc`), без трейлера `Co-Authored-By`.
- Бэкенд: mac-ank, репозиторий `/Users/ank/Projects/cybermid/sb_back_laravel`, новый worktree `.worktrees/trade-find-offer` от `origin/main`, ветка `feat/trade-auto-accept-find-offer`. Автор — git-identity по умолчанию на mac (не переопределять). Без трейлера `Co-Authored-By`. Push и PR делает контроллер. Доступ только через PowerShell: `bb terminal run --machine mac-ank --cwd <dir> --timeout Ns --max-output-bytes N -- zsh -lc "<cmd>"` (в PowerShell `$` экранировать как `` `$ ``). PHP только в docker: `docker run --rm -v $PWD/www:/app -w /app sb_back_laravel-php-fpm php artisan test --compact <files>`; стиль — `php vendor/bin/pint <files>` там же.
- Op `trades_find`: Capability.Trades, закреплён за `booster-checkout` (как `trades_accept`). Args `{expected: {appid: int>0, market_hash_name: 1..256 code points, assetid: /^\d{1,20}$/ (обязателен)}}`. Запрос `GET https://api.steampowered.com/IEconService/GetTradeOffers/v1/?access_token=<jwt>&get_received_offers=1&active_only=1&get_descriptions=1`, 8 s, без редиректов, ≤1 MB. Подходит оффер, который проходит проверки `EvaluateTradeOffer` и у единственного получаемого предмета совпадают **и** `assetid`, **и** `market_hash_name` (byte-equal, из `descriptions` по classid+instanceid). Ответ `{ok:true, result:{status:"found", tradeofferid}}` | `{status:"none"}` | `{status:"ambiguous"}` | `{status:"failed", reason: no_session|busy|network|http_<code>|bad_response}`; плохие args / чужой плагин → `{ok:false, error:"trades_find: <reason>"}`. В JS — только номер найденного оффера. Общий с `trades_accept` слот воркера (одновременно один Steam-запрос).
- Безопасность: куки `steamLoginSecure`/`sessionid` и JWT не попадают в ответы, логи и на другие хосты, кроме `https://api.steampowered.com` и `https://steamcommunity.com`.
- Framework: `TradesApi.find(expected: {appid: number; market_hash_name: string; assetid: string}): Promise<TradeFindResult>`, `TradeFindResult = {status:'found'; tradeofferid: string} | {status:'none'} | {status:'ambiguous'} | {status:'failed'; reason: string}`.
- Опросчик: порядок источников — сначала `trades.find`, при `none`/`ambiguous`/`failed`/отсутствии `find` — номер от бэкенда со статусом `waiting_buyer`. Найденный номер → `rememberOurTrade` всегда; принятие — только при включённой настройке и `auto_accept === true`, через существующий `trades.accept` (он перепроверяет оффер). Дальше — существующие `markDone` / `report` / `notify`.
- Бэкенд `trade-result`: платеж SalesPanel есть, но `result.tradeofferid` пуст → отчёт принимается; номер есть и не совпадает → 422 `tradeofferid: trade_mismatch`; платежа нет → 422 `trade_mismatch`. Порядок 404 → 403 → 422 сохраняется. Алерт: в `SalespanelService::applyTradeStatus`, когда из истории пришёл непустой `tradeofferid`, а в `salespanel_trade_accepts` для заказа есть `accepted` с другим номером → `$this->alert("⚠️ SalesPanel: бустер принял трейд {принятый}, а SalesPanel сообщает {из истории} по заказу #{orderId}. Проверьте сделку.", 'salespanel:alert:trade-mismatch:'.$orderId)`.

## Review Focus

1. Во входящих два оффера с тем же предметом (тот же assetid) → `ambiguous`, ничего не принимается (Task 1, Task 3).
2. Совпал assetid, но другое название (или наоборот) → оффер не подходит (Task 1).
3. Старый injector/framework без `find` → опросчик работает по-старому через бэкенд (Task 3).
4. Настройка выключена → `find` всё равно вызывается и номер запоминается для логотипа, `accept` не вызывается (Task 3).
5. Бустер отчитался раньше, чем бэкенд узнал номер, а потом SalesPanel прислал другой → отчёт сохранён, алерт отправлен один раз (Task 4).

---

### Task 1: Injector — op `trades_find`

**Files:**
- Modify: `injector/src/ipc/handlers/trades_accept.h/.cpp` — режим строгого совпадения и разбор `GetTradeOffers`.
- Create: `injector/src/ipc/ops/trades_find_op.h/.cpp`.
- Modify: `injector/src/core/app.cpp` (регистрация рядом с `trades_accept`), `injector/tests/cmake/run_guard_op_cap_wiring.cmake` (`trades_find:Trades`), CMake-списки.
- Test: `injector/tests/unit/ipc/…`.

**Interfaces:**
- Produces: `enum class TradeMatch { AssetOrName, AssetAndName };` и параметр `TradeMatch match = TradeMatch::AssetOrName` у `EvaluateTradeOffer` (поведение `trades_accept` не меняется). `ParseTradesFindArgs(const nlohmann::json&) -> std::expected<TradeExpectation, std::string>` (assetid обязателен). `FindMatchingOffer(const nlohmann::json& get_trade_offers_response, const TradeExpectation&) -> nlohmann::json` — результат по контракту (`found`/`none`/`ambiguous`/`bad_response`). Op `trades_find`. Воркер-слот — тот же, что у `trades_accept` (см. как он устроен в `trades_accept_op.cpp`; при необходимости вынести общий счётчик).

- [ ] **Step 1: Failing tests:** парсинг args (нет assetid, пустой assetid, плохие appid/name → ошибки); `FindMatchingOffer`: один подходящий → found с номером; подходящих нет → none; два с тем же assetid → ambiguous; assetid совпал, имя нет → none; имя совпало, assetid нет → none; оффер, где мы отдаём предметы / два предмета / не активный / наш → none; ответ без `response` или не-объект → bad_response; пустой список/нет поля `trade_offers_received` → none; `EvaluateTradeOffer` с режимом по умолчанию проходит все старые тесты; op: чужой плагин → ошибка; guard op-cap знает `trades_find`.
- [ ] **Step 2:** Сборка тестов + `ctest --test-dir injector/build/Debug -C Debug -R <suite> --output-on-failure` (или прямой запуск тест-exe с тегом) → FAIL.
- [ ] **Step 3:** Реализация (сетевой поток — как в `trades_accept_op.cpp`: куки через CDP, тот же HTTP-клиент, те же лимиты).
- [ ] **Step 4:** Полный `ctest --test-dir injector/build/Debug -C Debug --output-on-failure --timeout 180` → PASS; цель `steambooster` собирается. Перед сборкой `steambooster` убедиться, что `steambooster.exe` не запущен; если запущен — не убивать, сообщить контроллеру.
- [ ] **Step 5:** Commit `feat(trades): trades_find op locates the SalesPanel offer among incoming trades`.

### Task 2: Framework — `sb.trades.find`

**Files:** `src/api/trades.ts`, `src/api/api-types.ts`, `src/testing/index.ts` (мок), `docs/capabilities.md`, `docs/plugin-contract.md`; тест рядом с `trades.accept`.

- [ ] **Step 1:** Failing test: `find({appid:570, market_hash_name:'Tormented Staff', assetid:'37503086969'})` → `bridge.call('trades_find', {expected:{…}})`, возвращает результат моста как есть; reject моста → reject.
- [ ] **Step 2:** `bun test` → FAIL. **Step 3:** реализация. **Step 4:** `bun test`, `bunx tsc --noEmit`, `bun run build` → PASS.
- [ ] **Step 5:** Commit `feat(trades): sb.trades.find for the SalesPanel offer`.

### Task 3: booster-checkout — опросчик ищет оффер в Steam

**Files:** `packages/booster-checkout/src/main/trade-poller.ts`, `install.ts` (передать `find`), тесты опросчика.

**Interfaces:**
- Consumes: `sb.trades.find` (может отсутствовать), `rememberOurTrade`, существующие `accept`/`markDone`/`report`/`notify`.
- Produces: `TradePollerDeps.find?: (expected) => Promise<TradeFindResult>`.

- [ ] **Step 1: Failing tests:**
  - бэкенд ещё без `tradeofferid` (статус `null`/не `waiting_buyer`), `find` → found `X`, настройка on, `auto_accept: true` → `accept('X', expected)`, `rememberOurTrade('X')`, `markDone('X')`, `report(uid,'X','accepted')`, `notify('accepted', name)`;
  - то же при выключенной настройке → `find` вызван, `X` запомнен, `accept` не вызван;
  - `auto_accept: false` → `accept` не вызван, номер запомнен;
  - `find` → none, бэкенд отдаёт `Y` + `waiting_buyer` → путь по `Y`, как сейчас;
  - `find` → ambiguous / failed / бросает → путь по бэкенду; без бэкендового номера — ничего не принимается;
  - `find` отсутствует → поведение как до задачи (все старые тесты проходят);
  - нет `assetid` в данных заказа → `find` не вызывается;
  - номер уже в `trade_accept_done` → повторно не принимается;
  - заказ в финальном статусе → `find` не вызывается.
- [ ] **Step 2:** `bun test --cwd packages/booster-checkout` → FAIL. **Step 3:** реализация. **Step 4:** тесты + `bun run --cwd packages/booster-checkout build` → PASS.
- [ ] **Step 5:** Commit `feat(checkout): find the SalesPanel offer in Steam before waiting for the backend`.

### Task 4: Бэкенд — отчёт до номера от SalesPanel и алерт о расхождении

**Files (worktree `.worktrees/trade-find-offer`):** `www/app/Http/Requests/Orders/StoreTradeResultRequest.php` (`after()`), `www/app/Services/Providers/SalespanelService.php` (`applyTradeStatus`), тесты: `www/tests/Feature/TradeAutoAcceptTest.php` и тест `applyTradeStatus` (найти существующий для SalesPanel и расширить).

- [ ] **Step 1:** Создать worktree: `git fetch origin && git worktree add .worktrees/trade-find-offer -b feat/trade-auto-accept-find-offer origin/main`; `vendor` — как в соседнем worktree `.worktrees/trade-auto-accept` (проверить, как там поставлены зависимости, повторить).
- [ ] **Step 2: Failing tests:** платеж без `tradeofferid` → 200 и строка в `salespanel_trade_accepts`; номер не совпадает → 422 `trade_mismatch` (существующий тест остаётся); платежа нет → 422; `applyTradeStatus` с `tradeofferid`, отличным от `accepted`-записи, → алерт вызван один раз с ключом `salespanel:alert:trade-mismatch:<orderId>`; совпадает / записи нет → алерта нет.
- [ ] **Step 3:** Реализация. **Step 4:** `php artisan test --compact tests/Feature/TradeAutoAcceptTest.php tests/Feature/CheckoutTest.php <тест SalesPanel>` → PASS; pint на изменённых файлах.
- [ ] **Step 5:** Commit `feat(orders): accept trade-result before SalesPanel reports the offer and alert on a mismatch (BSTR-6)`. Не пушить.

### Task 5: e2e (контроллер с пользователем)

Пересобрать dev-бустер (`sbb.cybermid.dev`), перезапустить Steam (убрать зомби-копии плагинов), покупка: оффер принимается в течение ~20 с после появления во входящих, логотип виден у ожидающего оффера; бэкенд после выкатки PR — запись `accepted` без 422.
