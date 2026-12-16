// «+N 🎟» — New Year event tickets granted for buying a lot. Shown next to a
// lot's price (listing cards, fallback rows) and in the extra «Билеты» column
// of the commodity order table. Nothing is rendered for 0 / missing tickets,
// so an older backend without the field keeps the old UI.
import { LL } from '../i18n';

// Tilted ticket with side notches and a star cut-out (currentColor).
// Build-time constant: trusted markup, never derived from page/backend data.
export const TICKET_SVG =
  '<svg viewBox="0 0 17 13" width="17" height="13" aria-hidden="true"><path fill="currentColor" d="M11.3714 0.0528314L5.67388 0.546647L5.84809 2.53782C5.89175 3.03689 5.93525 3.53401 4.93905 3.62117C3.94286 3.70833 3.89936 3.2112 3.8557 2.71213L3.6815 0.720958C1.1909 0.937632 -0.151537 1.93354 0.0136347 4.64778C0.0172199 4.78057 0.222538 7.04763 0.222538 7.04763C0.222538 7.04763 0.414008 9.31588 0.433536 9.44728C0.742197 12.149 2.23686 12.8929 4.72734 12.6751L4.55303 10.6827C4.50945 10.1846 4.46588 9.68647 5.46207 9.59931C6.45827 9.51215 6.50184 10.0103 6.54542 10.5083L6.71973 12.5007L12.4167 12.0002C15.685 11.7142 16.6012 10.7097 16.338 7.70087L15.9797 3.60589C15.7165 0.597041 14.6398 -0.233113 11.3714 0.0528314ZM14.4684 5.64169L13.352 6.82634C13.3031 6.86685 13.2963 6.93991 13.3146 6.9987L13.7342 8.49583C13.8104 8.76695 13.7184 9.06486 13.4727 9.25544C13.24 9.44488 12.9166 9.49733 12.6317 9.38941L11.0715 8.80125C11.0173 8.78184 10.9392 8.78867 10.8892 8.8172L9.45488 9.66734C9.34295 9.73752 9.21485 9.77288 9.08466 9.78427C8.9154 9.79908 8.75497 9.76481 8.60337 9.68145C8.34132 9.53529 8.187 9.27101 8.21391 8.9788L8.36717 7.43154C8.37495 7.37047 8.34366 7.31282 8.30041 7.2683L6.99522 6.29551C6.75711 6.1231 6.65277 5.83029 6.72084 5.55863C6.78786 5.27498 7.01845 5.06157 7.32778 4.99827L8.97435 4.62474C9.0384 4.60706 9.08734 4.56655 9.1222 4.51519L9.74267 3.05989C9.86387 2.79566 10.1237 2.61592 10.4361 2.58858C10.7486 2.56125 11.0356 2.69314 11.1878 2.93345L12.0516 4.2589C12.0829 4.31655 12.1381 4.34795 12.2032 4.34226L13.8896 4.42419C14.2052 4.43281 14.4704 4.61492 14.5847 4.87064C14.7249 5.12407 14.6719 5.41856 14.4684 5.64169Z"/></svg>';

/** Positive whole ticket count, or null when there is nothing to show. */
export function ticketCount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

export function buildTicketsBadge(value: number | null | undefined): HTMLElement | null {
  const count = ticketCount(value);
  if (count === null) return null;
  const badge = document.createElement('span');
  badge.className = 'booster-skins-tickets';
  badge.setAttribute('data-sb-tickets', String(count));
  badge.title = LL.skins.tickets_title();
  const text = document.createElement('span');
  text.textContent = `+${count}`;
  const icon = document.createElement('span');
  icon.className = 'booster-skins-tickets-icon';
  icon.innerHTML = TICKET_SVG;
  badge.append(text, icon);
  return badge;
}
