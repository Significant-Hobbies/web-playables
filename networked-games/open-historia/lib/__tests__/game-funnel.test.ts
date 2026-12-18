import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('location', {
    hostname: 'historia.aliveville.com',
    pathname: '/pax-historia-alternative',
    search: '?token=private',
  });
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('links a comparison visit to play milestones once without disclosing the save path', async () => {
  const { beginGameVisit, recordGameStep } = await import('../game-funnel');
  beginGameVisit('unclassified');
  location.pathname = '/play/private';
  for (let i = 0; i < 3; i++) {
    recordGameStep('play_opened');
    recordGameStep('scenario_selected');
    recordGameStep('game_started');
    recordGameStep('turn_advanced');
    recordGameStep('game_saved');
    recordGameStep('game_resumed');
  }
  const calls = vi.mocked(fetch).mock.calls;
  expect(calls).toHaveLength(7);
  const batches = calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(new Set(batches.map((batch) => batch.session_id)).size).toBe(1);
  expect(
    batches.every((batch) => batch.attribution.entry_path === '/pax-historia-alternative')
  ).toBe(true);
  expect(batches.map((batch) => batch.events[0].name)).toEqual([
    undefined,
    'historia.play_opened',
    'historia.scenario_selected',
    'historia.game_started',
    'historia.turn_advanced',
    'historia.game_saved',
    'historia.game_resumed',
  ]);
  expect(JSON.stringify(calls)).not.toContain('private');
  expect(calls.every(([, init]) => init?.referrerPolicy === 'no-referrer')).toBe(true);
});

it.each(['owner', 'qa', 'automation'])('skips %s traffic', async (traffic) => {
  const { beginGameVisit, recordGameStep } = await import('../game-funnel');
  beginGameVisit(traffic);
  recordGameStep('game_started');
  recordGameStep('turn_attempted');
  for (let i = 0; i < 3; i++) recordGameStep('turn_advanced');
  expect(fetch).not.toHaveBeenCalled();
});

it('honors an ignored browser and a storage failure', async () => {
  const { beginGameVisit, recordGameStep } = await import('../game-funnel');
  vi.stubGlobal('localStorage', { getItem: () => '1' });
  beginGameVisit('unclassified');
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('unavailable');
    },
  });
  beginGameVisit('unclassified');
  recordGameStep('game_started');
  recordGameStep('turn_attempted');
  for (let i = 0; i < 3; i++) recordGameStep('turn_advanced');
  expect(fetch).not.toHaveBeenCalled();
});

it('redacts a direct save URL and deduplicates initialization', async () => {
  const { beginGameVisit } = await import('../game-funnel');
  location.pathname = '/play/private';
  beginGameVisit('unclassified');
  beginGameVisit('unclassified');
  expect(fetch).toHaveBeenCalledTimes(1);
  const body = String(vi.mocked(fetch).mock.calls[0][1]?.body);
  expect(JSON.parse(body).attribution.entry_path).toBe('/play');
  expect(body).not.toContain('private');
});

it('adds only one anonymous third turn event across long campaigns and retries', async () => {
  const { beginGameVisit, recordGameStep } = await import('../game-funnel');
  location.pathname = '/play/private';
  beginGameVisit('unclassified');
  recordGameStep('game_resumed');
  recordGameStep('turn_advanced');
  recordGameStep('turn_advanced');
  expect(fetch).toHaveBeenCalledTimes(3);

  vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
  recordGameStep('turn_advanced');
  const calls = vi.mocked(fetch).mock.calls;
  expect(calls).toHaveLength(4);
  const batch = JSON.parse(String(calls[3][1]?.body));
  expect(batch.events).toEqual([
    {
      event_id: expect.any(String),
      timestamp: expect.any(Number),
      type: 'event',
      name: 'historia.third_turn_advanced',
      path: '/play',
    },
  ]);
  expect(batch.session_id).toBe(JSON.parse(String(calls[0][1]?.body)).session_id);
  expect(batch.attribution).toEqual({ entry_path: '/play' });
  expect(JSON.stringify(calls)).not.toContain('private');
  for (let i = 0; i < 100; i++) recordGameStep('turn_advanced');
  recordGameStep('game_resumed');
  for (let i = 0; i < 100; i++) recordGameStep('turn_advanced');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each([
  'game_started',
  'game_resumed',
] as const)('starts a fresh count on every %s, even when that event was already sent', async (boundary) => {
  const { beginGameVisit, recordGameStep } = await import('../game-funnel');
  beginGameVisit('unclassified');
  recordGameStep(boundary);
  recordGameStep('turn_advanced');
  recordGameStep('turn_advanced');
  recordGameStep(boundary);
  recordGameStep('turn_advanced');
  recordGameStep('game_saved');
  recordGameStep('turn_advanced');
  expect(fetch).toHaveBeenCalledTimes(4);
  recordGameStep('turn_advanced');
  expect(fetch).toHaveBeenCalledTimes(5);
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[4][1]?.body));
  expect(body.events[0].name).toBe('historia.third_turn_advanced');
  expect(body.attribution.entry_path).toBe('/pax-historia-alternative');
});

it('counts one attempt even after failed delivery, retries and a new campaign', async () => {
  const { beginGameVisit, recordGameStep } = await import('../game-funnel');
  beginGameVisit('unclassified');
  recordGameStep('game_started');
  expect(fetch).toHaveBeenCalledTimes(2);
  location.pathname = '/play/private';
  vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
  for (let i = 0; i < 100; i++) recordGameStep('turn_attempted');
  expect(fetch).toHaveBeenCalledTimes(3);
  recordGameStep('game_started');
  for (let i = 0; i < 3; i++) {
    recordGameStep('turn_attempted');
    recordGameStep('turn_advanced');
  }
  const calls = vi.mocked(fetch).mock.calls;
  const batches = calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(batches.map((batch) => batch.events[0].name)).toEqual([
    undefined,
    'historia.game_started',
    'historia.turn_attempted',
    'historia.turn_advanced',
    'historia.third_turn_advanced',
  ]);
  expect(batches[2].events).toEqual([
    {
      event_id: expect.any(String),
      timestamp: expect.any(Number),
      type: 'event',
      name: 'historia.turn_attempted',
      path: '/play',
    },
  ]);
  expect(batches[2].session_id).toBe(batches[0].session_id);
  expect(batches[2].attribution).toEqual({ entry_path: '/pax-historia-alternative' });
  expect(JSON.stringify(calls)).not.toContain('private');
});
