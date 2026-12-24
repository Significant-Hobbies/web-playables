import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameConfig, GameState } from '../../types';
class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}
const state = (turn = 1) =>
  ({
    turn,
    players: [],
    provinces: [],
    selectedProvinceId: null,
    theme: 'classic',
    completedStepIds: [],
  }) as unknown as GameState;
const config = {
  year: 1492,
  scenario: 'Test campaign',
  playerNationId: '1',
  apiKey: 'local-only-key',
  provider: 'local',
  model: 'auto',
  difficulty: 'Realistic',
} as GameConfig;
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('localStorage', new MemoryStorage());
});
afterEach(() => vi.unstubAllGlobals());
describe('Historia account compatibility', () => {
  it('preserves a same-id guest when a legacy remote head cannot provide a safe deletion receipt', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(9), config, [], 'same-id');
    const guest = localStorage.getItem('open_historia_saves');
    client.setAuthenticated(true, 'alice');
    const recovery = localStorage.getItem('open_historia_saves:recovery');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ save: { id: 'same-id' } }))
    );
    await expect(client.deleteGame('same-id')).rejects.toThrow('Cloud revision unavailable');
    expect(localStorage.getItem('open_historia_saves')).toBe(guest);
    expect(localStorage.getItem('open_historia_saves:recovery')).toBe(recovery);
  });
  it('deletes a visible authenticated guest-only save after a verified404', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(3), config, [], 'guest-only');
    const original = localStorage.getItem('open_historia_saves');
    client.setAuthenticated(true, 'alice');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return Response.json({}, { status: 404 });
      })
    );
    await client.deleteGame('guest-only');
    expect(JSON.parse(localStorage.getItem('open_historia_saves')!)).toEqual([]);
    expect(localStorage.getItem('open_historia_saves:recovery')).toBe(original);
    expect(localStorage.getItem('open_historia_saves:account:alice')).toBeNull();
  });
  it.each([
    401,
    503,
    'offline',
  ] as const)('keeps the guest and recovery when the remote head is uncertain (%s)', async (failure) => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(9), config, [], 'same-id');
    const guest = localStorage.getItem('open_historia_saves');
    client.setAuthenticated(true, 'alice');
    const recovery = localStorage.getItem('open_historia_saves:recovery');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (failure === 'offline') throw new Error('offline');
        return Response.json({}, { status: failure });
      })
    );
    await expect(client.deleteGame('same-id')).rejects.toThrow();
    expect(localStorage.getItem('open_historia_saves')).toBe(guest);
    expect(localStorage.getItem('open_historia_saves:recovery')).toBe(recovery);
    expect(client.getCampaignCloudStatus().message).toContain('Could not finish deletion');
  });
  it('preserves a same-id guest when a remote head exists, even if conditional cloud deletion fails', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(9), config, [], 'same-id');
    const guest = localStorage.getItem('open_historia_saves');
    client.setAuthenticated(true, 'alice');
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/player')
          return Response.json({ user: { id: 'alice' }, csrfToken: 'csrf' });
        if (init?.method === 'DELETE') return Response.json({}, { status: fail ? 503 : 200 });
        return Response.json({
          save: { id: 'same-id', cloudRevision: 4, cloudChecksum: 'd'.repeat(64) },
        });
      })
    );
    await expect(client.deleteGame('same-id')).rejects.toThrow();
    expect(localStorage.getItem('open_historia_saves')).toBe(guest);
    fail = false;
    await client.deleteGame('same-id');
    expect(localStorage.getItem('open_historia_saves')).toBe(guest);
    expect(localStorage.getItem('open_historia_saves:account:alice')).toBeNull();
  });
  it('does not overwrite previous recovery on missing-id local or authenticated404 deletion', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(), config, [], 'kept');
    const collection = localStorage.getItem('open_historia_saves')!;
    const previous = '[{"id":"previous-recovery"}]';
    localStorage.setItem('open_historia_saves:recovery', previous);
    client.localDeleteGame('missing');
    expect(localStorage.getItem('open_historia_saves')).toBe(collection);
    expect(localStorage.getItem('open_historia_saves:recovery')).toBe(previous);
    client.setAuthenticated(true, 'alice');
    localStorage.setItem('open_historia_saves:account:alice', collection);
    localStorage.setItem('open_historia_saves:account:alice:recovery', previous);
    const guestRecovery = localStorage.getItem('open_historia_saves:recovery');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 404 }))
    );
    await client.deleteGame('missing');
    expect(localStorage.getItem('open_historia_saves:account:alice')).toBe(collection);
    expect(localStorage.getItem('open_historia_saves:account:alice:recovery')).toBe(previous);
    expect(localStorage.getItem('open_historia_saves:recovery')).toBe(guestRecovery);
  });
  it('deletes the account cache before account play mode without touching a same-id guest', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(9), config, [], 'same-id');
    const guest = localStorage.getItem('open_historia_saves');
    const account = JSON.parse(guest!);
    account[0].cloudRevision = 4;
    account[0].cloudChecksum = 'd'.repeat(64);
    localStorage.setItem('open_historia_saves:account:alice', JSON.stringify(account));
    client.setAuthenticated(true, 'alice');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/player')
          return Response.json({ user: { id: 'alice' }, csrfToken: 'csrf' });
        if (init?.method === 'DELETE') return Response.json({});
        if (path === '/api/saves') return Response.json({ saves: [] });
        return Response.json({
          save: { id: 'same-id', cloudRevision: 4, cloudChecksum: 'd'.repeat(64) },
        });
      })
    );
    await client.deleteGame('same-id');
    expect(localStorage.getItem('open_historia_saves')).toBe(guest);
    client.startAccountCampaign();
    expect(await client.listSavedGames()).toEqual([]);
  });
  it('can delete an account-local-only copy offline without deleting a guest or claiming remote deletion', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(), config, [], 'local-only');
    const guest = localStorage.getItem('open_historia_saves');
    localStorage.setItem('open_historia_saves:account:alice', guest!);
    client.setAuthenticated(true, 'alice');
    const request = vi.fn(async () => {
      throw new Error('offline');
    });
    vi.stubGlobal('fetch', request);
    await client.deleteGame('local-only');
    expect(request).not.toHaveBeenCalled();
    expect(localStorage.getItem('open_historia_saves')).toBe(guest);
    expect(JSON.parse(localStorage.getItem('open_historia_saves:account:alice')!)).toEqual([]);
    expect(client.getCampaignCloudStatus().message).toContain('Cloud saves were not changed');
  });
  it('deletes after fresh login using a freshly read conditional head and preserves local bytes on cloud failure', async () => {
    const client = await import('../../game-storage');
    client.setAuthenticated(true, 'alice');
    client.startAccountCampaign();
    client.localSaveGame(state(4), config, [], 'delete-me');
    const existing = JSON.parse(localStorage.getItem('open_historia_saves:account:alice')!);
    existing[0].cloudRevision = 7;
    existing[0].cloudChecksum = 'c'.repeat(64);
    localStorage.setItem('open_historia_saves:account:alice', JSON.stringify(existing));
    let fail = true;
    let deleted: Record<string, unknown> | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/player')
          return Response.json({ user: { id: 'alice' }, csrfToken: 'csrf' });
        if (init?.method === 'DELETE') {
          deleted = JSON.parse(String(init.body));
          return Response.json({}, { status: fail ? 409 : 200 });
        }
        return Response.json({
          save: { id: 'delete-me', cloudRevision: 7, cloudChecksum: 'c'.repeat(64) },
        });
      })
    );
    await expect(client.deleteGame('delete-me')).rejects.toThrow('local campaign kept');
    expect(client.localLoadGame('delete-me')).not.toBeNull();
    expect(deleted).toMatchObject({ expectedRevision: 7, expectedChecksum: 'c'.repeat(64) });
    fail = false;
    await client.deleteGame('delete-me');
    expect(client.localLoadGame('delete-me')).toBeNull();
  });
  it('discards delayed account-A JSON responses instead of returning them or A fallbacks under B', async () => {
    const client = await import('../../game-storage');
    client.setAuthenticated(true, 'alice');
    client.startAccountCampaign();
    client.localSaveGame(state(8), config, [], 'campaign');
    let release!: (value: unknown) => void;
    const body = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: () => body }))
    );
    const loading = client.loadGame('campaign');
    await Promise.resolve();
    await Promise.resolve();
    client.setAuthenticated(true, 'bob');
    release({
      save: {
        id: 'campaign',
        version: '3.2.0',
        gameState: state(1),
        gameConfig: config,
        logs: [],
        events: [],
      },
    });
    expect(await loading).toBeNull();
    expect(localStorage.getItem('open_historia_saves:account:bob')).toBeNull();
    let releaseList!: (value: unknown) => void;
    const listBody = new Promise<unknown>((resolve) => {
      releaseList = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: () => listBody }))
    );
    const listing = client.listSavedGames();
    await Promise.resolve();
    client.setAuthenticated(true, 'carol');
    releaseList({ saves: [{ id: 'bob-cloud', timestamp: 1, version: '3.2.0' }] });
    expect(await listing).toEqual([]);
  });
  it('requires guest import and never writes account A progress under account B', async () => {
    const requests: { owner: string; body: Record<string, unknown> }[] = [];
    let owner = 'alice';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/player')
          return Response.json({ user: { id: owner }, csrfToken: 'fixture-csrf' });
        requests.push({ owner, body: JSON.parse(String(init?.body)) });
        return Response.json({ cloudRevision: 1, cloudChecksum: 'f'.repeat(64) });
      })
    );
    const client = await import('../../game-storage');
    client.localSaveGame(state(), config, [], 'guest');
    client.setAuthenticated(true, 'alice');
    await client.saveGame(state(2), config, [], 'guest');
    expect(requests).toHaveLength(0);
    client.startAccountCampaign();
    await client.saveGame(state(3), config, [], 'alice-campaign');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.expectedRevision).toBe(0);
    expect(JSON.stringify(requests[0])).not.toContain('local-only-key');
    owner = 'bob';
    client.setAuthenticated(true, 'bob');
    await client.saveGame(state(4), config, [], 'alice-campaign');
    expect(requests).toHaveLength(1);
    expect(localStorage.getItem('open_historia_saves:account:alice')).toContain('alice-campaign');
    expect(localStorage.getItem('open_historia_saves:account:bob')).toBeNull();
    expect(localStorage.getItem('open_historia_saves')).toContain('guest');
  });
  it('uses the exact loaded revision, preserves a conflicting local campaign, and requires explicit cloud replacement', async () => {
    let posted: { expectedRevision?: number; expectedChecksum?: string } = {};
    let writes = 0;
    const remote = {
      id: 'campaign',
      timestamp: 1,
      version: '3.2.0',
      gameState: { ...state(1), provinceOwners: [] },
      gameConfig: { ...config, apiKey: '' },
      logs: [],
      events: [],
      cloudRevision: 7,
      cloudChecksum: 'b'.repeat(64),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/player')
          return Response.json({ user: { id: 'alice' }, csrfToken: 'fixture-csrf' });
        if (init?.method === 'POST') {
          writes++;
          posted = JSON.parse(String(init.body));
          return Response.json({ reason: 'conflict' }, { status: 409 });
        }
        return Response.json({ save: remote });
      })
    );
    const client = await import('../../game-storage');
    client.setAuthenticated(true, 'alice');
    await client.loadGame('campaign');
    await client.saveGame(state(8), config, [], 'campaign');
    expect(posted.expectedRevision).toBe(7);
    expect(posted.expectedChecksum).toBe(remote.cloudChecksum);
    expect(client.getCampaignCloudStatus().phase).toBe('conflict');
    await client.saveGame(state(9), config, [], 'campaign');
    expect(writes).toBe(1);
    expect((await client.loadGame('campaign'))?.gameState.turn).toBe(9);
    expect(client.getCampaignCloudStatus().phase).toBe('conflict');
    expect((await client.resolveCampaignConflict('campaign', 'cloud'))?.gameState.turn).toBe(1);
    expect(client.getCampaignCloudStatus().phase).toBe('saved');
    await client.loadGame('campaign');
    expect(localStorage.getItem('open_historia_saves:account:alice:recovery')).toContain(
      '"turn":9'
    );
  });
});

describe('guest turn checkpoints', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('cancels pending work on exit without forking or writing a new slot', async () => {
    const client = await import('../../game-storage');
    const fork = vi.fn();
    client.autoSave(state(), config, [], [], 2000, 'campaign', '', [], 'debounced', fork);
    client.cancelAutoSave();
    await vi.runAllTimersAsync();
    expect(client.localLoadGame('campaign')).toBeNull();
    expect(fork).not.toHaveBeenCalled();
  });

  it('exports a cloud save without changing the active guest store', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(3), config, [], 'guest');
    const guest = client.localLoadGame('guest');
    client.setAuthenticated(true, 'alice');
    const write = vi.spyOn(localStorage, 'setItem');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ save: { ...guest, id: 'cloud' } }))
    );
    expect(await client.loadGame('cloud', 'export')).toMatchObject({ id: 'cloud' });
    expect(client.localLoadGame('guest')).toEqual(guest);
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    '{',
    '{}',
    '[null]',
    '[{"id":"campaign"}]',
    '[{"id":"campaign","gameConfig":{},"gameState":{"turn":8}}]',
  ])('exports the complete cloud campaign without rewriting a damaged cache: %s', async (raw) => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(1), config, [], 'campaign');
    const guest = client.localLoadGame('campaign');
    const cloud = { ...guest, gameState: { ...guest?.gameState, turn: 3 } };
    client.setAuthenticated(true, 'alice');
    localStorage.setItem('open_historia_saves:account:alice', raw);
    const write = vi.spyOn(localStorage, 'setItem');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ save: cloud }))
    );
    expect(await client.loadGame('campaign', 'export')).toEqual(cloud);
    expect(client.localLoadGame('campaign')).toEqual(guest);
    expect(write).not.toHaveBeenCalled();
  });

  it('exports newer unacknowledged account progress without switching stores or writing', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(3), config, [], 'guest');
    const guest = client.localLoadGame('guest');
    client.setAuthenticated(true, 'alice');
    const cloud = { ...guest, id: 'campaign', cloudRevision: 1, cloudChecksum: 'a'.repeat(64) };
    const local = { ...cloud, gameState: { ...cloud.gameState, turn: 7 } };
    localStorage.setItem('open_historia_saves:account:alice', JSON.stringify([local]));
    const write = vi.spyOn(localStorage, 'setItem');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ save: cloud }))
    );
    expect(await client.loadGame('campaign', 'export')).toMatchObject({ gameState: { turn: 7 } });
    expect(client.localLoadGame('guest')).toEqual(guest);
    expect(write).not.toHaveBeenCalled();
  });

  it('replaces a queued guest save immediately and never replays its timer', async () => {
    const client = await import('../../game-storage');
    const stale = { ...state(), pendingOrders: ['already submitted'] };
    client.autoSave(stale, config, [], [], 2000, 'campaign');
    const write = vi.spyOn(localStorage, 'setItem');
    const next = { ...state(), pendingOrders: ['next order'] };
    client.autoSave(next, config, [], [], 2000, 'campaign', 'after', ['step'], 'checkpoint');
    expect(client.localLoadGame('campaign')).toMatchObject({
      gameState: { pendingOrders: ['next order'] },
      storySoFar: 'after',
      completedStepIds: ['step'],
    });
    await vi.runAllTimersAsync();
    expect(write).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves the prior save when storage fills and cancels obsolete queued work', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(), config, [], 'keep');
    const before = localStorage.getItem('open_historia_saves');
    client.autoSave(state(2), config, [], [], 2000, 'keep');
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(() =>
      client.autoSave(state(3), config, [], [], 2000, 'keep', 'new', [], 'checkpoint')
    ).toThrow(/quota/i);
    await vi.runAllTimersAsync();
    expect(localStorage.getItem('open_historia_saves')).toBe(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps a guest campaign local after sign-in, preserving a same-ID account save', async () => {
    const client = await import('../../game-storage');
    client.localSaveGame(state(12), config, [], 'same');
    const accountCopy = localStorage.getItem('open_historia_saves') || '';
    expect(accountCopy).toContain('same');
    localStorage.removeItem('open_historia_saves');
    client.setAuthenticated(true, 'alice');
    const key = 'open_historia_saves:account:alice';
    localStorage.setItem(key, accountCopy);
    client.autoSave(state(), config, [], [], 2000, 'same', 'guest', [], 'checkpoint');
    expect(client.localLoadGame('same')?.storySoFar).toBe('guest');
    await vi.runAllTimersAsync();
    expect(localStorage.getItem(key)).toBe(accountCopy);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps account writes debounced and conditional, without saving to another owner', async () => {
    const client = await import('../../game-storage');
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/player')
          return Response.json({ user: { id: 'alice' }, csrfToken: 'fixture' });
        posts.push(JSON.parse(String(init?.body)));
        return Response.json({ reason: 'conflict' }, { status: 409 });
      })
    );
    client.setAuthenticated(true, 'alice');
    client.startAccountCampaign();
    client.localSaveGame(state(), config, [], 'same');
    const key = 'open_historia_saves:account:alice';
    const [existing] = JSON.parse(localStorage.getItem(key) || '[]');
    const base = { ...existing, cloudRevision: 7, cloudChecksum: 'b'.repeat(64) };
    localStorage.setItem(key, JSON.stringify([base]));
    client.autoSave(state(2), config, [], [], 2000, 'same', 'alice', [], 'checkpoint');
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.localLoadGame('same')?.gameState.turn).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ expectedRevision: 7, expectedChecksum: base.cloudChecksum });
    expect(client.getCampaignCloudStatus().phase).toBe('conflict');
    client.autoSave(state(3), config, [], [], 2000, 'same', 'next', [], 'checkpoint');
    await vi.advanceTimersByTimeAsync(2000);
    expect(posts).toHaveLength(1);
    expect(client.getCampaignCloudStatus().phase).toBe('conflict');
    client.autoSave(state(4), config, [], [], 2000, 'same', 'stale', [], 'checkpoint');
    client.setAuthenticated(true, 'bob');
    client.startAccountCampaign();
    await vi.runAllTimersAsync();
    expect(posts).toHaveLength(1);
    expect(localStorage.getItem('open_historia_saves:account:bob')).toBeNull();
    expect(localStorage.getItem('open_historia_saves')).toBeNull();
  });
});

describe('guest writes from an older tab', () => {
  async function tabs() {
    const first = await import('../../game-storage');
    first.localSaveGame(state(), config, [], 'campaign');
    vi.resetModules();
    const second = await import('../../game-storage');
    await second.loadGame('campaign');
    first.localSaveGame(state(2), config, [], 'campaign', [], 'new dispatch');
    return { first, second };
  }

  it('keeps both campaigns on manual save, including same-millisecond updates', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(123456);
    try {
      const { second } = await tabs();
      second.localListSavedGames();
      const copy = await second.saveGame(state(), config, [], 'campaign', [], 'older tab');
      expect(copy).not.toBe('campaign');
      expect(second.localLoadGame('campaign')?.storySoFar).toBe('new dispatch');
      expect(second.localLoadGame(copy)?.storySoFar).toBe('older tab');
      expect(await second.saveGame(state(3), config, [], copy)).toBe(copy);
      expect(second.localListSavedGames()).toHaveLength(2);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    'checkpoint',
    'debounced',
  ] as const)('moves a stale %s checkpoint to a copy', async (kind) => {
    vi.useFakeTimers();
    try {
      const { second } = await tabs();
      const fork = vi.fn();
      second.autoSave(state(), config, [], [], 2000, 'campaign', 'old', [], kind, fork);
      await vi.advanceTimersByTimeAsync(2100);
      expect(second.localLoadGame('campaign')?.storySoFar).toBe('new dispatch');
      expect(fork).toHaveBeenCalledOnce();
      expect(second.localLoadGame(fork.mock.calls[0][0])?.storySoFar).toBe('old');
    } finally {
      vi.useRealTimers();
    }
  });
});

it('does not fork on a restore notice or advance the base when exporting', async () => {
  vi.useFakeTimers();
  try {
    const first = await import('../../game-storage');
    first.localSaveGame(state(), config, [], 'playing');
    vi.resetModules();
    const other = await import('../../game-storage');
    await other.loadGame('playing');
    first.localSaveGame(state(3), config, [], 'playing');
    const before = localStorage.getItem('open_historia_saves');
    await other.loadGame('playing', 'export');
    other.autoSave(
      state(),
      config,
      [{ id: 'notice', type: 'success', text: 'Resumed' }],
      [],
      2000,
      'playing'
    );
    await vi.advanceTimersByTimeAsync(2100);
    expect(localStorage.getItem('open_historia_saves')).toBe(before);
    expect(await other.saveGame(state(), config, [], 'playing')).not.toBe('playing');
    expect(first.localLoadGame('playing')?.gameState.turn).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});

it('preserves a guest campaign updated by a tab without revision markers', async () => {
  const client = await import('../../game-storage');
  const key = 'open_historia_saves';
  client.localSaveGame(state(), config, [], 'legacy');
  const [legacy] = JSON.parse(localStorage.getItem(key) || '[]');
  delete legacy.guestRevision;
  localStorage.setItem(key, JSON.stringify([legacy]));
  await client.loadGame('legacy');
  legacy.timestamp += 100;
  legacy.storySoFar = 'A new dispatch from an older client';
  localStorage.setItem(key, JSON.stringify([legacy]));
  const copy = await client.saveGame(state(), config, [], 'legacy', [], 'My orders');
  expect(copy).not.toBe('legacy');
  expect(client.localLoadGame('legacy')?.storySoFar).toBe(legacy.storySoFar);
  expect(client.localLoadGame(copy)?.storySoFar).toBe('My orders');
});
