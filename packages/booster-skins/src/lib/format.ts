// Ruble amounts the way Steam's RU market prints them: thousands grouped with
// a no-break space, decimal comma, no trailing zeros for whole amounts
// («27 334», «148 387,16»). The currency sign stays in the UI strings.
const RUB_FORMAT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

export function formatRub(value: number): string {
  return RUB_FORMAT.format(value);
}
