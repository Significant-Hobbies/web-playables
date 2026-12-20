import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:43187') return route.abort();
    if (url.pathname.includes('/api/auth/get-session')) return route.fulfill({ json: null });
    return route.continue();
  });
});

async function openPanel(page: import('@playwright/test').Page, name: string) {
  const active = page.locator('dialog[open]');
  if (await active.count()) await active.getByRole('button', { name: 'Back to the map' }).click();
  await page
    .getByRole('button', { name: name === 'Orders' ? /^Orders(?: \(\d+\))?$/ : name, exact: true })
    .click();
  await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible();
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
  { width: 844, height: 390 },
])
  test(`viewport game and modal controls at ${viewport.width}x${viewport.height}`, async ({
    page,
  }, testInfo) => {
    // iPhone's 3x pixel density is only representative at phone dimensions.
    test.skip(
      testInfo.project.name === 'mobile' && ![390, 844].includes(viewport.width),
      'Tablet and desktop sizes run in the desktop project; mobile uses phone dimensions.'
    );
    test.setTimeout(90000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let turns = 0;
    await page.route('**/api/turn', (route) =>
      route.fulfill({
        json: {
          message: `Delegation report ${++turns}.`,
          updates: [],
          storySoFar: 'An agreement is taking shape.',
        },
      })
    );
    await page.setViewportSize(viewport);
    await page.goto('/play');
    await page.getByRole('button', { name: /^war World War II/ }).click();
    await page.getByRole('button', { name: 'United Kingdom', exact: true }).click();
    await page.getByRole('button', { name: 'Initialize Simulation' }).click();
    await expect(page.getByRole('application')).toHaveAttribute('aria-busy', 'false', {
      timeout: 30000,
    });
    const fit = () =>
      page.evaluate(() => {
        const shell = document.querySelector('.campaign-shell')!;
        return (
          document.documentElement.scrollHeight <= innerHeight &&
          document.documentElement.scrollWidth <= innerWidth &&
          shell.scrollHeight <= innerHeight
        );
      });
    expect(await fit()).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('map.png') });
    for (const name of [
      'Journey',
      'Diplomacy',
      'Relations',
      'Advisor',
      'Timeline',
      'Menu',
      'Orders',
    ]) {
      await openPanel(page, name);
      await expect(
        page
          .getByRole('dialog', { name, exact: true })
          .getByRole('button', { name: 'Back to the map' })
      ).toBeInViewport();
      expect(await fit()).toBe(true);
      if (name === 'Journey' || name === 'Orders')
        await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
    }
    await openPanel(page, 'Orders');
    const input = page.getByRole('textbox', { name: /Enter orders/ });
    await input.fill('Send a diplomatic delegation.');
    await input.press('Enter');
    await expect(page.getByText('1 order queued')).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Orders' })
      .getByRole('button', { name: /^advance$/i })
      .click();
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText('Delegation report 1.', { exact: true })
    ).toBeVisible();
    await expect(page.getByText('No orders queued')).toBeVisible();
    await openPanel(page, 'Menu');
    await page.getByRole('button', { name: /^save$/i }).click();
    await openPanel(page, 'Orders');
    await expect(page.getByText('Game saved.', { exact: true })).toBeVisible();
    await page.reload();
    await openPanel(page, 'Orders');
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText('Delegation report 1.', { exact: true })
    ).toBeVisible();
    expect(await fit()).toBe(true);
    expect(errors.filter((message) => /TypeError|WebGL|layers\./i.test(message))).toEqual([]);
  });

async function beginCampaign(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /^war World War II/ }).click();
  await page.getByRole('button', { name: 'United Kingdom', exact: true }).click();
  await page.getByRole('button', { name: 'Initialize Simulation' }).click();
  await expect(page.getByRole('application')).toBeVisible();
}

test('save and exit starts the next campaign on the map', async ({ page }) => {
  await page.goto('/play');
  await beginCampaign(page);
  await openPanel(page, 'Menu');
  await page.getByRole('button', { name: /^save & exit$/i }).click();
  await beginCampaign(page);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Campaign controls' })).toBeVisible();
});

test('branched timeline targets remain separate inside the modal after reload', async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  let turn = 0;
  await page.route('**/api/turn', (route) =>
    route.fulfill({
      json: {
        message: `Branch report ${++turn}.`,
        updates: [
          {
            type: 'event',
            description: `Delegation ${turn}`,
            eventType: 'diplomacy',
            year: 1939 + turn,
          },
        ],
        storySoFar: `Campaign memory ${turn}.`,
      },
    })
  );
  await page.goto('/play');
  await beginCampaign(page);
  await openPanel(page, 'Menu');
  await page.getByRole('combobox').selectOption('1y');
  await openPanel(page, 'Orders');
  for (let n = 1; n <= 2; n++) {
    await page
      .getByRole('dialog', { name: 'Orders' })
      .getByRole('button', { name: /^advance$/i })
      .click();
    await expect(
      page
        .getByRole('dialog', { name: 'Orders', exact: true })
        .getByText(`Branch report ${n}.`, { exact: true })
    ).toBeVisible();
  }
  await openPanel(page, 'Timeline');
  await page.getByRole('button', { name: /^Turn 1940:/ }).click();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  await openPanel(page, 'Orders');
  await page
    .getByRole('dialog', { name: 'Orders' })
    .getByRole('button', { name: /^advance$/i })
    .click();
  await expect(
    page
      .getByRole('dialog', { name: 'Orders', exact: true })
      .getByText('Branch report 3.', { exact: true })
  ).toBeVisible();
  await openPanel(page, 'Menu');
  await page.getByRole('button', { name: /^save$/i }).click();
  await page.reload();
  await openPanel(page, 'Timeline');
  for (const width of testInfo.project.name === 'mobile' ? [390] : [768, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const nodes = page.getByRole('button', { name: /^Turn 194[01]:/ });
    await expect(nodes).toHaveCount(3);
    const boxes = await nodes.evaluateAll((elements) =>
      elements.map((element) => {
        const r = element.getBoundingClientRect();
        return {
          x: r.x,
          y: r.y,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        };
      })
    );
    for (const [index, a] of boxes.entries()) {
      expect(a.width).toBeGreaterThanOrEqual(44);
      expect(a.height).toBeGreaterThanOrEqual(44);
      for (const b of boxes.slice(index + 1))
        expect(a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y).toBe(false);
    }
    for (let n = 0; n < 3; n++) {
      await nodes.nth(n).click();
      await expect(page.getByText('Turn Replay', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    await page.screenshot({ path: testInfo.outputPath(`branch-${width}.png`) });
  }
});

test('sample difficulty stays visible before launch on short phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/play');
  await page.getByRole('button', { name: /Start exploring/i }).click();
  await page.getByRole('button', { name: 'United Kingdom', exact: true }).click();
  const summary = page.locator('header').getByText(/^Difficulty ·/);
  const launch = page.getByRole('button', { name: 'Initialize Simulation' });
  await expect(summary).toHaveText('Difficulty · Hardcore');
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(launch).toBeInViewport({ ratio: 1 });
  const easy = page.getByRole('button', { name: /Easy/ });
  await easy.click();
  await expect(easy).toHaveAttribute('aria-pressed', 'true');
  await expect(summary).toHaveText('Difficulty · Easy');
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(launch).toBeEnabled();
});

test('short phone setup keeps nations reachable and accepts complete years', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/play');
  await page.getByRole('button', { name: /^war World War II/ }).click();
  const nation = page.getByRole('button', { name: 'United Kingdom', exact: true });
  await expect(nation).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      nation.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        );
      })
    )
    .toBe(true);
  await nation.click();
  await expect(nation).toHaveAttribute('aria-pressed', 'true');
  const start = page.getByRole('button', { name: 'Initialize Simulation' });
  const year = page.getByLabel('Start Year', { exact: true });
  await year.fill('');
  await expect(page.getByRole('button', { name: 'Check Start Year' })).toBeDisabled();
  await expect(page.getByRole('alert').filter({ hasText: 'whole year' })).toBeVisible();
  await year.pressSequentially('1955');
  await expect(year).toBeFocused();
  await expect(year).toHaveValue('1955');
  await year.fill('19.5');
  await expect(page.getByRole('button', { name: 'Check Start Year' })).toBeDisabled();
  await year.fill('-44');
  await expect(year).toHaveValue('-44');
  await expect(start).toBeEnabled();
  await year.fill('1955');
  await start.click();
  await expect(page.getByRole('application')).toHaveAttribute('aria-busy', 'false', {
    timeout: 30000,
  });
  await expect(page.locator('.campaign-hud b').first()).toContainText('1955');
});

test('a returning player can read the latest dispatch and reopen Orders from the map', async ({
  page,
}, testInfo) => {
  const phone = testInfo.project.name === 'mobile';
  const report = `The harbor is open. ${'Cargo ships are arriving. '.repeat(30)}`;
  let requests = 0;
  await page.route('**/api/turn', (route) => {
    requests++;
    return route.fulfill({ json: { message: report, updates: [] } });
  });
  await page.goto('/play');
  await beginCampaign(page);
  const council = page.getByRole('complementary', { name: 'Your council', includeHidden: true });
  if (phone) await expect(page.locator('.council-dispatch')).toBeHidden();
  await openPanel(page, 'Orders');
  await page.getByRole('button', { name: /^advance$/i }).click();
  await expect(page.locator('dialog[open]')).toContainText('The harbor is open.');
  await openPanel(page, 'Menu');
  await page.getByRole('button', { name: /^save & exit$/i }).click();
  await page.getByRole('button', { name: /^Resume .*Year/ }).click();
  await expect(council).toBeVisible();
  await expect(council).toContainText('The harbor is open.');
  const sizes = phone
    ? [
        [320, 568],
        [390, 844],
      ]
    : [
        [600, 650],
        [768, 1024],
        [1440, 900],
      ];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await expect(council).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(() =>
        council.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const dock = document.querySelector('.campaign-dock')?.getBoundingClientRect();
          const goal = document.querySelector('.campaign-objective')?.getBoundingClientRect();
          if (!dock || !goal) return false;
          return box.bottom < dock.top && box.top > goal.bottom && el.scrollWidth <= el.clientWidth;
        })
      )
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`recap-${width}.png`) });
  }
  await council.getByRole('button', { name: 'Issue the next order' }).press('Enter');
  await expect(page.getByRole('dialog', { name: 'Orders', exact: true })).toContainText(
    'The harbor is open.'
  );
  expect(requests).toBe(1);
});

test('Back to scenarios restores the filtered card without trapping later choices', async ({
  page,
}) => {
  await page.goto('/play');
  const history = page.getByRole('button', { name: /^Historical/i });
  await history.click();
  const grid = page.locator('.scenario-grid-scroll');
  const viking = grid.getByRole('button', { name: /The Viking Age/ });
  await viking.click();
  await page.getByRole('button', { name: 'Back to scenarios' }).click();
  await expect(history).toHaveAttribute('aria-pressed', 'true');
  await expect(viking).toBeFocused();
  await expect(viking).toBeInViewport({ ratio: 0.98 });
  await page.getByRole('button', { name: /^Modern/i }).click();
  await expect(viking).toHaveCount(0);
  const next = grid.getByRole('button').first();
  await expect(next).toBeInViewport();
  await next.click();
  await page.getByRole('button', { name: 'Back to scenarios' }).click();
  await expect(next).toBeFocused();
  await page.reload();
  await expect(grid).toHaveAttribute('data-category', 'all');
});
