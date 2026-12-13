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
