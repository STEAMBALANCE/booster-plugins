# Автопринятие трейда от SteamBalance — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** booster сам принимает входящий трейд-оффер по заказу скина SalesPanel, если пользователь согласился галочкой в окне подтверждения или переключателем в меню booster.

**Architecture:** Окно подтверждения (sb_front) читает и пишет локальную настройку booster через мост `window.SteamBooster` и шлёт флаг согласия в заказ (sb_back_laravel). booster-checkout опрашивает свои скиновые заказы, и когда у заказа появляется `tradeofferid`, вызывает нативный op `trades_accept` (booster-injector). Op сам читает cookie сессии Steam через CDP, проверяет оффер через `IEconService/GetTradeOffer` и принимает его через `steamcommunity.com`. Авторизации нет: бэкенд отдаёт данные автопринятия только запросу с `x-booster-uuid`, совпадающим с `orders_booster.setup_uuid`.

**Tech Stack:** C++23 / CMake / Catch2 (injector), TypeScript + bun:test (framework, plugins), Svelte 5 (popup), Laravel 13 / PHP 8.4 / PHPUnit 12 (backend), Next.js 16 / React 19 / Vitest + RTL (front).

**Spec:** `booster-plugins/docs/superpowers/specs/2026-12-20-trade-auto-accept-design.md`

## Global Constraints

- Коммиты в `booster-injector`, `booster-framework`, `booster-plugins` — автор и коммиттер `jack1one <jack1one@steambalance.cc>`. Окружение экспортирует `GIT_AUTHOR_*`/`GIT_COMMITTER_*` = ankkk, поэтому каждый `git commit` запускать с префиксом `GIT_AUTHOR_NAME=jack1one GIT_AUTHOR_EMAIL=jack1one@steambalance.cc GIT_COMMITTER_NAME=jack1one GIT_COMMITTER_EMAIL=jack1one@steambalance.cc` и проверять `git log -1 --format='%an <%ae> / %cn <%ce>'`.
- Коммиты в sb_back_laravel и sb_front — git-identity по умолчанию на macbook (ANK); ничего не переопределять.
- **Ничего не пушить**, PR не открывать.
- Стиль коммитов: `type(scope): summary` (conventional), без bump версий — версии поднимает отдельный release-коммит.
- Код на macbook выполнять только через `bb terminal run --machine mac-ank --cwd <abs path> --timeout <N>s -- sh -c "<cmd>"` из PowerShell.
- Текст галочки — ровно «Автоматически принимать трейд оффер от SteamBalance». Название настройки — «Автопринятие трейда».
- Cookie `steamLoginSecure`/`sessionid` и JWT никогда не возвращаются в JS, не логируются и не отправляются никуда, кроме `https://api.steampowered.com` и `https://steamcommunity.com`.
- Op плагина называется `trades_accept`, capability — `trades`, разрешён только плагину `booster-checkout`.
- Kill switch бэкенда: `config('checkout.trade_auto_accept')`, env `CHECKOUT_TRADE_AUTO_ACCEPT`, по умолчанию `false`.
- Кириллица в `.ts` исходниках плагинов — только с маркером `// strings-allow-cyrillic`; UI-строки — через `strings/ru.json` + `bun run gen-strings`.

## Общие контракты (используются несколькими задачами)

**Нативный op `trades_accept`** (Task 4 → Task 6)
- args: `{ tradeofferid: string /^\d{1,20}$/, expected: { appid: number (int > 0), market_hash_name: string (1..256), assetid: string /^\d{0,20}$/ } }`
- result: `{ status: 'accepted' | 'skipped' | 'failed', reason?: string, needs_confirmation?: boolean }`
- reasons: skipped — `not_found`, `not_active`, `our_offer`, `gives_items`, `item_count`, `item_mismatch`; failed — `no_session`, `busy`, `network`, `http_<code>`, `steam_error`, `bad_response`.
- Ошибки валидации args и «чужой плагин» → reply `{ok:false, error:'trades_accept: <причина>'}` (promise плагина reject).

**Делегат настройки** (Task 5 ↔ Task 7 ↔ Task 8)
- `_sec.tradeAutoAccept` — секретное имя функции в Main: `(req: {op:'get'} | {op:'set', enabled:boolean}) => Promise<{enabled:boolean}>`; при ошибке reject `Error('trade-auto-accept: <code>')`, code ∈ `bad-args | timeout | failed`.
- Шина (свой префикс booster-checkout): запрос `booster-checkout.trade-auto-accept.request` `{reqId, op, enabled?}`, ответ `booster-checkout.trade-auto-accept.result` `{reqId, ok, enabled?, error?}`. Таймаут 10 с.
- Мост страницы: `SteamBooster.getTradeAutoAccept(): Promise<boolean>`, `SteamBooster.setTradeAutoAccept(enabled: boolean): Promise<boolean>` (возвращает новое значение).

**Конфиги booster-checkout** (Task 8, Task 9)
- `trade_auto_accept`: `{ enabled: boolean, changed_at: string /* ISO */ }`, отсутствие = выключено.
- `skin_orders`: `Array<{ uid: string, added_at: number /* ms */ }>`, ≤ 20.
- `trade_accept_done`: `string[]` tradeofferid, ≤ 50, FIFO.

**Бэкенд** (Task 1–3 → Task 9, Task 10)
- `POST /api/services/skins` body принимает `auto_accept_trade: boolean`.
- `GET /api/orders/{uid}` → `data.trade = { status, tradeofferid, auto_accept?: boolean, appid?: number, market_hash_name?: string, assetid?: string }`; поля с `?` — только при совпадении `x-booster-uuid` с `orders_booster.setup_uuid`.
- `POST /api/orders/{uid}/trade-result` body `{ tradeofferid: string, result: 'accepted'|'skipped'|'failed', reason?: string ≤ 64 }` → `200 {success:true}`; `404` нет заказа; `403` setup_uuid не совпал; `422` невалидное тело.

## Review Focus

1. **Steam-сессия протухла или пользователь вышел из аккаунта** — op отвечает `failed:no_session`, плагин не падает, повторяет не больше 3 раз и оставляет обмен на ручное принятие. Тесты: Task 4 «no session», Task 9 «gives up after 3 failures».
2. **Пользователь выключил переключатель, пока заказ ждёт оффер** — следующий тик ничего не принимает. Настройка читается на каждом тике, а не кешируется. Тест: Task 9 «setting off skips accept».
3. **booster перезапустился между принятием и отчётом** — повторного принятия нет: список обработанных id в конфиге. Тест: Task 9 «done list survives restart».
4. **Продавец прислал оффер с лишним предметом или с запросом предметов** — `skipped`, ничего не принято. Тесты: Task 4 «gives_items», «item_count».
5. **Старый injector без `trades` или старый booster без новых методов моста** — плагин не включает опрос, когда `sb.trades` нет; фронт не показывает галочку, когда в мосте нет `getTradeAutoAccept`. Тесты: Task 9 «no trades api → poller disabled», Task 10 «no bridge method → no checkbox».

---

### Task 0: Ветки и worktree

**Files:** —

- [ ] **Step 1: booster-репы (bali-win).** В каждом из `C:\Users\Ant\Documents\booster\booster-injector`, `booster-framework`, `booster-plugins` выполнить `git switch -c feat/trade-auto-accept` от текущего `main`. В injector и plugins `main` уже на 1 локальный коммит впереди origin, это ожидаемо. Проверка: `git status -sb` показывает `## feat/trade-auto-accept`, рабочее дерево чистое.
- [ ] **Step 2: backend worktree (mac).** `cd /Users/ank/Projects/cybermid/sb_back_laravel && git worktree add .worktrees/trade-auto-accept -b feat/trade-auto-accept origin/main`. Зависимости: `cd .worktrees/trade-auto-accept/www && composer install --no-interaction`. `.env` скопировать из `/Users/ank/Projects/cybermid/sb_back_laravel/www/.env`. Проверка: `php artisan test --compact tests/Feature/CheckoutTest.php` — PASS.
- [ ] **Step 3: front worktree (mac).** `cd /Users/ank/Projects/cybermid/sb_front-checkout-login && git worktree add /Users/ank/Projects/cybermid/sb_front-trade-auto-accept -b feat/trade-auto-accept origin/master`, затем в нём `bun install`. `origin/master` содержит весь `origin/staging`. Проверка: `bun run test:run src/components/Purchase` — PASS.

---

### Task 1: Бэкенд — флаг согласия в заказе и kill switch

**Files:**
- Modify: `www/config/checkout.php` — ключ `'trade_auto_accept' => (bool) env('CHECKOUT_TRADE_AUTO_ACCEPT', false)`
- Modify: `www/app/Http/Controllers/API/ServiceController.php:668` (сборка `'params'`)
- Test: `www/tests/Feature/TradeAutoAcceptTest.php` (новый, setUp по образцу `tests/Feature/CheckoutTest.php`: sqlite in-memory, `Http::fake`, ручной `Schema::create`)

**Interfaces:**
- Produces: `orders.params.auto_accept_trade: bool`, `orders.params.auto_accept_trade_at: string` (ISO-8601) — только у скиновых заказов из окна (`checkout_id` не пуст).

- [ ] **Step 1: Write the failing tests.** В `TradeAutoAcceptTest` пройти через окно, как в `CheckoutTest`: создать чекаут скина с booster-заголовками, затем `POST /api/services/skins` с `checkout_id`.
  - `test_skin_order_from_checkout_stores_auto_accept_flag`: body `auto_accept_trade: true` → `params.auto_accept_trade === true`, `auto_accept_trade_at` не пуст.
  - `test_skin_order_without_flag_stores_false`: поле не передано → `false`.
  - `test_auto_accept_flag_accepts_string_booleans`: `"1"` → `true`, `"false"` → `false`.
- [ ] **Step 2: Run** `php artisan test --compact tests/Feature/TradeAutoAcceptTest.php`. Expected: FAIL (ключа нет в params).
- [ ] **Step 3: Implement.** В `ServiceController::order`, если `$shortName === 'skins'` и `!empty($in->checkout_id)`, смёржить в `$salespanelOrder->params` два ключа: `auto_accept_trade` (`filter_var($in->auto_accept_trade ?? false, FILTER_VALIDATE_BOOLEAN)`) и `auto_accept_trade_at` (`now()->toIso8601String()`). Флаг читается из `$in`, потому что `validateOrderCreate` отбрасывает неизвестные поля. `CheckoutService::orderInput` пробрасывает поле body как есть. Добавить ключ в `config/checkout.php`.
- [ ] **Step 4: Run** тот же тест и `tests/Feature/CheckoutTest.php`. Expected: PASS. Затем `vendor/bin/pint --dirty --format agent`.
- [ ] **Step 5: Commit** `feat(skins): сохранять согласие на автопринятие трейда в заказе (BSTR-6)`.

### Task 2: Бэкенд — поля автопринятия в `GET /api/orders/{uid}`

**Files:**
- Modify: `www/app/Http/Controllers/API/OrderController.php` (блок `$trade` в `view`, ~стр. 150–160)
- Test: `www/tests/Feature/TradeAutoAcceptTest.php`

**Interfaces:**
- Consumes: `orders.params` из Task 1; `orders_booster.setup_uuid`; `config('checkout.trade_auto_accept')`.
- Produces: контракт `data.trade` из «Общих контрактов».

- [ ] **Step 1: Write the failing tests.** `OrderController` ищет заказ через MySQL-функцию `uuid_to_bin`, а тесты идут на sqlite. Поэтому в `setUp` зарегистрировать её: `DB::connection()->getPdo()->sqliteCreateFunction('uuid_to_bin', fn (string $u) => hex2bin(str_replace('-', '', $u)), 1)`. `orders.uid` вставлять бинарём (`Order::setUidAttribute` пакует так же). Заказ вставить через `DB::table('orders')`, gate_optimal `salespanel`. Также вставить `salespanel_payments` с `trade_status='waiting_buyer'`, `result={"tradeofferid":"123"}` и `orders_booster` с setup_uuid `S`. Params: `{appid:730, market_hash_name:"AK-47 | Redline (Field-Tested)", assetid:"999", auto_accept_trade:true}`.
  - `test_view_returns_auto_accept_fields_for_matching_setup_uuid`: заголовок `x-booster-uuid: S`, config `true` → `trade` содержит `auto_accept:true, appid:730, market_hash_name:"AK-47 | Redline (Field-Tested)", assetid:"999"`.
  - `test_view_hides_fields_without_header`: без заголовка → в `trade` только `status` и `tradeofferid`.
  - `test_view_hides_fields_for_other_setup_uuid`: другой uuid → только `status` и `tradeofferid`.
  - `test_kill_switch_forces_auto_accept_false`: config `false` → `auto_accept:false`, остальные поля есть.
- [ ] **Step 2: Run** `php artisan test --compact --filter=test_view_ tests/Feature/TradeAutoAcceptTest.php`. Expected: FAIL.
- [ ] **Step 3: Implement.** В `view` после сборки `$trade`:
  - `setup_uuid` взять через `DB::table('orders_booster')->where('order_id', $order->id)->value('setup_uuid')`;
  - сравнивать через `hash_equals` с `request()->header('x-booster-uuid')`, оба значения непустые;
  - при совпадении добавить в `$trade` четыре поля из уже декодированного `$skinParams`;
  - `auto_accept` = `config('checkout.trade_auto_accept') && ($skinParams['auto_accept_trade'] ?? false) === true`.
- [ ] **Step 4: Run** тест. Expected: PASS. Затем pint.
- [ ] **Step 5: Commit** `feat(orders): отдавать бустеру данные для автопринятия трейда (BSTR-6)`.

### Task 3: Бэкенд — `POST /api/orders/{uid}/trade-result`

**Files:**
- Create: `www/database/migrations/2026_12_21_120000_create_salespanel_trade_accepts_table.php` — колонки `id`, `order_id` (unsignedInteger, FK orders cascade), `tradeofferid` (string 20), `result` (string 16), `reason` (string 64, nullable), `setup_uuid` (uuid), `created_at` (timestamp); уникальный индекс (`order_id`, `tradeofferid`, `result`)
- Create: `www/app/Http/Requests/Orders/StoreTradeResultRequest.php` — правила: `tradeofferid` `required|regex:/^\d{1,20}$/`; `result` `required|in:accepted,skipped,failed`; `reason` `nullable|string|max:64`
- Create: `www/app/Http/Controllers/API/TradeResultController.php` (`store(StoreTradeResultRequest $request, string $uid): JsonResponse`)
- Modify: `www/routes/api.php` — `Route::post('/orders/{uid}/trade-result', [TradeResultController::class, 'store'])->where('uid', <тот же uuid-regex, что у /orders/{uid}>)->middleware('throttle:trade-result')`, объявить **до** `/orders/{uid}`
- Modify: `www/app/Providers/AppServiceProvider.php` — `RateLimiter::for('trade-result', fn () => Limit::perMinute(30)->by(Helper::getClientIp(false)))`
- Test: `www/tests/Feature/TradeAutoAcceptTest.php`

Модель для таблицы не создаём: пишем через `DB::table(...)->insertOrIgnore`, как `attachOrder`.

- [ ] **Step 1: Write the failing tests.**
  - `test_trade_result_is_stored_once`: два одинаковых POST → оба 200 `{success:true}`, в таблице одна строка.
  - `test_trade_result_rejects_foreign_setup_uuid`: → 403, строк нет.
  - `test_trade_result_unknown_order`: → 404.
  - `test_trade_result_validates_body`: `result:"ok"` → 422.
  - `test_trade_result_does_not_change_order_status`: `orders.status` не изменился.
- [ ] **Step 2: Run** `--filter=test_trade_result_`. Expected: FAIL (404 на маршрут).
- [ ] **Step 3: Implement.**
  - Контроллер находит заказ: `DB::table('orders')->whereRaw('uuid_to_bin(?) = uid', [$uid])->value('id')`, в sqlite-тестах — так же, как это делает `OrderController`.
  - Проверяет setup_uuid как в Task 2.
  - Пишет `insertOrIgnore` и `Log::info('[SalesPanel] trade auto-accept result', [...])` без cookie и PII.
- [ ] **Step 4: Run** весь `TradeAutoAcceptTest`. Expected: PASS. Затем pint.
- [ ] **Step 5: Commit** `feat(orders): приём отчёта бустера о принятии трейда (BSTR-6)`.

### Task 4: Injector — capability `trades` и op `trades_accept`

**Files:**
- Create: `injector/src/ipc/handlers/trades_accept.h/.cpp` — чистая логика без IO
- Create: `injector/src/ipc/ops/trades_accept_op.h/.cpp` — op: потоки, cookie, HTTP
- Modify: `injector/src/ipc/router.h:59` (`OpCap::Trades`), `router.cpp:29-39` (`OpCapToCap`)
- Modify: `injector/src/ipc/plugin_token_registry.h:16` (`Cap::Trades`; комментарий «Exactly these seven» → eight), `plugin_token_registry.cpp:29-38` (`"trades"`)
- Modify: `injector/src/update/manifest_loader.cpp:174-177`, `injector/src/core/dev_config.cpp:25-28` — `"trades"` в `IsKnownCapability`
- Modify: `injector/src/core/app.cpp` — регистрация рядом с `net_fetch` (~1437-1453), resolver'ы через именованные локальные переменные
- Modify: `injector/src/CMakeLists.txt` (~138-146), `injector/tests/CMakeLists.txt` (~376-388, `booster-tests-ipc`)
- Modify: `injector/tests/cmake/run_guard_op_cap_wiring.cmake` — `"trades_accept:Trades"` в `EXPECTED_WIRING`, ветка `elseif(call_text MATCHES "OpCap::Trades")`, шапка-комментарий
- Modify: `injector/tests/unit/ipc/plugin_token_registry_test.cpp:87` — `"trades"` в списке
- Test: `injector/tests/unit/ipc/trades_accept_test.cpp`, `injector/tests/unit/ipc/trades_accept_op_test.cpp`

**Interfaces:**
- Produces (handlers/trades_accept.h, `namespace sb::ipc`):
  - `struct TradeExpectation { int appid; std::string market_hash_name; std::string assetid; };`
  - `struct TradeVerdict { bool accept; std::string reason; std::string partner_steamid64; };` — reason пуст, если `accept`.
  - `std::expected<TradeExpectation, std::string> ParseTradesAcceptArgs(const nlohmann::json& args, std::string& tradeofferid_out);`
  - `TradeVerdict EvaluateTradeOffer(const nlohmann::json& get_trade_offer_response, const TradeExpectation& expected);`
  - `nlohmann::json InterpretAcceptResponse(int http_status, std::string_view body);` → объект `result` из контракта.
  - `struct SteamSession { std::string steam_login_secure; std::string sessionid; std::string jwt; };` + `std::optional<SteamSession> PickSteamSession(const std::vector<sb::cdp::Cookie>&);` — только домен `steamcommunity.com`; jwt — часть после `||` в url-decoded значении.
- Produces (ops/trades_accept_op.h, `namespace sb::ipc::ops`): `OpHandler MakeTradesAcceptHandler(DriverResolver resolve_driver, ResolverNameFn get_resolver_name, HttpClientResolver resolve_http);`

- [ ] **Step 1: Write the failing tests for pure logic** (`trades_accept_test.cpp`, имена `"EvaluateTradeOffer: …"`). Фикстура — JSON формата `GetTradeOffer`: `{"response":{"offer":{"tradeofferid","accountid_other":123,"is_our_offer":false,"trade_offer_state":2,"items_to_receive":[{"appid":730,"assetid":"999","classid":"1","instanceid":"0"}]},"descriptions":[{"appid":730,"classid":"1","instanceid":"0","market_hash_name":"★ Karambit | Fade (Factory New)"}]}}`.
  - happy path → `accept=true`, `partner_steamid64 == "76561197960265851"` (76561197960265728 + 123);
  - `response:{}` → `not_found`;
  - state 3 → `not_active`;
  - `is_our_offer:true` → `our_offer`;
  - непустой `items_to_give` → `gives_items`;
  - два предмета → `item_count`;
  - другой appid → `item_mismatch`;
  - имя другое, но assetid совпал → `accept`;
  - имя совпало побайтно (со `★`), assetid другой → `accept`;
  - оба другие → `item_mismatch`.
  
  Плюс `InterpretAcceptResponse`:
  - `200 {"tradeid":"5"}` → `accepted`;
  - `200 {"needs_mobile_confirmation":true}` → `accepted` + `needs_confirmation:true`;
  - `500 {"strError":"…(42)"}` → `failed:steam_error`;
  - `403` → `failed:http_403`;
  - не-JSON → `failed:bad_response`.
  
  Плюс `PickSteamSession`:
  - cookie только для `store.steampowered.com` → `nullopt`;
  - `steamLoginSecure=7656…%7C%7C<jwt>` → `jwt` извлечён.
  
  Плюс `ParseTradesAcceptArgs`:
  - `tradeofferid:"12a"` → ошибка;
  - имя длиннее 256 → ошибка.
- [ ] **Step 2: Run** `cmake --build injector/build/Debug --config Debug --target booster-tests-ipc --parallel` → FAIL (нет файла/символов).
- [ ] **Step 3: Implement** `handlers/trades_accept.*`, добавить в CMake. `market_hash_name` берётся из `descriptions` по паре (`classid`, `instanceid`).
- [ ] **Step 4: Run** `injector/build/Debug/tests/Debug/booster-tests-ipc.exe "EvaluateTradeOffer:*" "InterpretAcceptResponse:*" "PickSteamSession:*" "ParseTradesAcceptArgs:*"`. Expected: PASS.
- [ ] **Step 5: Write the failing op tests** (`trades_accept_op_test.cpp`, по образцу `net_fetch_op_test.cpp`: `FakeCdpDriver` + `FakeHttpClient`, `WaitForEval`).
  - `"trades_accept: accepts a valid gift offer"`:
    - в `cookies_to_return` — `steamLoginSecure` и `sessionid` для `steamcommunity.com`;
    - `SetResponse` на `https://api.steampowered.com/IEconService/GetTradeOffer/v1/?access_token=<jwt>&tradeofferid=777&get_descriptions=1` и на `https://steamcommunity.com/tradeoffer/777/accept`;
    - reply через `window["sb_secret_resolver"](42,` содержит `"status":"accepted"`;
    - `LastPostBody()` содержит `sessionid=…&serverid=1&tradeofferid=777&partner=76561197960265851&captcha=`;
    - `LastPostHeaders()` содержит `Referer: https://steamcommunity.com/tradeoffer/777/` и `Cookie` с обоими cookie.
  - `"trades_accept: skipped offer never POSTs"` — `items_to_give` непуст → reply `skipped:gives_items`, `CallCount(accept url) == 0`.
  - `"trades_accept: no session"` — пустые cookie → `failed:no_session`, ни одного HTTP-вызова.
  - `"trades_accept: other plugin is refused"` — `plugin_id = "booster-skins"` → `{ok:false}` с `trades_accept: plugin not allowed`, ни одного HTTP-вызова.
  - `"trades_accept: reply never contains cookie values"` — expression reply не содержит значений cookie и jwt.
  - `"trades_accept: second concurrent call is busy"` — WorkerSlot с лимитом 1 → `failed:busy`.
- [ ] **Step 6: Run** `booster-tests-ipc.exe "trades_accept:*"`. Expected: FAIL.
- [ ] **Step 7: Implement** `ops/trades_accept_op.*` и capability wiring по списку Files.
  - Структура как в `net_fetch_op.cpp`: снимок `resolver`/`pid` на IO-потоке, `EmitNetError`-подобные ошибки из отдельного потока, worker через `WorkerSlot` (лимит 1, namespace-scope счётчик, как в `host_friends_op.cpp`).
  - Проверка плагина: `plugin_id == "booster-checkout"`.
  - GET: таймаут 8 с, `RequestOpts{.follow_redirects=false}`.
  - POST: таймаут 8 с, `Content-Type: application/x-www-form-urlencoded; charset=UTF-8`, `Origin: https://steamcommunity.com`.
  - В `spdlog` только `[Trades] <id> <status> <reason>`.
  - Регистрация: `router.Register("trades_accept", MakeTradesAcceptHandler(resolve_driver, get_resolver_name, resolve_trades_http), sb::ipc::OpCap::Trades)`, где `resolve_trades_http` — именованный resolver на свой `CprHttpClient`.
- [ ] **Step 8: Run** `booster-tests-ipc.exe "trades_accept:*"` и `ctest --test-dir injector/build/Debug -C Debug -R op-cap-wiring --output-on-failure`, затем `just test-injector`. Expected: всё PASS.
- [ ] **Step 9: Commit** `feat(trades): trades_accept op that accepts a verified gift trade offer`.

### Task 5: Injector — мост `getTradeAutoAccept` / `setTradeAutoAccept`

**Files:**
- Create: `injector/src/ipc/ops/host_trade_auto_accept_op.h/.cpp`
- Modify (секрет `tradeAutoAccept`, повторить каждое место `topupOpen`):
  - `router.h` (`SetTradeAutoAcceptName` / `trade_auto_accept_name()` + поле), `router.cpp`;
  - `injection/injector.cpp:50,81`, `injection/injector.h:159,278`;
  - `injection/injector/attach.cpp:110`, `bundles.cpp:254`;
  - `bundles_helpers.h:65-68`, `bundles_helpers.cpp:100-101` (`sec["tradeAutoAccept"]`).
- Modify: `injector/resources/checkout_host_bridge.js.in` — два метода в замороженном `SteamBooster`
- Modify: `injector/src/core/app.cpp` — регистрация обоих op с `OpCap::None` рядом с `host.openTopup`
- Modify: CMake (src и tests), `tests/unit/injection/injector/bundles_test.cpp` (по образцу теста `topupOpen` в стр. 934-967)
- Create: `docs/frontend-trade-auto-accept.md` (разделы как в `docs/frontend-open-topup.md`: Сигнатура / Ошибки / Пример / Нюансы)
- Test: `injector/tests/unit/ipc/host_trade_auto_accept_op_test.cpp`

**Interfaces:**
- Consumes: `HandleHostMainCollect(driver, sender, main, fn_name, args, label)` из `ipc/handlers/host_main_collect.h`; `MainSessionIdFn` (`host_activate_key_op.h:13`).
- Produces: `OpHandler MakeHostTradeAutoAcceptHandler(DriverResolver, MainSessionIdFn, std::function<std::string()> get_fn_name, bool is_set);`
  - `host.getTradeAutoAccept` (`is_set=false`, args `{}`) вызывает делегат с `{op:'get'}`.
  - `host.setTradeAutoAccept` (`is_set=true`, args `{enabled: bool}`) вызывает делегат с `{op:'set', enabled}`.
  - Нe-bool `enabled` → reject `bad-args`.
  - Результат — `{enabled:boolean}` из делегата.
- Мост: `getTradeAutoAccept()` → `callNative('host.getTradeAutoAccept', {}).then(r => r && r.enabled === true)`; `setTradeAutoAccept(enabled)` → при `typeof enabled !== 'boolean'` `Promise.reject(new Error('bad-args'))`, иначе `callNative('host.setTradeAutoAccept', {enabled}).then(r => r && r.enabled === true)`.

- [ ] **Step 1: Write the failing tests** (`"MakeHostTradeAutoAcceptHandler: …"`, сценарий как в `host_friends_op` тестах):
  - get → `RuntimeEvaluateValue` на Main содержит `({"op":"get"})`, reply `window.__sb_resolve(5, {"ok":true,"result":{"enabled":true}})`;
  - set с `enabled:"yes"` → `bad-args`, без eval;
  - пустое имя секрета → `{ok:false}`;
  - отправитель не на checkout-хосте → `{ok:false}`;
  - bundles_test: `_sec.tradeAutoAccept` присутствует.
- [ ] **Step 2: Run** `booster-tests-ipc.exe "MakeHostTradeAutoAcceptHandler:*"`. Expected: FAIL.
- [ ] **Step 3: Implement** по списку Files.
- [ ] **Step 4: Run** фильтр и `just test-injector`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(host): get/set trade auto-accept from steambalance.cc`.

### Task 6: Framework — capability `trades` и `sb.trades.accept`

**Files:**
- Create: `booster-framework/src/api/trades.ts` (по образцу `src/api/net.ts`)
- Modify: `src/api/api-types.ts` — `Capability.Trades = 'trades'`, `TradesApi`, поле `readonly trades: TradesApi` в `SbApi` с комментарием «Gated by Capability.Trades»
- Modify: `src/plugins/bootstrap.ts:256-266`, `src/plugins/capability-gating.ts:12,40`, `src/index.ts:173,193-208` (framework-level `trades`), `src/testing/plugin-meta.ts:7-9`
- Modify: `docs/capabilities.md` (строка таблицы и раздел), `docs/plugin-contract.md`
- Test: `tests/trades-api.test.ts`, дополнить `tests/plugins-capability-gating.test.ts`, `tests/plugin-meta.test.ts`

**Interfaces:**
- Produces:
  - `interface TradeExpected { appid: number; market_hash_name: string; assetid: string }`
  - `interface TradeAcceptResult { status: 'accepted'|'skipped'|'failed'; reason?: string; needs_confirmation?: boolean }`
  - `interface TradesApi { accept(tradeofferid: string, expected: TradeExpected): Promise<TradeAcceptResult> }`
  - `makeTradesApi(bridge: Bridge): TradesApi` — вызывает `bridge.call<TradeAcceptResult>('trades_accept', { tradeofferid, expected })`.

- [ ] **Step 1: Write the failing tests:**
  - `trades-api.test.ts` — `fakeBridge` из `net-api.test.ts`: op `'trades_accept'`, args ровно `{tradeofferid:'777', expected:{appid:730, market_hash_name:'X', assetid:'1'}}`, результат возвращается как есть;
  - gating — без `trades` поле `undefined`;
  - `KNOWN_CAPS` содержит `'trades'`.
- [ ] **Step 2: Run** `bun test tests/trades-api.test.ts tests/plugins-capability-gating.test.ts tests/plugin-meta.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** по списку Files.
- [ ] **Step 4: Run** `bun test` (весь пакет). Expected: PASS.
- [ ] **Step 5: Commit** `feat(trades): trades capability and sb.trades.accept`.

### Task 7: Framework — делегат `tradeAutoAccept`

**Files:**
- Create: `booster-framework/src/trade-auto-accept.ts` (клон `src/external-topup.ts`)
- Modify: `src/sec.ts` (поле `tradeAutoAccept?: string`, чтение/удаление как `topupOpen`), `src/index.ts` (регистрация делегата как в 295-303)
- Test: `tests/trade-auto-accept.test.ts`, дополнить `tests/sec.test.ts`

**Interfaces:**
- Produces: `makeTradeAutoAccept(api: SbApi): (req: unknown) => Promise<{enabled: boolean}>` — контракт делегата и топики шины из «Общих контрактов». Неверный `req` → reject `Error('trade-auto-accept: bad-args')`; нет ответа за 10 с → reject `Error('trade-auto-accept: timeout')`; `ok:false` → reject с `error` из ответа (`bad-args` пропускается, остальное → `failed`).

- [ ] **Step 1: Write the failing tests** с `makeBus()` из `external-topup.test.ts`:
  - get публикует `{reqId, op:'get'}` и резолвится `{enabled:true}` по ответу с тем же `reqId`;
  - ответ с чужим `reqId` игнорируется;
  - `{op:'set', enabled:'x'}` → reject `bad-args` без публикации;
  - таймаут (fake timers) → reject `timeout`;
  - `sec.test.ts`: `tradeAutoAccept` читается и удаляется.
- [ ] **Step 2: Run** `bun test tests/trade-auto-accept.test.ts tests/sec.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(checkout-host): trade auto-accept delegate for the steambalance.cc bridge`.

### Task 8: booster-checkout — настройка, обработчик делегата и переключатель в меню

**Files:**
- Create: `packages/booster-checkout/src/main/trade-auto-accept.ts`
- Modify: `src/plugin-meta.ts` и `src/index.ts:19-26` — capability `trades`
- Modify: `src/main/install.ts` — вызвать `installTradeAutoAccept` рядом с `installExternalTopup` (~237); в `sendInitCore` (~581) добавить `tradeAutoAccept: boolean`; в `popup.on('message')` (~409) ветка `kind: 'set-trade-auto-accept'`
- Modify: `popup-svelte/lib/bridge.ts` — `postSetTradeAutoAccept(enabled: boolean)`; в `handleIncoming` поле `tradeAutoAccept` из `init` и новый kind `'trade-auto-accept'` `{enabled}` (Main рассылает его после каждого изменения, в том числе с сайта)
- Modify: `popup-svelte/lib/state.svelte.ts` — `ui.tradeAutoAccept: boolean`
- Modify: `popup-svelte/components/MenuDropdown.svelte` — props `tradeAutoAccept: boolean`, `onToggleTradeAutoAccept: () => void`; строка-переключатель (кнопка `role="menuitemcheckbox"`, `aria-checked`), в стиле существующих строк; если подпись не помещается в 140 px — расширить меню, без переноса
- Modify: `popup-svelte/App.svelte:259-270`
- Modify: `strings/ru.json` (`checkout.menu.trade_auto_accept: "АВТОПРИНЯТИЕ ТРЕЙДА"`) → `bun run gen-strings`
- Test: `tests/trade-auto-accept.test.ts`, `popup-svelte/__tests__/MenuDropdown.test.ts` (новый или дополнить существующий)

**Interfaces:**
- Produces:
  - `readTradeAutoAccept(configs: ConfigsApi): Promise<boolean>`;
  - `writeTradeAutoAccept(configs: ConfigsApi, enabled: boolean, now: () => Date): Promise<void>`;
  - `installTradeAutoAccept(sb: Pick<SbApi,'bus'>, configs: ConfigsApi, onChange: (enabled: boolean) => void): () => void` — обрабатывает топик запроса делегата, отвечает в топик результата.

- [ ] **Step 1: Write the failing tests:**
  - отсутствующий конфиг → `false`;
  - write пишет `{enabled:true, changed_at:<ISO>}`;
  - запрос `{reqId:'r', op:'set', enabled:true}` → запись + ответ `{reqId:'r', ok:true, enabled:true}` + вызов `onChange(true)`;
  - `op:'get'` → `{ok:true, enabled:false}`;
  - сообщение без `reqId` → игнорируется;
  - `configs.write` reject → `{ok:false, error:'failed'}`;
  - MenuDropdown: при `tradeAutoAccept=true` у строки `aria-checked="true"`, клик вызывает `onToggleTradeAutoAccept`.
- [ ] **Step 2: Run** `bun test tests/trade-auto-accept.test.ts popup-svelte/__tests__/MenuDropdown.test.ts` (из `packages/booster-checkout`). Expected: FAIL.
- [ ] **Step 3: Implement** по списку Files.
- [ ] **Step 4: Run** `bun test` и `bun run build` в пакете. Expected: PASS, сборка без ошибок.
- [ ] **Step 5: Commit** `feat(checkout): trade auto-accept setting with a menu toggle and site bridge`.

### Task 9: booster-checkout — опрос скиновых заказов и принятие

**Files:**
- Create: `packages/booster-checkout/src/main/trade-poller.ts`
- Create: `packages/booster-checkout/src/main/skin-orders-store.ts`
- Modify: `src/urls.ts` — `ordersApi: \`${FRONT_ORIGIN}/api/orders\``
- Modify: `src/main/install.ts:151` — колбэк `wireSkinsOrders` дополнительно пишет uid в `skin_orders`; после `lifecycle.ready()` запустить поллер, если `sb.trades` определён; остановку добавить в `cleanups`
- Test: `tests/trade-poller.test.ts`, `tests/skin-orders-store.test.ts`

**Interfaces:**
- Consumes: `sb.trades.accept` (Task 6), `readTradeAutoAccept` (Task 8), контракт бэкенда (Task 2–3).
- Produces:
  - `skin-orders-store.ts`: `addSkinOrder(list, uid, nowMs): SkinOrder[]` (дедуп, ≤ 20, FIFO); `pruneSkinOrders(list, nowMs): SkinOrder[]` (старше 2 ч — удаляются); `sanitizeSkinOrders(raw: unknown): SkinOrder[]`.
  - `trade-poller.ts`: `createTradePoller(deps: TradePollerDeps): { tick(): Promise<void>; start(intervalMs?: number): () => void }`, где `TradePollerDeps = { net: NetApi; trades: TradesApi; configs: ConfigsApi; log: LogApi; now: () => number; isEnabled: () => Promise<boolean> }`. Интервал по умолчанию 20 000 мс.
- Алгоритм `tick()`:
  1. Прочитать `skin_orders`, pruned записать обратно.
  2. Если список пуст или `isEnabled()` = false — выход.
  3. Сделать `GET ordersApi?uid[]=…` через `buildOrdersUrl`, взять uid реальных заказов из `data` (массив `{uid}`).
  4. Для каждого заказа сделать `GET ordersApi/{uid}`. Если `trade.status === 'waiting_buyer'`, `tradeofferid` есть, `auto_accept === true` и id нет в `trade_accept_done`, вызвать `trades.accept(tradeofferid, {appid, market_hash_name, assetid})`.
  5. При `accepted` или `skipped`: добавить id в `trade_accept_done` (записать до отчёта) и отправить `POST ordersApi/{uid}/trade-result`.
  6. При `failed`: счётчик в памяти по id; после 3 неудач — в done, с отчётом `failed`.
  7. При `trade.status === 'error'`: удалить запись из `skin_orders`.
  
  Ошибки сети и отчёта — `log.warn`, тик не падает. Тики не перекрываются: если предыдущий тик ещё идёт, новый пропускается.

- [ ] **Step 1: Write the failing tests.** Фейки `net`, `trades`, `configs` по образцу `tests/keys-order.test.ts`:
  - «accepts waiting_buyer offer once» — два тика → `trades.accept` вызван один раз с `('777', {appid:730, market_hash_name:'X', assetid:'1'})`, отчёт отправлен с `{tradeofferid:'777', result:'accepted'}`;
  - «setting off skips accept» — `isEnabled` → false, ни одного запроса;
  - «auto_accept false skips» — accept не вызывается;
  - «done list survives restart» — новый поллер на том же `configs` с `trade_accept_done:['777']` → accept не вызывается;
  - «gives up after 3 failures» — `failed` трижды → четвёртого вызова нет, отчёт `failed` один;
  - «report failure does not retry accept» — POST отчёта бросает → id всё равно в done;
  - «prunes orders older than 2h»;
  - «no trades api → poller disabled» — `install`-хелпер `shouldStartTradePoller(sb)` → false, если `sb.trades` undefined;
  - «overlapping tick is skipped».
- [ ] **Step 2: Run** `bun test tests/trade-poller.test.ts tests/skin-orders-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test` и `bun run build` в пакете; `bun run test` в корне booster-plugins. Expected: PASS.
- [ ] **Step 5: Commit** `feat(checkout): auto-accept skin trade offers for paid orders`.

### Task 10: sb_front — галочка в окне подтверждения

**Files** (worktree `/Users/ank/Projects/cybermid/sb_front-trade-auto-accept`):
- Modify: `src/types/global.d.ts:54` — `getTradeAutoAccept?: () => Promise<boolean>; setTradeAutoAccept?: (enabled: boolean) => Promise<boolean>;`
- Create: `src/lib/booster/tradeAutoAccept.ts` — `getTradeAutoAccept(): Promise<boolean | null>` (null — метода нет, ошибка или таймаут 5 000 мс, как у `getBoosterAccount`); `saveTradeAutoAccept(enabled: boolean): Promise<void>` (ошибки глотает)
- Modify: `src/types/props.d.ts:931-944` — `PurchaseWindowProps` + `extraBody?: Record<string, unknown>; onSubmit?: () => void;`
- Modify: `src/hooks/usePurchaseOrder.ts:122` — `createOrder(account: string, extraBody: Record<string, unknown> = {})`, тело запроса `{ ...extraBody, checkout_id, paymentId, price_rub, ...account }`
- Modify: `src/components/Purchase/PurchaseWindow.tsx` — в `handleSubmit` вызвать `onSubmit?.()`, затем `createOrder(account.trim(), extraBody)`
- Modify: `src/components/Purchase/SkinPurchaseModal.tsx`, `src/styles/modules/purchase/SkinPurchaseModal.module.scss` (переиспользовать `.agreement`/`.checkbox`)
- Test: `src/components/Purchase/__tests__/SkinPurchaseModal.test.tsx`, `CheckoutPage.test.tsx` (все `getByRole('checkbox')` / `findByRole('checkbox')` → `{ name: /условия покупки/ }`), новый `src/lib/booster/__tests__/tradeAutoAccept.test.ts`

**Тексты:**
- галочка: «Автоматически принимать трейд оффер от SteamBalance»;
- пункт списка при включённой галочке: «SteamBooster примет предложение обмена автоматически.»; при выключенной — без изменений;
- конец текста согласия при включённой галочке: «…и понимаю, что обмен в Steam примет SteamBooster, а если не получится — его нужно принять вручную.»

**Поведение:**
- Галочка показывается только если `getTradeAutoAccept()` вернул не `null`, начальное значение — это значение.
- `extraBody = { auto_accept_trade: value }`.
- `onSubmit = () => void saveTradeAutoAccept(value)` — так галочка запоминает выбор.

- [ ] **Step 1: Write the failing tests:**
  - «no bridge method → no checkbox» — нет `window.SteamBooster.getTradeAutoAccept` → в модалке один чекбокс;
  - «checkbox defaults from bridge» — мост вернул `true` → галочка отмечена, текст пункта изменён;
  - «submit sends flag and remembers» — снять галочку, оплатить → body содержит `auto_accept_trade: false`, `setTradeAutoAccept` вызван с `false`;
  - «bridge timeout hides checkbox» — fake timers, 5 000 мс;
  - CheckoutPage: тело заказа скина содержит `auto_accept_trade` только когда мост есть; заказ ключа не содержит.
- [ ] **Step 2: Run** `bun run test:run src/components/Purchase src/lib/booster`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun run test:run`, `bun run typecheck`, `bun run lint`. Expected: всё PASS.
- [ ] **Step 5: Commit** `feat(checkout): auto-accept trade offer checkbox in the skin purchase window (BSTR-6)`.

### Task 11: e2e на bali-win (вместе с пользователем)

**Files:** —

Нужны пользователь, тестовый стенд бэкенда с задеплоенной веткой и окном для скинов (`CHECKOUT_BOOSTER_SERVICES=skins`, `CHECKOUT_TRADE_AUTO_ACCEPT=true`) и dev booster (`just dev` в booster-injector). Перед шагом 1 остановиться и согласовать с пользователем стенд и покупку.

- [ ] **Step 1:** Купить дешёвый скин из dev booster, галочка включена. Ожидание: в течение ~2 мин после появления `tradeofferid` оффер принят, в логе booster `[Trades] <id> accepted`, в `salespanel_trade_accepts` строка `accepted`, заказ дошёл до SUCCESS.
- [ ] **Step 2:** Выключить переключатель в меню, купить ещё один. Ожидание: оффер не принят, в «Мои заказы» — «примите обмен».
- [ ] **Step 3:** Результаты записать комментарием в BSTR-6, задачу перевести в `in_review`.
