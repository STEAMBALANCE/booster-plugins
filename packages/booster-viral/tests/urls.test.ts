import { describe, it, expect, afterEach } from 'bun:test';
import { resolveFrontOrigin, viralEventUrl, VIRAL_EVENT_URL } from '../src/urls';

const ORIGINAL = process.env['SB_FRONT_URL'];

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env['SB_FRONT_URL'];
  else process.env['SB_FRONT_URL'] = ORIGINAL;
});

describe('urls', () => {
  it('defaults to the production front-end', () => {
    delete process.env['SB_FRONT_URL'];
    expect(resolveFrontOrigin()).toBe('https://steambalance.cc');
    expect(viralEventUrl(resolveFrontOrigin())).toBe('https://steambalance.cc/booster/viral');
  });

  it('follows SB_FRONT_URL for a test build and strips trailing slashes', () => {
    process.env['SB_FRONT_URL'] = 'https://sbb.cybermid.dev/';
    expect(resolveFrontOrigin()).toBe('https://sbb.cybermid.dev');
    expect(viralEventUrl(resolveFrontOrigin())).toBe('https://sbb.cybermid.dev/booster/viral');
  });

  it('VIRAL_EVENT_URL is built from the resolved origin', () => {
    expect(VIRAL_EVENT_URL.endsWith('/booster/viral')).toBe(true);
    expect(VIRAL_EVENT_URL).not.toContain('//booster');
  });
});
