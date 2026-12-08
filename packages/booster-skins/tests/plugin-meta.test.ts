import { test, expect } from 'bun:test';
import { pluginMeta } from '../src/plugin-meta';
import { SKINS_URL_PATTERNS } from '../src/url-patterns';
import { FRONT_HOST } from '../src/urls';

test('skins declares web+main, the required capabilities and the front host', () => {
  expect(pluginMeta.id).toBe('booster-skins');
  expect(pluginMeta.contextKinds).toEqual(['web', 'main']);
  expect(pluginMeta.urlPatterns).toEqual(SKINS_URL_PATTERNS);
  expect(pluginMeta.grantedCapabilities).toEqual(
    expect.arrayContaining(['ui', 'steam', 'configs', 'pages', 'net', 'bus']),
  );
  expect(pluginMeta.grantedCapabilities).not.toContain('auth');
  expect(pluginMeta.grantedCapabilities).not.toContain('keys');
  expect(pluginMeta.allowedHosts).toEqual([FRONT_HOST]);
});
