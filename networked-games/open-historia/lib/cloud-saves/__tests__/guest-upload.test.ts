import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAX_SLOTS } from '../contract';

const raw = JSON.stringify(
  Array.from({ length: MAX_SLOTS + 1 }, (_, i) => ({
    id: `slot_${i}`,
    timestamp: 1000 + i,
    version: '3.2.0',
    gameState: { turn: 1900 + i },
    gameConfig: { scenario: 'Test', playerNationId: '1', apiKey: 'private-fixture' },
    logs: [],
    events: [],
  }))
);
const key = 'open_historia_saves';
beforeEach(() => {
  vi.resetModules();
  const data = new Map([[key, raw]]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(
        path === '/api/player'
          ? { user: { id: 'alice' }, csrfToken: 'fixture' }
          : { uploaded: MAX_SLOTS, alreadyPresent: 0, conflicts: [] }
      )
    )
  );
});
afterEach(() => vi.unstubAllGlobals());

it('only sends chosen saves, once, at the slot limit, without credentials or guest deletions', async () => {
  const client = await import('../../game-storage');
  client.setAuthenticated(true, 'alice');
  const saves = client.guestSavedGames();
  const chosen = saves.slice(1);
  expect(chosen).toHaveLength(MAX_SLOTS);
  await client.uploadLocalSavesToCloud('alice', chosen);
  expect(fetch).toHaveBeenCalledTimes(2);
  const [path, init] = vi.mocked(fetch).mock.calls[1];
  expect(path).toBe('/api/saves/upload');
  const body = String(init?.body);
  expect(body).not.toContain('private-fixture');
  expect(JSON.parse(body).saves.map((s: { id: string }) => s.id)).toEqual(chosen.map((s) => s.id));
  expect(localStorage.getItem(key)).toBe(raw);
  expect(localStorage.getItem(key + ':recovery')).toBe(raw);
});

it('rejects stale, duplicate, oversized and cross-account selections before any request', async () => {
  const client = await import('../../game-storage');
  client.setAuthenticated(true, 'alice');
  const saves = client.guestSavedGames();
  for (const selection of [[], saves, [saves[0], saves[0]]]) {
    await expect(client.uploadLocalSavesToCloud('alice', selection)).rejects.toThrow(
      'Invalid campaign selection'
    );
  }
  await expect(client.uploadLocalSavesToCloud('bob', [saves[0]])).rejects.toThrow(
    'Account changed'
  );
  localStorage.setItem(key, JSON.stringify([]));
  await expect(client.uploadLocalSavesToCloud('alice', [saves[0]])).rejects.toThrow(
    'Guest campaigns changed'
  );
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  [401, 'Sign in again'],
  [403, 'Sign in again'],
  [429, 'Wait a minute'],
  [413, 'Choose fewer'],
] as const)('gives safe guidance on HTTP %i', async (status, message) => {
  const client = await import('../../game-storage');
  client.setAuthenticated(true, 'alice');
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ user: { id: 'alice' }, csrfToken: 'fixture' }))
    .mockResolvedValueOnce(new Response('sensitive detail', { status }));
  await expect(
    client.uploadLocalSavesToCloud('alice', [client.guestSavedGames()[0]])
  ).rejects.toThrow(message);
  expect(localStorage.getItem(key)).toBe(raw);
});
