# @booster-plugins/booster-skins

Улучшения Steam Community Market: бейдж минимальной цены в результатах
поиска и блок предложений SteamBooster на странице предмета. Запускается
в Web-контексте встроенного браузера на `steamcommunity.com`.

## Назначение

- **Поиск** (`/market/search`) — на строках, где Steam уже отрендерил
  точное имя предмета, дорисовывается бейдж минимальной цены SBP. Строки
  без однозначного имени не трогаются; клик по бейджу идёт по нативной
  ссылке строки.
- **Страница предмета** — под нативной панелью покупки появляется блок
  лотов SBP с float и ценой. Кнопка «Купить» отправляет заказ в SBP и
  открывает окно оплаты.
- Страница рынка остаётся открытой; плагин не уводит пользователя с
  `steamcommunity.com`.

## Контексты: Web + Main

Плагин объявляет `contextKinds: ['web', 'main']`.

- **Web** делает всю работу с DOM Marketplace: чтение SSR-имён, бейджи,
  блок лотов, запросы к backend'у через `sb.net`.
- **Main companion** нужен потому, что `sb.ui.openExternalWindow` и
  `sb.steam` работают через BroadcastChannel/relay и недоступны на
  `steamcommunity.com`. Web-страница публикует команды в свои
  `booster-skins.*` bus-топики, а Main открывает/переиспользует окно
  оплаты, открывает фиксированную страницу trade-настроек и отвечает на
  `whoami`. Никакой работы с DOM рынка и API в Main нет.

## Поверхность фреймворка

| Поле в `PluginManifest` | Значение |
|-------------------------|----------|
| `id` | `booster-skins` |
| `apiVersion` | `1` |
| `contextKinds` | `['web', 'main']` |
| `urlPatterns` | `^https://steamcommunity\.com(/.*)?$` (whole-site gate) |
| `capabilities` | `Ui, Steam, Configs, Pages, Net, Bus` |
| `allowedHosts` | `[FRONT_HOST]` |

`Auth` не запрашивается: JWT и платёжная сессия остаются на стороне
frontend/backend SBP, плагин только открывает выданный URL.

Источник истины — [`src/plugin-meta.ts`](./src/plugin-meta.ts) и
[`src/index.ts`](./src/index.ts).

## Инварианты

- **Без polling'а.** Плагин не опрашивает backend по таймеру: запросы
  идут при открытии страницы, по явному действию пользователя (нажатие
  «Купить») и по мутациям DOM Steam, которые показывают новые строки; без
  фоновых циклов и повторных POST.
- **Без card-метода.** Оплата инициируется только через SBP; карточных
  форм и реквизитов в плагине нет.
- **Без auto-retry.** POST заказа не повторяется автоматически — иначе
  возможен дубль покупки. Ошибка показывается пользователю, повтор — его
  явное действие.
- **Trade URL берётся из Steam** и передаётся в запросе как `account`;
  backend его не сохраняет. Сам токен кэшируется локально в `sb.configs`
  под ключом `trade_urls` (по SteamID64), чтобы не перечитывать
  privacy-страницу при каждой покупке.
- **Без резервирования и без обещаний возврата** в копирайте: блок
  показывает лоты и цену, а не гарантии.

## Сборка и тесты

```pwsh
cd packages/booster-skins

bun install
bun run build                   # dev build (external sourcemap)
$env:SB_PRODUCTION='1'; bun run build   # production (minified, no sourcemap)
bun test                        # все тесты пакета
bun test tests/prod-build-flags.test.ts
```

Из корня монорепо (Bun 1.3.x):

```pwsh
bun run --cwd packages/booster-skins build
bun --cwd packages/booster-skins test
```

`build.ts` собирает IIFE-бандл `out/booster-skins-<version>.js` +
`out/booster-skins-<version>.meta.json`. Версия читается из
`package.json::version`. Два scoped-стиля (`skins-badge.css`,
`skins-offers.css`) инлайнятся build-time define'ами
`__SB_SKINS_BADGE_CSS__` / `__SB_SKINS_OFFERS_CSS__` и в production
минифицируются через [`tools/load-css.ts`](../../tools/load-css.ts).

## Документация по используемым API

- [Plugin contract](../../../booster-framework/docs/plugin-contract.md)
- [Capabilities](../../../booster-framework/docs/capabilities.md)
- [Pages API](../../../booster-framework/docs/pages-api.md)
- [Net API](../../../booster-framework/docs/net-api.md)
- [Bus API](../../../booster-framework/docs/bus-api.md)
- [UI API](../../../booster-framework/docs/ui-api.md)
- [Steam API](../../../booster-framework/docs/steam-api.md)

## Релизы

См. [`../../docs/release-process.md`](../../docs/release-process.md).
Tag — `booster-skins-v<X.Y.Z>`.

## License

MIT.
