// AUTO-GENERATED from strings/ru.json — DO NOT EDIT.
// Contents: checkout.* and general.* subsets only.

import type { BaseTranslation } from 'typesafe-i18n';

const ru = {
  checkout: {
    amount: {
      placeholder: 'Введите сумму',
    },
    error_screen: {
      retry: 'Обновить',
      subtitle: 'Попробуйте позже',
      title: 'Не удалось загрузить методы оплаты',
    },
    footer: {
      secure_note: 'Безопасно и конфиденциально',
    },
    header: {
      menu_button: 'МЕНЮ',
    },
    info_row: {
      login: 'Логин:',
      receive: 'Получите:',
      total_will_be: 'Итого на балансе будет',
    },
    keys: {
      purchase_window_taskbar_title: 'Покупка ключа',
      purchase_window_title: 'Покупка ключа — «{gameName:string}»',
    },
    menu: {
      faq: 'FAQ',
      my_orders: 'МОИ ЗАКАЗЫ',
      privacy: 'ПОЛИТИКА',
      settings: 'НАСТРОЙКИ',
      support: 'ПОДДЕРЖКА',
      telegram: 'ТЕЛЕГРАМ',
      terms: 'СОГЛАШЕНИЕ',
      trade_auto_accept: 'АВТОПРИНЯТИЕ ТРЕЙДА',
    },
    pay_button: {
      calc_error: 'Ошибка расчёта',
      calculating: 'Расчёт...',
      default: 'Оплатить',
      desired_too_low: 'Желаемый баланс ниже текущего',
      network_error: 'Ошибка сети',
      ready: 'Оплатить {amount:string} ₽',
      submitting: 'Загрузка...',
    },
    pay_error: {
      close_aria: 'Закрыть',
      faq: 'FAQ',
      generic: 'Не удалось обработать запрос. Попробуйте позже или обратитесь в поддержку.',
      support: 'Написать в поддержку',
      title: 'Упс!',
    },
    payment_methods_error_toast: 'Не удалось загрузить методы оплаты',
    popup: {
      button_label: 'Пополнить',
      button_tooltip: 'Пополнить баланс Steam',
      faq_window_title: 'SteamBooster FAQ',
      orders_window_title: 'Мои заказы — SteamBalance',
      privacy_window_title: 'Политика конфиденциальности — SteamBalance',
      support_window_title: 'Поддержка SteamBalance',
      terms_window_title: 'Пользовательское соглашение — SteamBalance',
      window_title: 'Пополнение аккаунта {login:string}',
      window_title_no_login: 'Пополнение аккаунта',
    },
    promo: {
      button: 'Каталог',
      title: 'Игры дешевле',
    },
    total_input: {
      placeholder: 'Желаемый баланс',
    },
  },
  general: {
    product_display_name: 'SteamBooster',
  },
} as const satisfies BaseTranslation;

export default ru;
export type CheckoutTranslation = typeof ru;
