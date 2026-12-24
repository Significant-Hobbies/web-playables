import { expect, test } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    // WebKit routes MapLibre blob workers too; allow only this local origin.
    if (url.origin !== 'http://127.0.0.1:43187') return route.abort();
    if (route.request().url().includes('/api/auth/get-session')) {
      return route.fulfill({ json: null });
    }
    return route.continue();
  });
});

async function showPanel(page: import('@playwright/test').Page, name: string) {
  const active = page.locator('dialog[open]');
  if (await active.count()) {
    if ((await active.getAttribute('aria-label')) === name) return;
    await active.getByRole('button', { name: 'Back to the map', exact: true }).click();
  }
  await page
    .getByRole('button', { name: name === 'Orders' ? /^Orders(?: \(\d+\))?$/ : name, exact: true })
    .click();
}
async function saveCampaign(page: import('@playwright/test').Page) {
  await showPanel(page, 'Menu');
  await page.getByRole('button', { name: /^save$/i }).click();
  await showPanel(page, 'Orders');
}
async function selectTimeStep(page: import('@playwright/test').Page) {
  await showPanel(page, 'Menu');
  await page.getByRole('combobox').selectOption('1y');
  await showPanel(page, 'Orders');
}

async function startCampaign(page: import('@playwright/test').Page) {
  await page.goto('/play');
  await page.getByRole('button', { name: /^war World War II/ }).click();
  await page.getByRole('button', { name: 'United Kingdom', exact: true }).click();
  await page.getByRole('button', { name: 'Initialize Simulation' }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
}

test('comparison page offers play and resume above the fold on short phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/pax-historia-alternative');
  const header = page.locator('header');
  const play = header.getByRole('link', { name: 'Start or resume a campaign' });
  await expect(play).toBeInViewport({ ratio: 1 });
  await expect(header.getByText(/subject to availability and usage limits/)).toBeInViewport({
    ratio: 1,
  });
  await expect(header).toContainText('same browser');
  await play.click();
  await expect(page).toHaveURL(/\/play$/);
  await expect(page.getByRole('button', { name: /^war World War II/ })).toBeVisible();
});

test('compact picker uses one scenario scroll and keeps footer actions reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/play');
  const grid = page.locator('[data-category]');
  const cards = grid.getByRole('button');
  const jump = page.getByRole('button', { name: 'Jump to import or custom scenario' });
  const footer = grid.locator('..').locator('footer');
  await expect(cards).toHaveCount(20);
  const historical = page.getByRole('button', { name: /^Historical/ });
  const all = page.getByRole('button', { name: /^All/ });
  await historical.click();
  await expect(cards).toHaveCount(10);
  await all.click();
  await expect(cards).toHaveCount(20);
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [768, 1024],
  ] as const) {
    await page.setViewportSize({ width, height });
    const layout = await grid.evaluate((el) => ({
      overflow: getComputedStyle(el).overflowY,
      mask: getComputedStyle(el).maskImage,
      contentFits: el.scrollHeight <= el.clientHeight + 1,
    }));
    expect(layout).toEqual({ overflow: 'visible', mask: 'none', contentFits: true });
    await cards.last().scrollIntoViewIfNeeded();
    await expect(cards.last()).toBeInViewport({ ratio: 0.95 });
    await jump.click();
    await expect(footer).toBeFocused();
    await expect(footer.getByTitle('Import a save from a JSON file')).toBeInViewport();
    await expect(footer.getByRole('button', { name: /Write Your Own Scenario/i })).toBeInViewport();
    expect(await grid.evaluate((el) => el.scrollTop)).toBe(0);
    expect(await grid.evaluate((el) => (el.parentElement?.scrollTop ?? 0) > 0)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(jump).toBeHidden();
  expect(await grid.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
  expect(await grid.evaluate((el) => getComputedStyle(el).maskImage)).not.toBe('none');
  expect(await grid.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});

test('both save menus require confirmation and preserve other campaigns', async ({ page }) => {
  await startCampaign(page);
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  const original = await page.evaluate(() => {
    const key = 'open_historia_saves';
    const [save] = JSON.parse(localStorage.getItem(key)!);
    const older = {
      ...save,
      id: 'older',
      timestamp: save.timestamp - 60000,
      gameState: { ...save.gameState, turn: 1938 },
    };
    localStorage.setItem(key, JSON.stringify([save, older]));
    return save.id;
  });
  const ids = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('open_historia_saves')!).map((s: { id: string }) => s.id)
    );
  const prompts: string[] = [];
  let accept = false;
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.message());
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await page.goto('/play');
  await page.getByTitle('Delete save').first().click();
  expect(prompts[0]).toContain('United Kingdom, year 1939');
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).first().click();
  expect((await exported).suggestedFilename()).toBe('open-historia-united-kingdom-y1939.json');
  expect(await ids()).toEqual([original, 'older']);
  await page.getByRole('button', { name: /^Resume .*Year/ }).click();
  await showPanel(page, 'Menu');
  await page.getByRole('button', { name: /^Saves /i }).click();
  const remove = page.getByRole('button', { name: /^delete$/i }).last();
  await remove.click();
  expect(prompts[1]).toContain('United Kingdom, year 1938');
  expect(await ids()).toContain('older');
  accept = true;
  await remove.click();
  expect(prompts[2]).toEqual(prompts[1]);
  await expect.poll(ids).not.toContain('older');
  expect(await ids()).toContain(original);
  await page.goto('/play');
  await page.getByRole('button', { name: /^Resume .*Year/ }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();

  await page.goto('/play');
  await page.getByTitle('Delete save').first().click();
  expect(prompts[3]).toContain('manual save for United Kingdom, year 1939');
  await expect.poll(ids).not.toContain(original);
});

test('cloud autosave deletion requires confirmation in both menus', async ({ page }) => {
  await page.route('**/api/auth/get-session', async (route) => {
    await route.fulfill({
      json: {
        user: {
          id: 'fixture-alice',
          name: 'Fixture player',
          email: 'fixture@example.test',
          emailVerified: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        session: {
          id: 'fixture-session',
          userId: 'fixture-alice',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      },
    });
  });
  await page.route('**/api/player', (route) =>
    route.fulfill({ json: { user: { id: 'fixture-alice' }, csrfToken: 'fixture-csrf' } })
  );
  const requests: string[] = [];
  const deletes: string[] = [];
  const autosave = {
    id: 'autosave',
    timestamp: Date.now(),
    turn: 1940,
    playerNationId: '250',
    scenario: 'World War II',
    difficulty: 'Hardcore',
  };
  const checksum = 'a'.repeat(64);
  await page.route('**/api/saves**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    requests.push(request.method() + ' ' + path);
    if (request.method() === 'DELETE') {
      deletes.push(path);
      expect(request.postDataJSON()).toMatchObject({
        expectedRevision: 3,
        expectedChecksum: checksum,
      });
      return route.fulfill({ json: { ok: true } });
    }
    if (path === '/api/saves/autosave') {
      return route.fulfill({ json: { save: { cloudRevision: 3, cloudChecksum: checksum } } });
    }
    if (request.method() === 'POST') {
      return route.fulfill({ json: { cloudRevision: 1, cloudChecksum: checksum } });
    }
    return route.fulfill({ json: { saves: deletes.length ? [] : [autosave] } });
  });
  await page.goto('/play');
  const remove = page.getByRole('button', { name: 'Delete save for France, year 1940' });
  await expect(remove).toBeVisible();
  const count = requests.length;
  let prompt = '';
  page.once('dialog', async (dialog) => {
    prompt = dialog.message();
    await dialog.dismiss();
  });
  await remove.click();
  expect(prompt).toContain('autosave for France, year 1940');
  await expect(remove).toBeVisible();
  expect(requests.slice(count)).toEqual([]);

  await startCampaign(page);
  await showPanel(page, 'Menu');
  await page.getByRole('button', { name: /^Saves /i }).click();
  const france = page.getByText(/Autosave.*France/);
  await expect(france).toBeVisible();
  const inGame = france.locator('../..').getByRole('button', { name: /^delete$/i });
  const prompts: string[] = [];
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.message());
    if (prompts.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await inGame.click();
  expect(prompts).toEqual([prompt]);
  await expect(inGame).toBeVisible();
  expect(deletes).toEqual([]);
  await inGame.click();
  expect(prompts).toEqual([prompt, prompt]);
  await expect.poll(() => deletes).toEqual(['/api/saves/autosave']);
  await expect(france).toHaveCount(0);
  expect(deletes).toEqual(['/api/saves/autosave']);
});

test('returning players can resume the newest campaign and still reach scenarios', async ({
  page,
}) => {
  await startCampaign(page);
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  const savedUrl = page.url();
  await page.evaluate(() => {
    const key = 'open_historia_saves';
    const [latest] = JSON.parse(localStorage.getItem(key)!);
    const older = Array.from({ length: 9 }, (_, i) => ({
      ...latest,
      id: 'older-' + i,
      timestamp: latest.timestamp - 1000 * (i + 1),
      gameState: { ...latest.gameState, turn: 1800 + i },
    }));
    localStorage.setItem(key, JSON.stringify([...older, latest]));
  });
  if ((page.viewportSize()?.width ?? 0) < 500)
    await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/play');
  const resume = page.getByRole('button', { name: /^Resume .*Year/ });
  await expect(resume).toBeInViewport();
  await expect(resume).toContainText('Year 1939');
  const campaigns = page.getByRole('region', { name: 'Saved campaigns' });
  await expect(campaigns.getByTitle('Delete save').first()).toBeInViewport({ ratio: 0.95 });
  expect(
    await campaigns.locator('.setup-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  const deletes = campaigns.getByTitle('Delete save');
  await expect(deletes).toHaveCount(10);
  if ((page.viewportSize()?.width ?? 0) < 500) {
    // Mobile WebKit has no wheel input. Keyboard focus must reveal older controls.
    await deletes.last().focus();
  } else {
    await deletes.first().hover();
    await page.mouse.wheel(0, 900);
  }
  await expect(deletes.last()).toBeInViewport();
  await resume.focus();
  await expect(resume).toBeInViewport();
  const scenario = page.getByRole('button', { name: /^war World War II/ });
  await scenario.scrollIntoViewIfNeeded();
  await expect(scenario).toBeInViewport();
  await resume.click();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
  await expect(page).toHaveURL(savedUrl);

  await page.goto('/play');
  const older = campaigns.getByRole('button', { name: /^Load .*Year 1808/ });
  await expect(older).toBeVisible();
  await older.click();
  await expect(page.locator('.campaign-hud')).toContainText('1808');
  await expect(page).toHaveURL(/\/play\/older-8$/);
});

test('unavailable URL save explains recovery and preserves existing saves', async ({
  page,
}, testInfo) => {
  await startCampaign(page);
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  const originalUrl = page.url();
  const saved = await page.evaluate(() => localStorage.getItem('open_historia_saves'));
  await page.goto('/play/synthetic-unavailable-save');
  await expect(page.getByRole('heading', { name: 'Saved game is unavailable' })).toBeVisible();
  await expect(page.getByText(/could not restore this saved game/i)).toBeVisible();
  await expect(page.getByText(/original browser/i)).toBeVisible();
  await expect(page.getByText('synthetic-unavailable-save', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Saved game is unavailable' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('open_historia_saves'))).toBe(saved);
  const browse = page.getByRole('link', { name: 'Browse campaigns', exact: true });
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeInViewport();
    await expect(browse).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath(`unavailable-${width}.png`) });
  }
  await browse.click();
  await expect(page.getByRole('button', { name: /^war World War II/ })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('open_historia_saves'))).toBe(saved);
  await expect(page.getByRole('button', { name: /^Sign In$/i })).toBeVisible();
  await page.getByRole('button', { name: /^Resume .*Year/ }).click();
  await expect(page.locator('.campaign-hud')).toBeVisible();
  await expect(page).toHaveURL(originalUrl);
});

test('retry restores a URL save that becomes available', async ({ page }) => {
  await startCampaign(page);
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  const save = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves')!)[0]
  );
  const url = page.url();
  await page.evaluate(() => localStorage.removeItem('open_historia_saves'));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Saved game is unavailable' })).toBeVisible();
  await page.evaluate(
    (save) => localStorage.setItem('open_historia_saves', JSON.stringify([save])),
    save
  );
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Saved game is unavailable' })).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('open_historia_saves')!)[0])
  ).toEqual(save);
});

test('cloud URL restore waits for account identity and exposes conflict recovery', async ({
  page,
}, testInfo) => {
  await startCampaign(page);
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves')!)[0]
  );
  delete saved.cloudRevision;
  delete saved.cloudChecksum;
  delete saved.gameConfig.apiKey;
  const checksum = createHash('sha256').update(JSON.stringify(saved)).digest('hex');
  let cloudSave = { ...saved, cloudRevision: 3, cloudChecksum: checksum };
  await page.evaluate(() => localStorage.removeItem('open_historia_saves'));
  let release!: () => void;
  const identity = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested!: () => void;
  const identityRequested = new Promise<void>((resolve) => {
    requested = resolve;
  });
  let reads = 0;
  let conflict = false;
  await page.route('**/api/auth/get-session', async (route) => {
    requested();
    await identity;
    await route.fulfill({
      json: {
        user: {
          id: 'fixture-alice',
          name: 'Fixture player',
          email: 'fixture@example.test',
          emailVerified: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        session: {
          id: 'fixture-session',
          userId: 'fixture-alice',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      },
    });
  });
  await page.route('**/api/player', (route) =>
    route.fulfill({ json: { user: { id: 'fixture-alice' }, csrfToken: 'fixture-csrf' } })
  );
  await page.route('**/api/saves', async (route) => {
    if (route.request().method() === 'POST') {
      if (conflict) return route.fulfill({ status: 409, json: { reason: 'conflict' } });
      const {
        expectedRevision: _r,
        expectedChecksum: _c,
        writeId: _w,
        ...payload
      } = route.request().postDataJSON();
      cloudSave = {
        ...payload,
        cloudRevision: cloudSave.cloudRevision + 1,
        cloudChecksum: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
      };
      return route.fulfill({
        json: { cloudRevision: cloudSave.cloudRevision, cloudChecksum: cloudSave.cloudChecksum },
      });
    }
    return route.fulfill({ json: { saves: [] } });
  });
  await page.route(`**/api/saves/${saved.id}`, (route) => {
    reads++;
    return route.fulfill({ json: { save: cloudSave } });
  });
  await page.goto(`/play/${saved.id}`, { waitUntil: 'domcontentloaded' });
  await identityRequested;
  expect(reads).toBe(0);
  await expect(page.getByRole('heading', { name: 'Saved game is unavailable' })).toHaveCount(0);
  release();
  await expect(page.getByRole('button', { name: /^Orders$/ })).toBeVisible({ timeout: 30000 });
  expect(reads).toBeGreaterThan(0);
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
  await showPanel(page, 'Menu');
  conflict = true;
  await page.getByRole('button', { name: /^save$/i }).click();
  const panel = page.getByRole('dialog', { name: 'Account & campaign saves' });
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole('button', { name: 'Keep both campaigns', exact: true })
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Continue locally', exact: true }).click();
  await showPanel(page, 'Menu');
  await page.getByRole('button', { name: 'Account & saves', exact: true }).click();
  await expect(panel).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('account-conflict.png') });
  conflict = false;
  await panel.getByRole('button', { name: 'Continue cloud campaign', exact: true }).click();
  await expect(panel).not.toBeVisible();
  expect(
    await page.evaluate(() =>
      localStorage.getItem('open_historia_saves:account:fixture-alice:recovery')
    )
  ).toBeTruthy();
});

test('PostHog before_send sanitizes generated play-route metadata', async ({ page }) => {
  // Exercise the real SDK while preserving an explicit QA label. Its default
  // bot filtering remains unchanged in the product; this test adjusts signals.
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent.replace(/HeadlessChrome/g, 'Chrome');
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    Object.defineProperty(navigator, 'userAgent', { get: () => userAgent });
    Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
  });
  const syntheticId = 'synthetic-private-save';
  const records: {
    outcome: unknown;
    origin: unknown;
    traffic: unknown;
    currentUrl: unknown;
    pathname: unknown;
    containsId: boolean;
  }[] = [];
  const sdkPosts: { kind: string; containsId: boolean }[] = [];
  await page.route('https://us.i.posthog.com/**', async (route) => {
    const request = route.request();
    const body = request.postDataBuffer();
    if (request.method() === 'POST' && body) {
      const url = new URL(request.url());
      const json =
        url.searchParams.get('compression') === 'gzip-js'
          ? gunzipSync(body).toString()
          : body.toString();
      const payload = JSON.parse(
        json.startsWith('data=')
          ? Buffer.from(new URLSearchParams(json).get('data') || '', 'base64').toString()
          : json
      );
      sdkPosts.push({
        kind: url.pathname.includes('/flags')
          ? 'flags'
          : /^\/s\/?$/.test(url.pathname)
            ? 'replay'
            : 'capture',
        containsId: JSON.stringify(payload).includes(syntheticId),
      });
      for (const event of Array.isArray(payload) ? payload : payload.batch || [payload]) {
        if (event.event !== 'foundry_restore_result') continue;
        records.push({
          outcome: event.properties.outcome,
          origin: event.properties.origin,
          traffic: event.properties.measurement_traffic,
          currentUrl: event.properties.$current_url,
          pathname: event.properties.$pathname,
          containsId: JSON.stringify(event).includes(syntheticId),
        });
      }
    }
    // This is an SDK integration test with a local collector. The separate
    // shipped-runtime acceptance uses the actual collector without routing.
    await route.fulfill({ json: {} });
  });
  await page.goto(`/play/${syntheticId}?measurement_traffic=qa`);
  await expect(page.getByRole('heading', { name: 'Saved game is unavailable' })).toBeVisible();
  await expect.poll(() => records.length).toBeGreaterThan(0);
  expect(records).toEqual([
    {
      outcome: 'unavailable',
      origin: 'url',
      traffic: 'qa',
      currentUrl: 'http://127.0.0.1:43187/play/:id',
      pathname: '/play/:id',
      containsId: false,
    },
  ]);
  expect(sdkPosts.length).toBeGreaterThan(0);
  expect(sdkPosts.every((request) => !request.containsId)).toBe(true);
  expect(sdkPosts.some((request) => request.kind === 'flags' || request.kind === 'replay')).toBe(
    false
  );
});

test('Advance requires an explicit queue in Orders and Menu without discarding drafts', async ({
  page,
  browserName,
}) => {
  const commands: string[] = [];
  await page.route('**/api/turn', async (route) => {
    commands.push(route.request().postDataJSON().command);
    await route.fulfill({ json: { message: 'Trade report received.', updates: [] } });
  });
  await startCampaign(page);
  const input = page.getByRole('textbox', { name: 'Enter orders' });
  const queue = page.getByRole('button', { name: 'Queue', exact: true });
  const advance = page.getByRole('button', { name: /^advance$/i });
  const first = 'Offer our neighbors a grain trade deal.';
  await expect(queue).toBeDisabled();
  await input.fill(first);
  await advance.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(first);
  await expect(input).toHaveAccessibleDescription(/Queue or erase/);
  // iOS WebKit can skip buttons during native Tab navigation. Neither direction
  // may be cancelled by the input, even when the browser chooses another target.
  for (const shiftKey of [false, true]) {
    const allowed = await input.evaluate(
      (el, shiftKey) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
        ),
      shiftKey
    );
    expect(allowed).toBe(true);
  }
  if (browserName === 'chromium') {
    await input.press('Tab');
    await expect(queue).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(input).toBeFocused();
  }
  await queue.click();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page.getByText('1 order queued')).toBeVisible();

  const second = 'Expand the port.';
  await input.fill(second);
  await input.press('ArrowUp');
  await expect(input).toHaveValue(first);
  await input.press('ArrowDown');
  await expect(input).toHaveValue(second);
  await showPanel(page, 'Menu');
  await advance.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(second);
  await input.press('Enter');
  await expect(page.getByText('2 orders queued')).toBeVisible();
  expect(commands).toEqual([]);
  await advance.click();
  await expect(page.getByText('No orders queued')).toBeVisible();
  expect(commands).toEqual([`ORDERS:\n1. ${first}\n2. ${second}\n\nThen Advance time by 1m.`]);

  await input.fill('  ');
  await expect(queue).toBeDisabled();
  await input.press('ArrowDown');
  const firstSuggestion = page.getByRole('button', { name: 'Declare war on', exact: true });
  await expect(firstSuggestion).toBeVisible();
  await expect(page.locator('#order-hint')).toHaveText('Enter to use “Declare war on”.');
  await input.press('Escape');
  await expect(input).toHaveValue('  ');
  await expect(page.locator('#order-hint')).toContainText('↓ Suggestions');
  await expect(firstSuggestion).toBeHidden();
  await input.press('ArrowDown');
  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(input).toHaveValue('Send trade offer to');
  await input.fill('  Trade  ');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('  Trade  ');
  await expect(page.locator('#order-hint')).toHaveText('Enter to use “Send trade offer to”.');
  await input.press('Enter');
  await expect(input).toHaveValue('Send trade offer to');
  await expect(page.getByText('No orders queued')).toBeVisible();
  expect(commands).toHaveLength(1);
  await input.fill('  ');
  await expect(queue).toBeDisabled();
  await input.press('Enter');
  await advance.click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatch(/^No new orders\./);
});

test('Clear survives immediate guest reload without sending the canceled order', async ({
  page,
}) => {
  const requests: { command: string; history: { text: string }[] }[] = [];
  await page.route('**/api/turn', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { message: 'Harbor report.', updates: [] } });
  });
  await startCampaign(page);
  const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
  const advance = panel.getByRole('button', { name: /^advance$/i });
  await advance.click();
  await expect(panel.getByText('Harbor report.')).toBeVisible();
  const input = panel.getByRole('textbox', { name: 'Enter orders' });
  await input.fill('Cancel the patrol');
  await input.press('Enter');
  const pending = () =>
    page.evaluate(() => {
      const saves = JSON.parse(localStorage.getItem('open_historia_saves') || '[]');
      return saves[0]?.gameState.pendingOrders;
    });
  await expect.poll(pending).toEqual(['Cancel the patrol']);
  await panel.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel.getByText('No orders queued')).toBeVisible();
  expect(await pending()).toEqual([]);
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(panel.getByText('No orders queued')).toBeVisible();
  await advance.click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1].command).not.toContain('Cancel the patrol');
  expect(requests[1].history.map((row) => row.text)).not.toContain('Cancel the patrol');
  expect(requests[1].history.map((row) => row.text)).toContain('Harbor report.');
});

test('Clear removes canceled orders from the next turn history but keeps completed orders', async ({
  page,
}) => {
  const requests: { command: string; history: { text: string; type: string }[] }[] = [];
  await page.route('**/api/turn', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill(
      requests.length === 2
        ? { status: 503, json: { message: 'Try again later.' } }
        : { json: { message: 'Harbor report.', updates: [] } }
    );
  });
  await startCampaign(page);
  const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
  const input = panel.getByRole('textbox', { name: 'Enter orders' });
  const advance = panel.getByRole('button', { name: /^advance$/i });
  const queue = async (text: string) => {
    await input.fill(text);
    await input.press('Enter');
  };
  await queue('Protect ports');
  await advance.click();
  await expect(panel.getByText('Harbor report.')).toBeVisible();
  await queue('Protect ports');
  await queue('Block trade');
  await advance.click();
  await expect(panel.getByText('Try again later.')).toBeVisible();
  await panel.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel.getByText('No orders queued')).toBeVisible();
  await expect(panel.getByText('Block trade')).toHaveCount(0);
  await expect(panel.getByText('Queue cleared.', { exact: true })).toBeVisible();
  await expect(panel.getByText('Order queued. Click Advance to execute.')).toHaveCount(1);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Block trade');
  await input.fill('');
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(panel.getByText('No orders queued')).toBeVisible();
  await expect(panel.getByText('Block trade')).toHaveCount(0);
  await advance.click();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests[2].command).toContain('No new orders.');
  expect(
    requests[2].history.filter((row) => row.type === 'command').map((row) => row.text)
  ).toEqual(['Protect ports']);
  expect(requests[2].history.map((row) => row.text)).toContain('Harbor report.');
});

for (const status of [200, 503]) {
  test(`Clear after a delayed ${status} removes only outstanding orders`, async ({ page }) => {
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests: { history: { type: string; text: string }[] }[] = [];
    await page.route('**/api/turn', async (route) => {
      requests.push(route.request().postDataJSON());
      await delayed;
      await route.fulfill({ status, json: { message: 'Harbor response.', updates: [] } });
    });
    await startCampaign(page);
    const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
    const input = panel.getByRole('textbox', { name: 'Enter orders' });
    const advance = panel.getByRole('button', { name: /^advance$/i });
    const clear = panel.getByRole('button', { name: 'Clear', exact: true });
    await input.fill('Fund the harbor');
    await input.press('Enter');
    await advance.click();
    try {
      await expect.poll(() => requests.length).toBe(1);
      await input.fill('Expand the port');
      await input.press('Enter');
      await expect(clear).toBeDisabled();
    } finally {
      release();
    }
    await expect(panel.getByText('Harbor response.')).toBeVisible();
    await clear.click();
    await expect(panel.getByText('Expand the port')).toHaveCount(0);
    await expect(panel.getByText('No orders queued')).toBeVisible();
    await advance.click();
    await expect.poll(() => requests.length).toBe(2);
    expect(
      requests[1].history.filter((row) => row.type === 'command').map((row) => row.text)
    ).toEqual(status === 200 ? ['Fund the harbor'] : []);
  });
}

test('Queue and Enter accept the next orders while a turn is pending', async ({ page }) => {
  const requests: string[] = [];
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/turn', async (route) => {
    requests.push(route.request().postDataJSON().command);
    if (requests.length === 1) await delayed;
    await route.fulfill({ json: { message: `Report ${requests.length}.`, updates: [] } });
  });
  await startCampaign(page);
  const input = page.getByRole('textbox', { name: 'Enter orders' });
  const queue = page.getByRole('button', { name: 'Queue', exact: true });
  const advance = page.getByRole('button', { name: /^advance$/i });
  const orders = page.getByRole('dialog', { name: 'Orders', exact: true });
  await input.fill('Fund the harbor');
  await queue.click();
  await advance.click();
  await expect.poll(() => requests.length).toBe(1);
  try {
    await input.fill('Report progress');
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await input.fill('Expand the port');
    await queue.click();
    await expect(input).toHaveValue('');
    await expect(orders.getByRole('button', { name: /^processing/i })).toBeDisabled();
    expect(requests).toEqual(['ORDERS:\n1. Fund the harbor\n\nThen Advance time by 1m.']);
  } finally {
    release();
  }
  await expect(orders.getByText('Report 1.', { exact: true })).toBeVisible();
  await expect(orders.getByText('2 orders queued')).toBeVisible();
  await advance.click();
  await expect(orders.getByText('Report 2.', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(
    'ORDERS:\n1. Report progress\n2. Expand the port\n\nThen Advance time by 1m.'
  );
  await expect(orders.getByText('No orders queued')).toBeVisible();
});

test('Orders shows the beginning of a long dispatch and follows later feedback', async ({
  page,
}) => {
  let replies = 0;
  await page.route('**/api/turn', (route) =>
    route.fulfill({
      json: {
        message:
          ++replies === 1
            ? 'Harbor grant approved. ' + 'Rail deliveries begin next month. '.repeat(55)
            : 'The council accepts.',
        updates: [],
      },
    })
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await startCampaign(page);
  const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
  const input = panel.getByRole('textbox', { name: /Enter orders/ });
  const advance = panel.getByRole('button', { name: /^advance$/i });
  await input.fill('Fund the harbor.');
  await input.press('Enter');
  await advance.click();
  const dispatch = panel.getByText(/^Harbor grant approved/);
  await expect(dispatch).toBeVisible();
  await expect
    .poll(() =>
      dispatch.evaluate((entry) => {
        const frame = entry.parentElement!.getBoundingClientRect();
        const box = entry.getBoundingClientRect();
        return box.height > frame.height && box.top >= frame.top && box.top < frame.top + 32;
      })
    )
    .toBe(true);
  const openingOffset = () =>
    dispatch.evaluate(async (entry) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const frame = entry.parentElement;
      if (!frame) throw new Error('Dispatch has no log viewport');
      return entry.getBoundingClientRect().top - frame.getBoundingClientRect().top;
    });
  await page.setViewportSize({ width: 568, height: 320 });
  await expect.poll(openingOffset).toBeGreaterThanOrEqual(0);
  await dispatch.evaluate((entry) => {
    entry.parentElement?.scrollBy(0, 160);
  });
  await expect.poll(openingOffset).toBeLessThan(-80);
  // Wrapping changes the height of earlier entries. Verify the opening stays
  // offscreen, then compare the reading position at the same width.
  const readingPosition = await openingOffset();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect.poll(openingOffset).toBeLessThan(0);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect.poll(openingOffset).toBeCloseTo(readingPosition, 0);
  await page.setViewportSize({ width: 320, height: 568 });
  await input.fill('Send a new proposal.');
  await input.press('Enter');
  await expect(panel.getByText('Order queued. Click Advance to execute.').last()).toBeInViewport();
  await advance.click();
  await expect(panel.getByText('The council accepts.')).toBeInViewport();
  expect(replies).toBe(2);
});

test('Orders opens at the latest saved dispatch after reload', async ({ page }) => {
  await page.route('**/api/turn', (route) =>
    route.fulfill({
      json: {
        message: 'Restored port report. ' + 'The fleet has arrived. '.repeat(90),
        updates: [],
      },
    })
  );
  await startCampaign(page);
  const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
  await panel.getByRole('button', { name: /^advance$/i }).click();
  const report = panel.getByText(/^Restored port report/);
  await expect(report).toBeVisible();
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(report).toBeVisible();
  const offset = () =>
    report.evaluate((entry) => {
      const frame = entry.parentElement?.getBoundingClientRect();
      if (!frame) throw new Error('Missing log viewport');
      return Math.round(entry.getBoundingClientRect().top - frame.top);
    });
  await expect.poll(offset).toBeGreaterThanOrEqual(0);
  await expect.poll(offset).toBeLessThan(32);
  await report.evaluate((entry) => {
    entry.parentElement?.scrollBy(0, 80);
  });
  await expect.poll(offset).toBeLessThan(-32);
  await panel.getByRole('button', { name: 'Back to the map' }).click();
  await showPanel(page, 'Orders');
  await expect.poll(offset).toBeLessThan(-32);
});

test('Orders keeps Queue and Advance visible when typing on a short phone', async ({ page }) => {
  await startCampaign(page);
  const input = page.getByRole('textbox', { name: 'Enter orders' });
  await input.focus();
  await page.setViewportSize({ width: 320, height: 268 });
  await input.fill('Protect ports');
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Queue', exact: true })).toBeInViewport({
    ratio: 1,
  });
  await expect(page.getByRole('button', { name: /^advance$/i })).toBeInViewport({ ratio: 1 });
});

test('Short Orders panels keep suggestions reachable above the input', async ({
  page,
  isMobile,
}) => {
  await startCampaign(page);
  await page.setViewportSize({ width: 320, height: 320 });
  const input = page.getByRole('textbox', { name: 'Enter orders' });
  const first = page.getByRole('button', { name: 'Form alliance with' });
  const last = page.getByRole('button', { name: 'Wait / Advance Time by' });
  await input.fill('M');
  await expect(first).toBeInViewport({ ratio: 0.95, timeout: 3000 });
  await expect(page.getByRole('button', { name: 'Queue', exact: true })).toBeInViewport({
    ratio: 0.95,
  });
  if (isMobile) await first.tap();
  else await first.click();
  await expect(input).toHaveValue('Form alliance with');
  await input.fill('M');
  await input.press('ArrowUp');
  await expect(last).toBeInViewport({ ratio: 0.95, timeout: 3000 });
  await input.press('Enter');
  await expect(input).toHaveValue('Wait / Advance Time by');
  await page.setViewportSize({ width: 768, height: 320 });
  await input.fill('M');
  await input.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect
    .poll(() =>
      first.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.left + 8, rect.top + 3));
      })
    )
    .toBe(true);
  await expect(page.getByText('No orders queued')).toBeVisible();
});

test('Restoring a queued order shows it instead of the preceding long dispatch', async ({
  page,
}) => {
  await page.route('**/api/turn', (route) =>
    route.fulfill({
      json: { message: 'Port report. ' + 'The fleet has arrived. '.repeat(90), updates: [] },
    })
  );
  await startCampaign(page);
  const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
  await panel.getByRole('button', { name: /^advance$/i }).click();
  await expect(panel.getByText(/^Port report/)).toBeVisible();
  const input = panel.getByRole('textbox', { name: 'Enter orders' });
  await input.fill('Send relief to the harbor.');
  await input.press('Enter');
  const feedback = panel.getByText('Order queued. Click Advance to execute.').last();
  await expect(feedback).toBeInViewport();
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(panel.getByText('1 order queued')).toBeVisible();
  await expect(feedback).toBeInViewport({ ratio: 0.95, timeout: 3000 });
});

test('Orders suggestions clear the sticky heading after scrolling to the footer', async ({
  page,
}) => {
  await startCampaign(page);
  await page.setViewportSize({ width: 768, height: 320 });
  const panel = page.getByRole('dialog', { name: 'Orders', exact: true });
  const input = panel.getByRole('textbox', { name: 'Enter orders' });
  await input.fill('Inspect the docks.');
  await input.press('Enter');
  await panel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await input.focus();
  await input.press('M');
  const first = panel.getByRole('button', { name: 'Form alliance with' });
  await expect
    .poll(
      () =>
        first.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.left + 8, rect.top + 3));
        }),
      { timeout: 3000 }
    )
    .toBe(true);
});

test('failed turn retains orders and year; retry commits once and save reloads', async ({
  page,
  browserName,
}) => {
  let requests = 0;
  await page.route('**/api/turn', async (route) => {
    requests++;
    await route.fulfill(
      requests === 1
        ? { status: 503, json: { message: 'Synthetic provider unavailable' } }
        : {
            json: {
              message: 'Humanitarian agreement accepted.',
              updates: [
                {
                  type: 'event',
                  description: 'Aid agreement recorded.',
                  eventType: 'diplomacy',
                  year: 1940,
                },
                {
                  type: 'relation',
                  nationA: 'United Kingdom',
                  nationB: 'France',
                  relationType: 'friendly',
                },
                { type: 'owner', provinceName: 'France', newOwnerId: 'player' },
              ],
              storySoFar: 'Aid agreement established.',
            },
          }
    );
  });
  await startCampaign(page);
  await expect(page).toHaveURL(/\/play\/[^/]+$/);
  const input = page.getByRole('textbox', { name: /Enter orders/ });
  await input.fill('Negotiate humanitarian shipping access.');
  await input.press('Enter');
  await selectTimeStep(page);
  const advance = page.getByRole('button', { name: /^advance$/i }).first();
  await advance.press('Enter');
  await expect(page.getByText('Synthetic provider unavailable')).toBeVisible();
  await expect(page.getByText('No orders queued')).toHaveCount(0);
  await expect(page.getByText('1940', { exact: true })).toHaveCount(0);
  await expect(input).toBeFocused();
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  await page.keyboard.press(tab);
  await page.keyboard.press(tab);
  await expect(advance).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Humanitarian agreement accepted.')
  ).toBeVisible();
  await expect(page.getByText('No orders queued')).toBeVisible();
  await expect(page.getByText('1940', { exact: true }).first()).toBeVisible();
  expect(requests).toBe(2);
  await input.fill('Prepare a follow-up shipment.');
  await input.press('Enter');
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  const savedState = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves') || '[]')[0].gameState
  );
  expect(savedState.relations).toHaveLength(1);
  expect(savedState.timeline).toHaveLength(1);
  expect(savedState.timeline[0].gameStateSlim.provinceOwners).toEqual(
    Object.fromEntries(
      savedState.provinceOwners.map((p: { id: string; ownerId: string | null }) => [
        String(p.id),
        p.ownerId,
      ])
    )
  );
  const savedUrl = page.url();
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Humanitarian agreement accepted.')
  ).toBeVisible();
  await expect(page.getByText('1940', { exact: true }).first()).toBeVisible();
  expect(page.url()).toBe(savedUrl);
  await showPanel(page, 'Relations');
  await expect(page.getByRole('button', { name: /Relations.*1/i })).toBeVisible();
  await showPanel(page, 'Orders');
  await expect(page.getByText('No timeline snapshots yet.', { exact: false })).toHaveCount(0);
  await expect(page.getByText('1 order queued')).toBeVisible();
  // Saving again proves that restored UI state, not just the old JSON, survives.
  await saveCampaign(page);
  const restoredState = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves') || '[]')[0].gameState
  );
  expect(restoredState.relations).toEqual(savedState.relations);
  expect(restoredState.timeline).toEqual(savedState.timeline);
  expect(restoredState.pendingOrders).toEqual(['Prepare a follow-up shipment.']);
});

test('save failure keeps the active campaign open', async ({ page }) => {
  await startCampaign(page);
  const url = page.url();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'open_historia_saves')
        throw new DOMException('Synthetic quota limit', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await showPanel(page, 'Menu');
  await page.getByRole('button', { name: /^save & exit$/i }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByText(/Save failed: Storage quota exceeded/)).toBeVisible();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
  expect(page.url()).toBe(url);
});

test('rewind restores prompt memory across save and reload', async ({ page }) => {
  // Three turns, two saves and a reload also run in WebKit on shared CI runners.
  test.setTimeout(90_000);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/turn', async (route) => {
    requests.push(route.request().postDataJSON());
    const turn = requests.length;
    await route.fulfill({
      json: {
        message: `Turn ${turn} narrative`,
        storySoFar: `Memory ${turn}`,
        updates: [
          {
            type: 'event',
            description: `Event ${turn}`,
            eventType: 'diplomacy',
            year: 1939 + turn,
          },
          {
            type: 'storyStep',
            stepId: turn === 1 ? 'poland-invasion' : 'battle-of-france',
            message: `Objective ${turn}`,
          },
          ...(turn === 1
            ? [
                { type: 'storyStep', stepId: 'battle-of-france', message: 'Too early' },
                { type: 'storyStep', stepId: 'poland-invasion', message: 'Duplicate' },
              ]
            : []),
        ],
      },
    });
  });
  await startCampaign(page);
  await selectTimeStep(page);
  for (let n = 1; n <= 2; n++) {
    await page
      .getByRole('button', { name: /^advance$/i })
      .first()
      .click();
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText(`Turn ${n} narrative`, { exact: true })
    ).toBeVisible();
    await expect(page.locator('.campaign-objective')).toContainText(`${n} / 3 milestones`);
  }
  await showPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1940:/ }).click();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  await showPanel(page, 'Orders');
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(page.getByRole('textbox', { name: /Enter orders/ })).toBeVisible();
  await expect(page.locator('.campaign-objective')).toContainText('1 / 3 milestones');
  await page.keyboard.press('Escape');
  await expect(page.locator('.council-dispatch')).toContainText('Turn 1 narrative');
  await expect(page.locator('.council-dispatch')).not.toContainText('Turn 2 narrative');
  await showPanel(page, 'Orders');
  await page
    .getByRole('button', { name: /^advance$/i })
    .first()
    .click();
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Turn 3 narrative', { exact: true })
  ).toBeVisible();
  expect(requests[2].storySoFar).toBe('Memory 1');
  expect(requests[2].completedStepIds).toEqual(['poland-invasion']);
  expect(JSON.stringify(requests[2].events)).not.toContain('Event 2');
  expect(JSON.stringify(requests[2].history)).not.toContain('Turn 2 narrative');
  await saveCampaign(page);
  const state = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves') || '[]')[0].gameState
  );
  expect(state.timeline.at(-1).parentSnapshotId).toBe(state.timeline[0].id);
});

test('older snapshots remain inspectable without inventing rewind memory', async ({
  page,
}, testInfo) => {
  await page.route('**/api/turn', (route) =>
    route.fulfill({
      json: {
        message: 'Historical fixture turn',
        updates: [
          { type: 'event', description: 'Legacy event', eventType: 'diplomacy', year: 1940 },
        ],
      },
    })
  );
  await startCampaign(page);
  await selectTimeStep(page);
  await page
    .getByRole('button', { name: /^advance$/i })
    .first()
    .click();
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Historical fixture turn', { exact: true })
  ).toBeVisible();
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const saves = JSON.parse(localStorage.getItem('open_historia_saves') || '[]');
    delete saves[0].gameState.timeline[0].memory;
    delete saves[0].gameState.currentTimelineSnapshotId;
    localStorage.setItem('open_historia_saves', JSON.stringify(saves));
  });
  await page.reload();
  await showPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1940:/ }).click();
  await expect(
    page.getByText('Older snapshot: historical memory was not saved. Replay inspection only.')
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rewind', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Branch', exact: true })).toHaveCount(0);
  const replay = page
    .getByText('Older snapshot: historical memory was not saved. Replay inspection only.')
    .locator('..');
  await replay.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  const bounds = await replay.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const heading = replay.getByText('Turn Replay', { exact: true });
  expect(
    await heading.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      );
    })
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`legacy-${testInfo.project.name}.png`) });
});

test('rewind cannot replace state beneath an in-flight turn', async ({ page }) => {
  let count = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/turn', async (route) => {
    count++;
    if (count === 3) await pending;
    await route.fulfill({
      json: {
        message: `Response ${count}`,
        storySoFar: `Memory ${count}`,
        updates: [
          {
            type: 'event',
            description: `Event ${count}`,
            eventType: 'diplomacy',
            year: 1939 + count,
          },
        ],
      },
    });
  });
  await startCampaign(page);
  await selectTimeStep(page);
  for (let n = 1; n <= 2; n++) {
    await page
      .getByRole('button', { name: /^advance$/i })
      .first()
      .click();
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText(`Response ${n}`, { exact: true })
    ).toBeVisible();
  }
  await page
    .getByRole('button', { name: /^advance$/i })
    .first()
    .click();
  await expect.poll(() => count).toBe(3);
  await showPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1940:/ }).click();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByText('Rewound to Year 1940.', { exact: true })).toHaveCount(0);
  release();
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Response 3', { exact: true })
  ).toBeVisible();
  await saveCampaign(page);
  const save = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves') || '[]')[0]
  );
  expect(save.storySoFar).toBe('Memory 3');
  expect(save.gameState.timeline.at(-1).parentSnapshotId).toBe(save.gameState.timeline[1].id);
});

test('explicit empty summary survives a later rewind and reload', async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/turn', async (route) => {
    requests.push(route.request().postDataJSON());
    const n = requests.length;
    await route.fulfill({
      json: {
        message: `Empty-check response ${n}`,
        storySoFar: n === 2 ? '' : `Memory ${n}`,
        updates: [
          { type: 'event', description: `Event ${n}`, eventType: 'diplomacy', year: 1939 + n },
        ],
      },
    });
  });
  await startCampaign(page);
  await selectTimeStep(page);
  for (let n = 1; n <= 3; n++) {
    await page
      .getByRole('button', { name: /^advance$/i })
      .first()
      .click();
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText(`Empty-check response ${n}`, { exact: true })
    ).toBeVisible();
  }
  expect(requests[2].storySoFar).toBe('');
  await showPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1941:/ }).click();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  await showPanel(page, 'Orders');
  await saveCampaign(page);
  await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
  await page.reload();
  await showPanel(page, 'Orders');
  await page
    .getByRole('button', { name: /^advance$/i })
    .first()
    .click();
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Empty-check response 4', { exact: true })
  ).toBeVisible();
  expect(requests[3].storySoFar).toBe('');
});

test('advisor retries only on request and remembers only complete exchanges', async ({ page }) => {
  const requests: { question: string; history: unknown[] }[] = [];
  await page.route('**/api/advisor', async (route) => {
    requests.push(route.request().postDataJSON());
    switch (requests.length) {
      case 1:
        return route.fulfill({ status: 502, json: { advice: 'Gateway fallback' } });
      case 2:
        return route.abort();
      case 3:
        return route.fulfill({ body: '<html>' });
      case 4:
        return route.fulfill({ json: {} });
      case 5:
        return route.fulfill({ json: { advice: '   ' } });
      case 6:
        return route.fulfill({ json: { advice: {} } });
      case 7:
        return route.fulfill({ json: { advice: 'Build reserves.' } });
      case 8:
        return route.fulfill({ json: { error: 'Unavailable', advice: 'Fallback' } });
      default:
        return route.fulfill({ json: { advice: 'Support farmers.' } });
    }
  });
  await startCampaign(page);
  await showPanel(page, 'Advisor');
  const open = page.getByRole('button', { name: 'Open Strategic Advisor' });
  await open.click();
  const input = page.getByPlaceholder('Ask your advisor...');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  const question = 'How should we prepare for winter?';
  await input.fill(question);
  await input.press('Enter');
  for (let attempt = 1; attempt <= 6; attempt++) {
    await expect(retry).toBeInViewport();
    await expect(input).toBeEditable();
    await expect(input).toHaveValue(question);
    await expect(page.getByText(/Your advisor awaits your questions/)).toBeVisible();
    expect(requests).toHaveLength(attempt);
    await retry.click();
  }
  await expect(page.getByText('Build reserves.')).toBeVisible();
  await expect(input).toHaveValue('');
  expect(requests).toHaveLength(7);
  for (const request of requests) {
    expect(request.question).toBe(question);
    expect(request.history).toEqual([]);
  }
  await page.getByRole('button', { name: 'Economy', exact: true }).click();
  await expect(retry).toBeVisible();
  await expect(input).toHaveValue(requests[7].question);
  await page.getByRole('button', { name: 'Close advisor' }).click();
  await saveCampaign(page);
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves')!)[0].gameState.advisorHistory
  );
  const history = [
    { role: 'user', content: question },
    { role: 'advisor', content: 'Build reserves.' },
  ];
  expect(saved).toMatchObject(history);
  await showPanel(page, 'Advisor');
  await open.click();
  await expect(input).toHaveValue(requests[7].question);
  await input.fill('What about crops?');
  await expect(retry).toHaveCount(0);
  await input.press('Enter');
  await expect(page.getByText('Support farmers.')).toBeVisible();
  expect(requests).toHaveLength(9);
  expect(requests[8]).toMatchObject({ question: 'What about crops?', history });
});

test('a pending advisor request cannot be duplicated or cross campaigns', async ({ page }) => {
  let calls = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/advisor', async (route) => {
    calls++;
    await pending;
    await route.fulfill({ json: { advice: 'Old advice.' } });
  });
  await startCampaign(page);
  await showPanel(page, 'Advisor');
  const open = page.getByRole('button', { name: 'Open Strategic Advisor' });
  await open.click();
  const input = page.getByPlaceholder('Ask your advisor...');
  await input.fill('Keep this draft');
  const quick = page.getByRole('button', { name: 'Economy', exact: true });
  await quick.evaluate((el: HTMLButtonElement) => {
    el.click();
    el.click();
  });
  await expect.poll(() => calls).toBe(1);
  await expect(quick).toBeDisabled();
  await expect(input).toBeDisabled();
  await expect(input).toHaveValue('Keep this draft');
  await page.getByRole('button', { name: 'Close advisor' }).click();
  await showPanel(page, 'Menu');
  await page.getByRole('button', { name: /^save & exit$/i }).click();
  await page.getByRole('button', { name: /^war World War II/ }).click();
  await page.getByRole('button', { name: 'United Kingdom', exact: true }).click();
  await page.getByRole('button', { name: 'Initialize Simulation' }).click();
  await showPanel(page, 'Advisor');
  await open.click();
  release();
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('');
  await expect(page.getByText('Old advice.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  expect(calls).toBe(1);
});

test('rewind waits for a pending advisor response before restoring context', async ({ page }) => {
  // Mobile CI can spend a minute navigating both rewind attempts before the final save.
  // Only extend the overall scenario budget. Keep the existing assertion deadlines.
  if (test.info().project.name === 'mobile') test.setTimeout(120_000);
  let turns = 0;
  let started = false;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/turn', async (route) => {
    turns++;
    await route.fulfill({
      json: {
        message: `Advisor-check turn ${turns}`,
        updates: [
          {
            type: 'event',
            description: `Event ${turns}`,
            eventType: 'diplomacy',
            year: 1939 + turns,
          },
        ],
      },
    });
  });
  await page.route('**/api/advisor', async (route) => {
    started = true;
    await pending;
    await route.fulfill({ json: { advice: 'Future advice response' } });
  });
  await startCampaign(page);
  await selectTimeStep(page);
  for (let n = 1; n <= 2; n++) {
    await page
      .getByRole('button', { name: /^advance$/i })
      .first()
      .click();
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText(`Advisor-check turn ${n}`, { exact: true })
    ).toBeVisible();
  }
  await showPanel(page, 'Advisor');
  await page.getByRole('button', { name: 'Open Strategic Advisor' }).click();
  await page.getByPlaceholder('Ask your advisor...').fill('What follows this future event?');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  await page.getByRole('button', { name: 'Close advisor' }).click();
  await showPanel(page, 'Orders');
  await showPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1940:/ }).click();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByText('Rewound to Year 1940.', { exact: true })).toHaveCount(0);
  release();
  await showPanel(page, 'Advisor');
  await page.getByRole('button', { name: 'Open Strategic Advisor' }).click();
  await expect(page.getByText('Future advice response', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close advisor' }).click();
  await showPanel(page, 'Orders');
  await showPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1940:/ }).click();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  await showPanel(page, 'Orders');
  await expect(page.getByText('Rewound to Year 1940.', { exact: true })).toBeVisible();
  await saveCampaign(page);
  const state = await page.evaluate(
    () => JSON.parse(localStorage.getItem('open_historia_saves') || '[]')[0].gameState
  );
  expect(state.advisorHistory).toEqual([]);
});

test('guest turns survive immediate reload and submit only unsent orders', async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/turn', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) await delayed;
    await route.fulfill({
      json:
        requests.length === 1
          ? {
              message: 'Harbor works approved.',
              storySoFar: 'The harbor has funding.',
              updates: [
                { type: 'event', eventType: 'economy', description: 'Grant received.' },
                { type: 'storyStep', stepId: 'poland-invasion', message: 'First milestone.' },
              ],
            }
          : { message: 'Progress reported.', updates: [] },
    });
  });
  await startCampaign(page);
  const id = new URL(page.url()).pathname.split('/').pop();
  const readSave = () =>
    page.evaluate(() => {
      const saves = JSON.parse(localStorage.getItem('open_historia_saves') || '[]');
      return saves.map(
        (s: { id: string; gameState: { pendingOrders: string[]; timeline: unknown[] } }) => ({
          id: s.id,
          pending: s.gameState.pendingOrders,
          timeline: s.gameState.timeline.length,
        })
      );
    });
  const input = page.getByRole('textbox', { name: /Enter orders/ });
  const advance = page.getByRole('button', { name: /^advance$/i }).first();
  const orders = page.getByRole('dialog', { name: 'Orders', exact: true });
  await input.fill('Fund the harbor');
  await input.press('Enter');
  await advance.click();
  await expect.poll(() => requests.length).toBe(1);
  await input.fill('Report progress');
  await input.press('Enter');
  await expect
    .poll(readSave)
    .toEqual([{ id, pending: ['Fund the harbor', 'Report progress'], timeline: 0 }]);
  release();
  await expect(orders.getByText('Harbor works approved.', { exact: true })).toBeVisible();
  // No polling for the new checkpoint. The player can reload as soon as they see the result.
  expect(await readSave()).toEqual([{ id, pending: ['Report progress'], timeline: 1 }]);
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(orders.getByText('Harbor works approved.', { exact: true })).toBeVisible();
  await advance.click();
  await expect(orders.getByText('Progress reported.', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({
    command: expect.stringContaining('Report progress'),
    storySoFar: 'The harbor has funding.',
    completedStepIds: ['poland-invasion'],
    events: [expect.objectContaining({ description: 'Grant received.' })],
  });
  expect(requests[1].command).not.toContain('Fund the harbor');
  expect(await readSave()).toEqual([{ id, pending: [], timeline: 1 }]);
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(orders.getByText('Progress reported.', { exact: true })).toBeVisible();
});

test('guest turn with full storage warns once and remains playable', async ({ page }) => {
  await startCampaign(page);
  await page.route('**/api/turn', (route) =>
    route.fulfill({ json: { message: 'Report ready.', updates: [] } })
  );
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'open_historia_saves') throw new DOMException('Full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await page
    .getByRole('button', { name: /^advance$/i })
    .first()
    .click();
  const orders = page.getByRole('dialog', { name: 'Orders', exact: true });
  await expect(orders.getByText('Report ready.', { exact: true })).toBeVisible();
  await expect(orders.getByText(/Could not save your changes/)).toBeVisible();
  await expect(orders.getByRole('textbox', { name: /Enter orders/ })).toBeEnabled();
});

test('guest turn with no readable response keeps its order for retry', async ({ page }) => {
  await startCampaign(page);
  await page.route('**/api/turn', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Upstream failed</p>' })
  );
  const input = page.getByRole('textbox', { name: /Enter orders/ });
  await input.fill('Fund the harbor');
  await input.press('Enter');
  await page
    .getByRole('button', { name: /^advance$/i })
    .first()
    .click();
  await expect(page.getByText(/returned no dispatch/)).toBeVisible();
  await expect(page.getByText('1 order queued')).toBeVisible();
});

test('malformed updates never consume an order, advance time or leak into a retry', async ({
  page,
}) => {
  const attempts: { command: string; storySoFar?: string; events: unknown[] }[] = [];
  const invalid = [
    {},
    [{ type: 'event', description: 'Partial update', eventType: 'economy' }, null],
    [{ type: 'owner', provinceName: 3, newOwnerId: 'player' }],
  ];
  await page.route('**/api/turn', async (route) => {
    const updates = invalid[attempts.length];
    attempts.push(route.request().postDataJSON());
    await route.fulfill({
      json: updates
        ? { message: 'Tentative dispatch.', updates, storySoFar: 'Invalid memory.' }
        : { message: 'Harbor funded.', updates: [] },
    });
  });
  await startCampaign(page);
  await selectTimeStep(page);
  const input = page.getByRole('textbox', { name: /Enter orders/ });
  const orders = page.getByRole('dialog', { name: 'Orders', exact: true });
  const advance = orders.getByRole('button', { name: /^advance$/i });
  await input.fill('Fund the harbor');
  await input.press('Enter');
  for (let index = 0; index < invalid.length; index++) {
    await advance.click();
    await expect(orders.getByText(/returned no dispatch/)).toHaveCount(index + 1);
    await expect(orders.getByText('1 order queued')).toBeVisible();
    await expect(orders.getByText(/Tentative dispatch|Partial update|Network Error/)).toHaveCount(
      0
    );
    await expect(page.locator('.campaign-hud b')).toHaveText('1939');
    await expect(advance).toBeEnabled();
  }
  await advance.click();
  await expect(orders.getByText('Harbor funded.', { exact: true })).toBeVisible();
  await expect(page.locator('.campaign-hud b')).toHaveText('1940');
  await expect(orders.getByText('No orders queued')).toBeVisible();
  expect(attempts).toHaveLength(invalid.length + 1);
  for (const attempt of attempts) {
    expect(attempt.command).toBe('ORDERS:\n1. Fund the harbor\n\nThen Advance time by 1y.');
    expect(attempt.storySoFar).not.toBe('Invalid memory.');
    expect(attempt.events).toEqual(attempts[0].events);
  }
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(orders.getByText('Harbor funded.', { exact: true })).toBeVisible();
  await expect(orders.getByText(/Tentative dispatch|Partial update/)).toHaveCount(0);
  await expect(orders.getByText('No orders queued')).toBeVisible();
});

test('a stale guest tab keeps the newer dispatch and continues from a separate URL', async ({
  page,
}) => {
  await startCampaign(page);
  await saveCampaign(page);
  const original = page.url();
  // Load through the URL so refocusing the stale tab exercises the auth refresh.
  await page.reload();
  await showPanel(page, 'Orders');
  const other = await page.context().newPage();
  await other.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<html></html>' })
  );
  await other.goto(original);
  await other.evaluate(() => {
    const key = 'open_historia_saves';
    const saves = JSON.parse(localStorage.getItem(key) || '[]');
    const current = saves.find(
      (s: { id: string }) => s.id === decodeURIComponent(location.pathname.split('/').pop() || '')
    );
    current.storySoFar = 'The other tab approved a new port.';
    current.guestRevision = 'other-tab';
    localStorage.setItem(key, JSON.stringify(saves));
  });
  // Better Auth throttles focus refetches for five seconds.
  await page.waitForTimeout(5200);
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await other.close();
  await page.waitForTimeout(2400);
  const input = page.getByRole('textbox', { name: /Enter orders/ });
  await input.fill('Survey the old port');
  await input.press('Enter');
  await input.fill('An unfinished second order');
  await expect(page.getByText(/saved in a separate copy/)).toBeVisible({ timeout: 10000 });
  await expect(input).toHaveValue('An unfinished second order');
  expect(page.url()).not.toBe(original);
  await page.reload();
  await showPanel(page, 'Orders');
  await expect(page.getByText('1 order queued')).toBeVisible();
  await page.goto(original);
  await showPanel(page, 'Orders');
  await expect(page.getByText('No orders queued')).toBeVisible();
  const story = await page.evaluate(() => {
    const saves = JSON.parse(localStorage.getItem('open_historia_saves') || '[]');
    return saves.find(
      (s: { id: string }) => s.id === decodeURIComponent(location.pathname.split('/').pop() || '')
    )?.storySoFar;
  });
  expect(story).toBe('The other tab approved a new port.');
});
