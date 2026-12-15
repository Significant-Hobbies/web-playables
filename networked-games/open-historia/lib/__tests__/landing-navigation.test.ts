import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const layout = readFileSync('landing-astro/src/layouts/Layout.astro', 'utf8');
const handler = layout.split('<script is:inline>')[1].split('</script>')[0];

function setup({ name = 'hero.play.clicked', base = false, ordinary = true } = {}) {
  const track = vi.fn();
  const flushForNavigation = vi.fn(async () => true);
  const flush = vi.fn(async () => {});
  const assign = vi.fn();
  const preventDefault = vi.fn();
  const listen = vi.fn();
  class Element {
    closest() {
      return this;
    }
    getAttribute() {
      return name;
    }
    matches(selector: string) {
      return selector === 'a[href="/play"]:not([target], [download])' && ordinary;
    }
  }
  runInNewContext(handler, {
    Element,
    setTimeout,
    clearTimeout,
    document: {
      addEventListener: listen,
      querySelector: (selector: string) => selector === 'base[target]' && base,
    },
    window: { location: { assign }, appHealth: { track, flushForNavigation, flush } },
  });
  const click = (overrides = {}) =>
    listen.mock.calls[0][1]({
      target: new Element(),
      cancelable: true,
      button: 0,
      preventDefault,
      ...overrides,
    });
  return { track, flushForNavigation, flush, assign, preventDefault, click };
}

it.each([
  'hero.play.clicked',
  'closing.play.clicked',
])('hands off %s once before entering play', async (name) => {
  const a = setup({ name });
  const done = a.click();
  expect(a.assign).not.toHaveBeenCalled();
  await done;
  expect(a.track.mock.calls).toEqual([[name]]);
  expect(a.flushForNavigation).toHaveBeenCalledTimes(1);
  expect(a.flush).not.toHaveBeenCalled();
  expect(a.preventDefault).toHaveBeenCalledTimes(1);
  expect(a.assign.mock.calls).toEqual([['/play']]);
});

it('preserves native browser actions and never intercepts the source link', async () => {
  for (const options of [
    { button: 1 },
    { metaKey: true },
    { altKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { cancelable: false },
    { defaultPrevented: true },
  ]) {
    const a = setup();
    await a.click(options);
    expect(a.preventDefault).not.toHaveBeenCalled();
    expect(a.flushForNavigation).not.toHaveBeenCalled();
  }
  for (const a of [setup({ base: true }), setup({ name: 'repository.opened', ordinary: false })]) {
    await a.click();
    expect(a.preventDefault).not.toHaveBeenCalled();
    expect(a.assign).not.toHaveBeenCalled();
  }
});

it('uses a single 180 ms deadline for a refused beacon and pending fallback', async () => {
  vi.useFakeTimers();
  try {
    const a = setup();
    a.flushForNavigation.mockResolvedValue(false);
    a.flush.mockImplementation(() => new Promise<void>(() => {}));
    const done = a.click();
    await vi.advanceTimersByTimeAsync(179);
    expect(a.flush).toHaveBeenCalledTimes(1);
    expect(a.assign).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(a.track).toHaveBeenCalledTimes(1);
    expect(a.assign.mock.calls).toEqual([['/play']]);
  } finally {
    vi.useRealTimers();
  }
});

it('still navigates when handoff throws', async () => {
  const a = setup();
  a.flushForNavigation.mockRejectedValue(new Error('unavailable'));
  await a.click();
  expect(a.assign.mock.calls).toEqual([['/play']]);
});

it('keeps the public repository reachable in all landing locations', () => {
  const url =
    'https://github.com/Significant-Hobbies/web-playables/tree/main/networked-games/open-historia';
  for (const name of ['Hero', 'Cta', 'FleetFooter']) {
    expect(readFileSync(`landing-astro/src/components/${name}.astro`, 'utf8')).toContain(url);
  }
  for (const page of ['AboutPage', 'PaxHistoriaAlternativePage']) {
    expect(readFileSync(`src/pages/${page}.tsx`, 'utf8')).toContain(url);
  }
  expect(readFileSync('public/index.md', 'utf8').split(url)).toHaveLength(3);
});
