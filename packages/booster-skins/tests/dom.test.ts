// lingerUntilDetached keeps our nodes on screen after a page-mod teardown until
// the host page removes them itself (or a deadline passes), so an SPA click
// does not make them blink out before the next page is actually shown.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { lingerUntilDetached } from '../src/lib/dom';

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await tick();
  }
}

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/' });
  Object.assign(globalThis, {
    window: w, document: w.document, MutationObserver: w.MutationObserver, HTMLElement: w.HTMLElement,
  });
  document.body.innerHTML = '<div id="page"><a id="row"><span id="ours"></span></a></div>';
});

describe('lingerUntilDetached', () => {
  test('leaves the nodes alone until the host page removes them, then calls onDone once', async () => {
    const ours = document.getElementById('ours')!;
    let done = 0;
    lingerUntilDetached([ours], 5000, () => { done += 1; });

    await tick();
    expect(ours.isConnected).toBe(true);
    expect(done).toBe(0);

    document.getElementById('page')!.remove();
    await waitFor(() => done === 1);
    await tick();
    expect(done).toBe(1);
  });

  test('removes whatever is still attached when the time is up', async () => {
    const ours = document.getElementById('ours')!;
    let done = 0;
    lingerUntilDetached([ours], 20, () => { done += 1; });

    await waitFor(() => done === 1);
    expect(ours.isConnected).toBe(false);
    expect(document.getElementById('row')).not.toBeNull();
  });

  test('with removeRest off, Steam\'s nodes outlive the timeout and only onDone runs', async () => {
    const row = document.getElementById('row')!;
    let done = 0;
    lingerUntilDetached([row], 20, () => { done += 1; }, false);

    await waitFor(() => done === 1);
    expect(row.isConnected).toBe(true);
  });

  test('finishes right away when nothing is attached', () => {
    const detached = document.createElement('span');
    let done = 0;
    lingerUntilDetached([detached], 5000, () => { done += 1; });
    lingerUntilDetached([], 5000, () => { done += 1; });
    expect(done).toBe(2);
  });

  test('cancel removes the nodes immediately and finishes once', async () => {
    const ours = document.getElementById('ours')!;
    let done = 0;
    const cancel = lingerUntilDetached([ours], 5000, () => { done += 1; });
    cancel();
    cancel();
    expect(ours.isConnected).toBe(false);
    expect(done).toBe(1);
    await tick(30);
    expect(done).toBe(1);
  });
});
