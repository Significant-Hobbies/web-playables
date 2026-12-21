import { expect, test } from '@playwright/test';

test('signed-in players can select a guest campaign without obscuring the title', async ({
  page,
}) => {
  const user = { id: 'fixture', name: 'Guest tester', email: 'guest@example.invalid' };
  const requests: string[][] = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:43187') return route.abort();
    if (url.pathname === '/api/auth/get-session' || url.pathname === '/api/player') {
      return route.fulfill({
        json: { user, session: { userId: user.id, id: 'test' }, csrfToken: 'fixture' },
      });
    }
    if (url.pathname === '/api/saves') return route.fulfill({ json: { saves: [] } });
    if (url.pathname === '/api/saves/upload') {
      const { saves } = route.request().postDataJSON();
      requests.push(saves.map((s: { id: string }) => s.id));
      return route.fulfill({ json: { uploaded: saves.length, alreadyPresent: 0, conflicts: [] } });
    }
    return url.pathname.startsWith('/api/') ? route.abort() : route.continue();
  });
  const raw = JSON.stringify(
    Array.from({ length: 31 }, (_, i) => ({
      id: `save_${i}`,
      timestamp: 1700000000000 - i * 60000,
      gameConfig: { playerNationId: 'GBR', difficulty: 'normal', scenario: 'World War II' },
      gameState: { turn: 1939 + i },
      version: '3.2.0',
      logs: [],
      events: [],
    }))
  );
  await page.addInitScript((value) => localStorage.setItem('open_historia_saves', value), raw);
  await page.goto('/play');
  const trigger = page.getByRole('button', { name: /^upload saves$/i });
  await expect(trigger).toBeVisible();
  await expect(page.getByText(/upload local saves/i)).toBeVisible();
  const title = page.getByRole('heading', { name: 'OPEN HISTORIA', exact: true });
  await expect
    .poll(async () => {
      const box = await trigger.boundingBox();
      const heading = await title.boundingBox();
      return Boolean(box && heading && box.y + box.height <= heading.y);
    })
    .toBe(true);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Upload guest campaigns' });
  const boxes = dialog.getByRole('checkbox');
  await expect(boxes).toHaveCount(31);
  const submit = dialog.getByRole('button', { name: /upload selected/i });
  await expect(submit).toBeDisabled();
  await boxes.last().check();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(requests).toEqual([]);
  await trigger.click();
  await boxes.last().check();
  await page.evaluate(() => localStorage.setItem('open_historia_saves', '[]'));
  await submit.click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Guest campaigns changed' })
  ).toBeVisible();
  expect(requests).toEqual([]);
  await page.evaluate((value) => localStorage.setItem('open_historia_saves', value), raw);
  await trigger.click();
  await boxes.last().check();
  await submit.click();
  await expect(page.getByRole('status').filter({ hasText: '1 uploaded' })).toBeVisible();
  expect(requests).toEqual([['save_30']]);
  expect(await page.evaluate(() => localStorage.getItem('open_historia_saves'))).toBe(raw);
});
