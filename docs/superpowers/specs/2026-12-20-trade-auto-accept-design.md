# Автопринятие трейда от SteamBalance (BSTR-6) — дизайн

Затрагивает пять репозиториев: booster-injector, booster-framework,
booster-plugins (bali-win), sb_back_laravel, sb_front (macbook).

## Зачем
Скины, купленные через booster, приходят от SalesPanel трейд-оффером.
Сейчас пользователь должен сам открыть Steam и принять обмен (на это у него
около 10 минут). Хотим, чтобы booster принимал такой обмен сам — по
согласию пользователя: галочка «Автоматически принимать трейд оффер от
SteamBalance» в окне подтверждения покупки и переключатель «Автопринятие
трейда» в настройках booster, который можно выключить в любой момент.

## Цели
- Галочка в окне подтверждения покупки скина (sb_front, `/checkout/[id]`
  внутри Steam). Галочка **запоминает выбор**: её значение по умолчанию —
  текущая настройка, а изменение галочки меняет саму настройку.
- Переключатель «Автопринятие трейда» в меню booster (popup
  booster-checkout). Одна настройка на установку booster, хранится
  локально.
- booster сам принимает входящий оффер по заказу скина, если настройка
  включена, флаг заказа включён и оффер прошёл проверки (ниже).
- Бэкенд фиксирует согласие в заказе и получает отчёт о результате
  принятия (аудит).

## Не цели
- Авторизация booster на бэкенде, серверные настройки пользователя,
  миграции таблицы `users` — не делаем (решено: схема без авторизации).
- Автопринятие для заказов, оформленных в обычном браузере без booster.
- Автопринятие для прямых заказов скинов без окна подтверждения (когда окно
  для скинов выключено конфигом): у них нет галочки-согласия, флаг заказа
  `false`. Окно — целевой путь для всех, прямой путь уходит вместе с его
  раскаткой. *(решение при дизайне; пересмотреть, если раскатка
  окна откладывается)*
- Офферы, где пользователь что-то отдаёт; мобильные подтверждения Steam
  Guard; контр-офферы.
- Ускорение опроса SalesPanel (сейчас раз в минуту) — отдельная задача.
- Синхронизация настройки между компьютерами.
- Push через Centrifugo — v1 работает опросом.

## Анти-цели (провал, даже если «работает»)
- booster принял оффер, в котором пользователь что-то отдаёт, или оффер,
  не относящийся к заказу SB.
- Cookie / JWT сессии Steam попали в JS, в логи или в сеть куда-либо,
  кроме `steamcommunity.com` / `api.steampowered.com`.
- Обмен принят без явного согласия (галочка или переключатель).
- Выключенная настройка не остановила принятие уже оплаченного заказа.

## Ограничения и факты
- SalesPanel — P2P: офферы шлют аккаунты продавцов, а не наш бот.
  «Оффер от нашего бота» проверить нельзя — сверяем `tradeofferid` и
  состав предметов.
- `tradeofferid` бэкенд узнаёт опросом истории SalesPanel раз в минуту
  (`SalespanelCheckPayments`) и отдаёт в `GET /api/orders/{uid}` →
  `data.trade.{status, tradeofferid}` (sb_back_laravel origin/main,
  `OrderController::view`).
- Окно подтверждения (SBB-2, sb_back_laravel origin/main): чекаут создаёт
  booster (`POST /api/checkout` с `x-booster`, `x-booster-uuid`);
  `CheckoutService::orderInput` переносит эти заголовки на заказ, поэтому
  у заказа из окна есть `orders_booster.setup_uuid`. Старый booster
  получает в ответ на заказ `uid` = id окна; `GET /api/orders?uid[]=` по
  id окна находит заказы, оплаченные из него (`checkout_orders`).
- PoC 2026-12-20 на bali-win (Steam запущен с `-cef-enable-debugging`):
  - `Storage.getCookies` (браузерный CDP) сразу после старта Steam отдаёт
    `steamLoginSecure` (httpOnly) и `sessionid` для `steamcommunity.com`,
    без открытой страницы community.
  - JWT из `steamLoginSecure` (aud `client`,`web`, живёт ~сутки, Steam
    обновляет сам) работает как `access_token` для
    `api.steampowered.com/IEconService/GetTradeOffers|GetTradeOffer` (200).
  - `POST steamcommunity.com/tradeoffer/1/accept` с этими cookie → 500
    `strError … (42)` (оффера нет), без cookie → 403. Т. е. запрос
    аутентифицируется. Реальное принятие проверяется на e2e.
- Путь заказа скина: booster-skins по-прежнему шлёт обычный
  `POST /api/services/skins` через `net.fetch` (injector добавляет
  `x-booster-uuid`). Если на бэкенде скины включены в окно
  (`CHECKOUT_BOOSTER_SERVICES`, а при непустых `CHECKOUT_BOOSTER_LOGINS` /
  `_HOSTS` — только для них), бэкенд вместо оплаты отдаёт `uid` = id окна
  и `redirectUrl` на `/checkout/{id}`; booster-skins менять не нужно. Иначе
  заказ создаётся напрямую, без окна.
- Один заказ скина = один лот SalesPanel = один предмет (`assetid`) = один
  оффер. `orders.params` заказа содержат `appid`, `market_hash_name`,
  `assetid` из лота SalesPanel; лоты booster ищет по `market_hash_name`
  страницы ТП Steam, т. е. имя — стимовское.
- `sb.net.fetch` не пропускает cookie — принимать можно только нативно.
- В фреймворке нет API уведомлений (toast) для плагинов.
- Коммиты в booster-репы — от `jack1one <jack1one@steambalance.cc>`,
  локально, без push. sb_front и sb_back_laravel — локальные main/master
  отстают от origin (на 392 и 18 коммитов): работать от `origin/*` в
  отдельных worktree, не трогая текущие checkout'ы.

## Подходы
1. **Авторизация booster на бэкенде** (Sanctum через
   `/api/login/steam-booster`, ручка `pending` по steamid из токена,
   серверная настройка). Отклонён: большой объём (auth в booster,
   связь сайтового и бустерного юзеров), а безопасность всё равно держится
   на проверке оффера в клиенте.
2. **Без авторизации: uid заказа + setup_uuid** — **выбран**. booster
   знает uid своих заказов; бэкенд отдаёт данные для автопринятия только
   если `x-booster-uuid` запроса совпадает с `setup_uuid` заказа
   (заголовок ставит injector, плагины его не подделывают). Настройка —
   локальная, менять её чужими руками нельзя.

Как принимать оффер:
- **Нативный op в injector** (cookie читает C++ через CDP, сам делает
  HTTP) — **выбран**: работает в фоне, cookie не попадают в JS.
- Fetch из Web-контекста steamcommunity — отклонён: работает только при
  открытой странице community.
- Скрытое окно на `/tradeoffer/{id}/` — отклонён: видимо/хрупко.

## Дизайн

### Поток
1. Окно подтверждения спрашивает `SteamBooster.getTradeAutoAccept()` →
   ставит галочку. При оплате вызывает
   `SteamBooster.setTradeAutoAccept(значение)` и шлёт
   `auto_accept_trade` в `POST /api/services/skins`.
2. booster-checkout держит список uid скиновых заказов (из шины
   `booster-skins.order.created`) и, пока есть незавершённые, опрашивает
   бэкенд.
3. Когда у заказа `trade.status = waiting_buyer`, есть `tradeofferid` и
   `trade.auto_accept = true`, а локальная настройка включена — плагин
   вызывает нативный `trades_accept` с ожидаемым предметом.
4. Нативный op загружает оффер из Steam, проверяет его и принимает.
5. Плагин отправляет результат в `POST /api/orders/{uid}/trade-result`.

### booster-injector
- Новый op **`trades_accept`** (snake_case, как другие op плагинов), новый `OpCap::Trades` (+ строка
  capability `trades` в `manifest_loader.cpp` / `dev_config.cpp` /
  `plugin_token_registry.cpp`, guard `run_guard_op_cap_wiring.cmake`).
  Разрешён только `plugin_id == "booster-checkout"` (проверка в
  обработчике, по образцу `net_fetch`).
- Аргументы: `tradeofferid` (только цифры), `expected: {appid,
  market_hash_name, assetid}`. Работает в worker-потоке (`WorkerSlot`, по одному
  одновременно), отвечает через секретный resolver.
- Шаги:
  1. `GetCookies()`; берёт `steamLoginSecure` и `sessionid` строго для
     домена `steamcommunity.com`. Нет cookie → `failed:no_session`.
     Отдельная сверка steamid не нужна: `GetTradeOffer` с токеном этой
     сессии видит только офферы её аккаунта, а `is_our_offer == false`
     значит, что аккаунт — получатель.
  2. `GET api.steampowered.com/IEconService/GetTradeOffer/v1/?access_token=<jwt>&tradeofferid=<id>&get_descriptions=1`.
  3. Проверки (любая не прошла → `skipped:<причина>`, ничего не принимаем):
     `trade_offer_state == 2` (Active); `is_our_offer == false`;
     `items_to_give` пуст; `items_to_receive` — ровно 1 предмет; его
     `appid` совпадает с `expected`, и совпадает `market_hash_name` (из
     descriptions, побайтно) **или** `assetid`. Совпадение любого из двух
     достаточно, чтобы расхождение в написании имени не ломало фичу
     молча; безопасность держится на пустом `items_to_give`. При
     `skipped:item_mismatch` в лог пишутся оба имени и оба assetid.
  4. `POST https://steamcommunity.com/tradeoffer/<id>/accept`, form:
     `sessionid, serverid=1, tradeofferid, partner=<steamid64 отправителя из оффера>, captcha=`;
     заголовки `Cookie: steamLoginSecure=…; sessionid=…`,
     `Referer: https://steamcommunity.com/tradeoffer/<id>/`,
     `Origin: https://steamcommunity.com`.
  5. Ответ: `accepted` (+ `needs_mobile_confirmation`, если Steam так
     ответил), либо `failed:<http-код/strError>`.
- URL'ы захардкожены; cookie/JWT не возвращаются, не логируются;
  в лог — только id оффера и итог.
- Мост для сайта: `SteamBooster.getTradeAutoAccept(): Promise<boolean>` и
  `SteamBooster.setTradeAutoAccept(enabled: boolean): Promise<void>` в
  `checkout_host_bridge.js.in` → новые `host.*` op с проверкой origin (по
  образцу `host.openTopup`) → секретный делегат фреймворка → шина →
  booster-checkout. Документ для фронта по образцу
  `docs/frontend-open-topup.md`.
- Unit-тесты на op (фейки `fake_cdp_driver`, `fake_http_client`):
  каждая проверка, отсутствие cookie, чужой плагин, ошибки HTTP.

### booster-framework
- Capability `trades` (`api-types.ts`, `capability-gating.ts`,
  `testing/plugin-meta.ts`), API `sb.trades.accept(tradeofferid,
  expected)` → `tb.call('trades_accept', …)`.
- Поле делегата trade auto-accept в `sec.ts` и обработчик в `index.ts`
  по образцу `external-topup.ts`.
- Документация: `capabilities.md`, новый раздел про trades.

### booster-plugins / booster-checkout
- Манифест: capability `trades`.
- Конфиг `trade_auto_accept`: `{enabled: boolean, changed_at: string}`,
  по умолчанию выключено.
- Меню: новая строка-переключатель «Автопринятие трейда» (вкл/выкл) в
  `MenuDropdown.svelte`; popup ↔ Main через существующий `sb_cmd`.
- Отдельный список скиновых uid (не общий `order_uids`), до 20, из
  `booster-skins.order.created`; запись снимается, когда заказ в
  конечном статусе или старше 2 часов.
- Цикл опроса в Main: раз в 20 с, пока есть активные скиновые uid
  (иначе не работает). `GET /api/orders?uid[]=…` (находит и заказы по
  id окна) → для каждого скинового заказа `GET /api/orders/{uid}`.
- Принятие: условия из «Поток» п. 3; каждый `tradeofferid` — не больше
  одной попытки `accepted`; на `failed` повторы 10 минут через 10, 20, 40 и
  далее 60 с (уведомление `not_accepted` — на третьей неудаче); список
  обработанных id в конфиге (переживает перезапуск).
- Отчёт: `POST /api/orders/{uid}/trade-result {tradeofferid, result,
  reason}`; ошибки отчёта не влияют на принятие.
- Уведомление «Трейд принят автоматически» — в v1 нет (нет API toast);
  пользователь видит статус в «Мои заказы».

### sb_back_laravel (от origin/main)
- `auto_accept_trade` (bool, по умолчанию false) принимается в
  `POST /api/services/skins` (`Skins::validateFields` /
  `CheckoutService::orderInput`) и сохраняется в `orders.params` вместе с
  `auto_accept_trade_at`.
- `GET /api/orders/{uid}`: в блок `trade` добавить `auto_accept`, `appid`,
  `market_hash_name`, `assetid` (из `orders.params`) — только если `x-booster-uuid` запроса совпадает с
  `orders_booster.setup_uuid` заказа; иначе эти поля не отдаются.
- `POST /api/orders/{uid}/trade-result`: та же проверка setup_uuid,
  throttle, идемпотентно; пишет в новую таблицу
  `salespanel_trade_accepts` (`order_id, tradeofferid, result, reason,
  setup_uuid, created_at`) и в лог. Статус заказа не меняет.
- Kill switch: `config('checkout.trade_auto_accept')` (env
  `CHECKOUT_TRADE_AUTO_ACCEPT`, по умолчанию `false`) — при `false`
  `auto_accept` всегда `false`.
- Feature-тесты на все три изменения.

### sb_front (от origin/master; PR позже — в staging)
- Тип моста (`global.d.ts`): `getTradeAutoAccept?`, `setTradeAutoAccept?`.
- `SkinPurchaseModal`: необязательный чекбокс «Автоматически принимать
  трейд оффер от SteamBalance» по образцу чекбокса согласия; показывается
  только если в мосте есть `getTradeAutoAccept` (таймаут 5 с как у
  `getBoosterAccount`, при таймауте — не показываем). При включённой
  галочке тексты «принять обмен вручную» (пункт списка и текст согласия)
  меняются на «booster примет обмен автоматически».
- Отправка: `setTradeAutoAccept(значение)` (ошибку игнорируем) и
  `auto_accept_trade` в body заказа только для `service === 'skins'`.
- Тесты `SkinPurchaseModal.test.tsx`, `CheckoutPage.test.tsx`.

## Безопасность (сводка)
| Угроза | Чем закрыто |
|---|---|
| Принять оффер, где пользователь отдаёт | проверка `items_to_give` в C++ |
| Принять чужой оффер | id от бэкенда + совпадение предмета, проверка в C++ |
| Утечка сессии Steam | cookie/JWT живут только в C++ op, URL захардкожены |
| Чужой плагин вызовет accept | capability + `plugin_id == booster-checkout` |
| Узнать чужую покупку | нужны uid заказа (UUIDv4) и setup_uuid |
| Переключить чужую настройку | настройка локальная |
| Подделать отчёт | отчёт не меняет статус заказа |

## Оставлено исполнителю
- Точные имена файлов/функций, разбиение на коммиты, интервалы backoff.
- Вид строки-переключателя в меню (в стиле существующих строк).
- Тексты, кроме названий галочки и переключателя.

## Проверка
- Unit/feature-тесты в каждом репо.
- e2e на bali-win: dev booster + реальная покупка дешёвого скина с
  включённой галочкой → оффер принят автоматически, отчёт в
  `salespanel_trade_accepts`; повтор с выключенным переключателем →
  оффер не принят.
