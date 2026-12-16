// AUTO-GENERATED from strings/ru.json — DO NOT EDIT.
// Contents: skins.* and general.* subsets only.

import type { BaseTranslation } from 'typesafe-i18n';

const ru = {
  skins: {
    badge_text: 'от {price:number} ₽',
    badge_title: '{count:number} лотов',
    buy: 'Купить',
    cannot_buy: 'Не удалось купить: {message:string}',
    float_label: 'Float {value:string}',
    item_unavailable: 'Этот предмет уже недоступен',
    login_required: 'Войдите в Steam, чтобы купить скин',
    offers_count: '{count:number} лотов',
    offers_min_price: 'от {price:number} ₽',
    offers_title: 'Скины от SteamBooster',
    order_failed: 'Не удалось создать заказ. Попробуйте позже',
    order_pending: 'Заказ уже создаётся, подождите',
    orders_heading_prefix: 'Скины от SteamBooster по цене',
    orders_heading_suffix: 'и выше:',
    orders_or_more: '{price:string} или выше',
    pattern_label: 'Паттерн {seed:number}',
    payment_unavailable: 'Оплата временно недоступна',
    payment_window_taskbar: 'Оплата · SteamBooster',
    payment_window_title: 'Оплата скина',
    phase_label: 'Фаза',
    price_changed: 'Цена изменилась: {old:number} → {new:number} ₽. Нажмите «Купить» ещё раз',
    rate_limited: 'Слишком частые запросы, попробуйте через минуту',
    service_unavailable: 'Скины временно недоступны',
    show_more: 'Показать ещё',
    stickers_more: '+{count:number}',
    temporarily_unavailable: 'Покупка временно недоступна, попробуйте позже',
    timeout: 'Не удалось подтвердить заказ. Проверьте заказы, не оплачивайте повторно сразу',
    trade_settings_taskbar: 'Steam · Обмены',
    trade_settings_title: 'Настройки обменов',
    trade_url_missing: 'Включите обмены в Steam и попробуйте снова',
    window_open_failed: 'Не удалось открыть окно оплаты. Проверьте заказы',
  },
  general: {
    product_display_name: 'SteamBooster',
  },
} as const satisfies BaseTranslation;

export default ru;
export type SkinsTranslation = typeof ru;
