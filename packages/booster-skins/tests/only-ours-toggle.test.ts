// strings-allow-cyrillic: file — our RU label.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { buildOnlyOursToggle } from '../src/components/only-ours-toggle';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/search' });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, { window: w, document: w.document, HTMLElement: w.HTMLElement, Event: w.Event });
});

describe('buildOnlyOursToggle', () => {
  test('a green bar: box, label, SteamBooster logo; a checkbox for assistive tech', () => {
    const el = buildOnlyOursToggle(false, () => {});
    expect(el.id).toBe('booster-skins-only-ours');
    expect(el.getAttribute('role')).toBe('checkbox');
    expect(el.getAttribute('aria-checked')).toBe('false');
    expect(el.querySelector('.booster-skins-only-ours__box')).not.toBeNull();
    expect(el.querySelector('.booster-skins-only-ours__label')!.textContent).toBe('Только предметы от SteamBooster');
    expect(el.querySelector('.booster-skins-only-ours__logo svg')).not.toBeNull();
    expect(el.classList.contains('booster-skins-only-ours--compact')).toBe(false);
  });

  test('click and Space toggle the state and report it', () => {
    const seen: boolean[] = [];
    const el = buildOnlyOursToggle(true, (checked) => seen.push(checked));
    expect(el.getAttribute('data-state')).toBe('checked');
    el.dispatchEvent(new Event('click', { bubbles: true }));
    const space = new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: ' ' });
    el.dispatchEvent(space);
    expect(seen).toEqual([false, true]);
    expect(el.getAttribute('aria-checked')).toBe('true');
  });

  test('compact variant for the sort bar', () => {
    expect(buildOnlyOursToggle(false, () => {}, { compact: true })
      .classList.contains('booster-skins-only-ours--compact')).toBe(true);
  });
});

describe('only-ours busy state and status block', () => {
  test('busy swaps the logo for a spinner and tells assistive tech', async () => {
    const { setOnlyOursBusy } = await import('../src/components/only-ours-toggle');
    const el = buildOnlyOursToggle(true, () => {});
    setOnlyOursBusy(el, true);
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(el.querySelector('.booster-skins-only-ours__spinner')).not.toBeNull();
    setOnlyOursBusy(el, false);
    expect(el.hasAttribute('aria-busy')).toBe(false);
  });

  test('status: searching shows a spinner and a polite live message', async () => {
    const { buildOnlyOursStatus, renderOnlyOursStatus } = await import('../src/components/only-ours-toggle');
    const status = buildOnlyOursStatus();
    expect(status.getAttribute('aria-live')).toBe('polite');
    renderOnlyOursStatus(status, { kind: 'searching' }, () => {});
    expect(status.textContent).toContain('Ищем предметы SteamBooster');
    expect(status.querySelector('.booster-skins-only-ours-status__spinner')).not.toBeNull();
    expect(status.querySelector('button')).toBeNull();
  });

  test('status: paused offers «Искать дальше» and reports the click', async () => {
    const { buildOnlyOursStatus, renderOnlyOursStatus } = await import('../src/components/only-ours-toggle');
    const status = buildOnlyOursStatus();
    let more = 0;
    renderOnlyOursStatus(status, { kind: 'paused', scanned: 150 }, () => { more += 1; });
    expect(status.textContent).toContain('150');
    const button = status.querySelector('button')!;
    expect(button.textContent).toBe('Искать дальше');
    button.dispatchEvent(new Event('click', { bubbles: true }));
    expect(more).toBe(1);
  });

  test('status: none says nothing was found, without a button', async () => {
    const { buildOnlyOursStatus, renderOnlyOursStatus } = await import('../src/components/only-ours-toggle');
    const status = buildOnlyOursStatus();
    renderOnlyOursStatus(status, { kind: 'none' }, () => {});
    expect(status.textContent).toBe('Предложений SteamBooster не найдено');
    expect(status.querySelector('button')).toBeNull();
  });

  test('status: with a price floor, says nothing is cheaper and offers «Показать от M ₽» first', async () => {
    const { buildOnlyOursStatus, renderOnlyOursStatus } = await import('../src/components/only-ours-toggle');
    const status = buildOnlyOursStatus();
    let more = 0;
    let floor = 0;
    renderOnlyOursStatus(status, { kind: 'paused', scanned: 150, floorRub: 10 }, () => { more += 1; }, () => { floor += 1; });
    expect(status.textContent).toContain('Дешевле 10 ₽ предложений SteamBooster нет');
    const buttons = [...status.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Показать от 10 ₽', 'Искать дальше']);
    buttons[0]!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(floor).toBe(1);
    expect(more).toBe(0);

    renderOnlyOursStatus(status, { kind: 'none', floorRub: 1500 }, () => {}, () => { floor += 1; });
    expect(status.textContent).toContain('Дешевле 1\u00a0500 ₽ предложений SteamBooster нет');
    expect([...status.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Показать от 1\u00a0500 ₽']);
  });
});
