# Кнопка «Новогодний ивент» в супернаве (booster-viral) — дизайн

## Зачем
Промо новогоднего ивента: заметная кнопка в верхнем меню Steam-клиента
(«Магазин / Библиотека / Сообщество / <ник>»), ведущая на страницу ивента
на фронте. Образец — скриншот с кнопкой «НОВОГОДНИЙ ИВЕНТ» со снежной шапкой.

## Цели
- Кнопка «НОВОГОДНИЙ ИВЕНТ» сразу после вкладки профиля (`after-profile`).
- Клик открывает `${FRONT_ORIGIN}/booster/viral`:
  - прод-сборка → `https://steambalance.cc/booster/viral`;
  - тестовая сборка с `--front-url https://sbb.cybermid.dev` →
    `https://sbb.cybermid.dev/booster/viral`.
- Снег анимирован: снежинки непрерывно падают сверху вниз внутри кнопки,
  сверху — статичная «снежная шапка».

## Не цели
- Изменения во фреймворке (новые variant'ы, API) — не нужны.
- Таймер/автовыключение ивента по дате — нет; выключение = убрать плагин
  из манифеста или флаг в `index.ts`.

## Анти-цели
- Кнопка не должна выделяться плашкой/рамкой — только снег.
- Снег не должен грузить CPU/GPU заметно (только CSS-анимация, без JS-циклов).
- Кнопка не должна ломать вёрстку супернава (та же высота 24px, что у
  существующей supernav-кнопки).

## Подходы (обсуждено)
1. **Новый плагин `booster-viral`** — выбран пользователем. Чистое
   разделение, ивент легко выключить целиком.
2. Внутри `booster-rateaccount` вместо выключенной «Оцени аккаунт» —
   отклонён: название плагина перестанет соответствовать содержимому.

Снег: стили подключает сам плагин (свой `<style>` в Main-документе, как
`booster-addfunds` делает со своими компонентами), фреймворк не трогаем —
релизится только плагин. *(моё решение)*

## Как устроено
- `packages/booster-viral/` — копия структуры `booster-rateaccount`
  (`build.ts`, `src/index.ts`, `src/main/install.ts`, `src/urls.ts`,
  `src/plugin-meta.ts`, `src/i18n.ts`, `strings/ru.json`, `tests/`).
- `urls.ts`: тот же механизм `FRONT_ORIGIN` (`__SB_FRONT_ORIGIN__` define /
  `SB_FRONT_URL` env / прод-дефолт), `VIRAL_EVENT_URL = ${FRONT_ORIGIN}/booster/viral`.
- Manifest: `contextKinds: [Main]`, `capabilities: [Ui, Steam]`.
- `install.ts`: `addSuperNavButton({ id: 'button', variant: 'default',
  placement: 'after-profile', onClick: openUrl(VIRAL_EVENT_URL) })`
  + инъекция стиля, нацеленного на `#booster-viral__button`; teardown
  снимает и кнопку, и `<style>`.
- Вид (уточнено пользователем 2026-12-14): **без фона и обводки, максимально
  нативно** для супернава — `native-look.ts` копирует computed-стили соседней
  неактивной вкладки (шрифт, размер, цвет, отступы, высота, box-sizing) инлайном;
  `snow-styles.ts` снимает плашку фреймворка и добавляет только падающий снег
  (`::after`, слои `radial-gradient`, маска: снежинки появляются сверху и тают
  книзу), `prefers-reduced-motion` → без анимации.
- Строки: `strings/ru.json` (`viral.supernav.button_label`), регистрация
  в `scripts/gen-strings.ts`.
- Обвязка: root `package.json` test-скрипт, `.github/workflows/test.yml`,
  `release.yml` (тег `booster-viral-v*`), `booster-injector/justfile`
  (build-ts, test, clean), CLAUDE.md. Инжектор подхватывает плагин
  автоматически через discover-plugins.

## Оставлено исполнителю
Точные цвета/размеры снежинок и скорость — подобрать по месту в клиенте.
