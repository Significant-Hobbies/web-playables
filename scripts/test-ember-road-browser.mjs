import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  beginBattle,
  initialState as freshState,
  heroStats,
  startRun,
  validState,
} from "../games/ember-road/src/model.ts";
import { questBoard } from "../games/ember-road/src/quests.ts";
import { createSiteServer } from "./serve-site.mjs";

function initialState(seed) {
  const state = freshState(seed);
  delete state.meta.progression;
  Object.assign(state.adventures.discoveries, {
    mira: true,
    cinder: true,
    whirlwind: true,
    daily: true,
    weekly: true,
  });
  return state;
}
const storageKey = "save:ember-road:v1";
test("Ember Road Fleet camp, grouped combat, powers and durable saves", {
  timeout: 120000,
}, async () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const require = createRequire(join(root, "networked-games/open-historia/package.json"));
  const { chromium } = require("@playwright/test");
  const evidence = process.env.EMBER_ROAD_EVIDENCE_DIR || join(tmpdir(), "ember-road-web-evidence");
  await mkdir(evidence, { recursive: true });
  const server = createSiteServer(join(root, "games/ember-road/dist/web"));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
      (existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        : undefined),
  });
  const errors = [],
    external = [],
    result = {};
  async function context(raw) {
    const c = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    if (raw)
      await c.addInitScript(
        ({ key, raw, expectedOrigin }) => {
          if (location.origin !== expectedOrigin) return;
          if (!localStorage.getItem(key)) localStorage.setItem(key, raw);
        },
        { key: storageKey, raw, expectedOrigin: origin },
      );
    await c.addInitScript(() => {
      window.__draws = {
        hero: 0,
        foe: 0,
        companion: 0,
        pet: 0,
        archer: 0,
        arrows: 0,
        group: false,
        backdrops: 0,
      };
      let frame = {};
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      const move = CanvasRenderingContext2D.prototype.moveTo;
      CanvasRenderingContext2D.prototype.clearRect = function (...args) {
        if (this.canvas.id === "world") {
          if (frame.hero && frame.companion && frame.pet && frame.foe && frame.archer)
            window.__draws.group = true;
          frame = {};
        }
        return clear.apply(this, args);
      };
      CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
        if (this.canvas.id === "world") {
          let key;
          if (/\/toon-roads-/.test(image.src || "")) window.__draws.backdrops++;
          if (/\/toon-knight-/.test(image.src || "")) key = "hero";
          if (/\/toon-enemies-/.test(image.src || "")) key = "foe";
          if (/\/toon-pets-/.test(image.src || "")) key = "pet";
          if (/\/toon-(party|walk)-/.test(image.src || ""))
            key = args[1] > image.naturalHeight * 0.7 ? "archer" : "companion";
          if (key) {
            window.__draws[key]++;
            frame[key] = true;
          }
        }
        return draw.call(this, image, ...args);
      };
      CanvasRenderingContext2D.prototype.moveTo = function (x, y) {
        if (this.canvas.id === "world" && x === -22 && y === 0) window.__draws.arrows++;
        return move.call(this, x, y);
      };
    });
    c.on("page", (p) => {
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (!r.url().startsWith(origin) && !/^(data|blob):/.test(r.url())) external.push(r.url());
      });
    });
    return c;
  }
  async function ready(page, skipOpening = true) {
    await page.goto(`${origin}/?campaign=1`);
    await page.waitForFunction(
      () => !document.getElementById("save-status")?.textContent.includes("Loading"),
    );
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    if (skipOpening && (await page.locator("#skip-prologue").isVisible())) {
      await page.locator("#skip-prologue").click();
      const resume = page.locator("#start");
      if ((await resume.isVisible()) && /^RESUME/.test(await resume.innerText()))
        await resume.click();
    }
  }
  async function stored(page) {
    return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), storageKey);
  }
  async function chooseDiscoveryTrail(page) {
    const route = page.locator(
      '.decision--route[open] [data-route="rescue"], .decision--route[open] [data-route="shrine"], .decision--route[open] [data-route="tracks"]',
    );
    if (!(await route.count())) return false;
    assert.equal(await route.count(), 1, "Each fork offers one explicit discovery trail");
    await route.click();
    return true;
  }
  async function answerThreat(page) {
    await page.evaluate(() => {
      if (document.querySelector("dialog[open]")) return;
      const bar = [...document.querySelectorAll("progress")].find((node) =>
        /windup/.test(node.getAttribute("aria-label") || ""),
      );
      const remaining = bar ? bar.max - bar.value : null;
      const brace = document.querySelector('[aria-label="Brace W"]');
      const breakthrough = document.querySelector('[aria-label="Breakthrough E"]');
      if (brace && !brace.disabled && remaining > 0 && remaining < 0.55) brace.click();
      if (
        breakthrough &&
        !breakthrough.disabled &&
        /curse|shield|shot/i.test(bar?.getAttribute("aria-label") || "")
      )
        breakthrough.click();
    });
  }
  async function fixture(state) {
    assert(validState(state), "Fixture uses the real state validator");
    return JSON.stringify({ version: 5, savedAt: Date.now(), state });
  }
  async function assertCampActors(page) {
    const actors = await page.locator(".chapter-hub .toon-actor").evaluateAll(async (nodes) =>
      Promise.all(
        nodes.map(async (el) => {
          const style = getComputedStyle(el),
            rect = el.getBoundingClientRect();
          const match = style.backgroundImage.match(/url\(["']?(.*?)["']?\)/);
          const image = new Image();
          image.src = match?.[1] || "";
          await image.decode();
          return {
            visible: rect.width > 0 && rect.height > 0 && style.visibility !== "hidden",
            loaded: image.naturalWidth > 0,
          };
        }),
      ),
    );
    assert.equal(actors.length, 3, "Camp shows exactly Rook, companion and pet");
    assert(
      actors.every((a) => a.visible && a.loaded),
      "Visible camp actors use decoded real sprite assets",
    );
    assert.equal(
      await page.locator(".chapter-hub .enemy").count(),
      0,
      "Camp has no visible phantom foes",
    );
  }
  async function openCollection(page, label) {
    if (await page.locator(".collection-dialog[open]").count()) await page.keyboard.press("Escape");
    await page
      .locator(".game-dock")
      .getByRole("button", { name: label === "Companions" ? "Company" : label, exact: true })
      .click();
    await page.waitForFunction(() => {
      const dialog = document.querySelector(".collection-dialog[open]");
      return dialog && Number(getComputedStyle(dialog).opacity) === 1;
    });
  }
  async function depart(page) {
    await page.locator("#start").click();
    await page.locator("#depart").click();
  }
  try {
    for (const member of ["mira", "cinder"]) {
      const arrival = freshState(42);
      arrival.meta.experience.introSeen = true;
      for (const key of Object.keys(arrival.meta.experience.lessons))
        arrival.meta.experience.lessons[key] = true;
      arrival.meta.unlockedChapter = member === "mira" ? 2 : 3;
      if (member === "cinder")
        Object.assign(arrival.adventures.discoveries, { mira: false, whirlwind: true });
      assert(startRun(arrival, arrival.meta.unlockedChapter));
      arrival.run.cleared = member === "mira" ? 3 : 9;
      arrival.phase = { kind: "route", at: arrival.run.cleared };
      if (member === "cinder")
        arrival.run.context.routes = [
          { at: 3, path: "spring" },
          { at: 6, path: "shrine" },
        ];
      const arrivalContext = await context(await fixture(arrival));
      const arrivalPage = await arrivalContext.newPage();
      await arrivalPage.addInitScript(() => {
        window.progressSignals = [];
        window.playablesProgress = (...args) => window.progressSignals.push(args);
      });
      await ready(arrivalPage);
      assert.deepEqual(await arrivalPage.evaluate(() => window.progressSignals), []);
      await arrivalPage
        .locator(`[data-route="${member === "mira" ? "rescue" : "tracks"}"]`)
        .click();
      assert.deepEqual(await arrivalPage.evaluate(() => window.progressSignals), [[]]);
      const title = member === "mira" ? "Mira joins the company." : "Cinder joins the company.";
      await arrivalPage.getByRole("dialog", { name: title, exact: true }).waitFor();
      if (member === "cinder")
        assert.equal(
          await arrivalPage
            .getByRole("dialog", { name: title, exact: true })
            .getByText(/pair Cinder with Mira/)
            .count(),
          0,
          "Cinder's solo introduction does not assume Mira was rescued",
        );
      const first = await stored(arrivalPage);
      assert.equal(first.state.adventures.discoveries[member], true);
      await arrivalPage.waitForTimeout(2200);
      assert.equal(
        (await stored(arrivalPage)).state.run.time,
        first.state.run.time,
        "A new companion introduction pauses the journey",
      );
      await arrivalPage.screenshot({ path: join(evidence, `arrival-${member}.png`) });
      await arrivalPage.getByRole("button", { name: "Continue the journey", exact: true }).click();
      await arrivalPage
        .getByRole("dialog", { name: title, exact: true })
        .waitFor({ state: "hidden" });
      await arrivalPage.reload();
      await arrivalPage.waitForFunction(
        () => !document.querySelector("#save-status")?.textContent.includes("Loading"),
      );
      assert.equal(
        await arrivalPage.locator(".company-arrival[open]").count(),
        0,
        "Earned discoveries do not replay on load",
      );
      assert.equal((await stored(arrivalPage)).state.adventures.discoveries[member], true);
      await arrivalContext.close();
    }
    const originContext = await context();
    await originContext.addInitScript(() => {
      window.__audioContexts = [];
      window.__audioLoops = 0;
      const Original = window.AudioContext;
      window.AudioContext = class extends Original {
        constructor(...args) {
          super(...args);
          window.__audioContexts.push(this);
          const create = this.createBufferSource.bind(this);
          this.createBufferSource = () => {
            const source = create();
            const start = source.start.bind(source);
            source.start = (...values) => {
              if (source.loop) window.__audioLoops++;
              return start(...values);
            };
            return source;
          };
        }
      };
    });
    const originPage = await originContext.newPage();
    await ready(originPage, false);
    await originPage.getByRole("dialog", { name: "How the journey began" }).waitFor();
    assert(await originPage.getByText("The valley went dark.", { exact: true }).isVisible());
    assert.equal(
      await originPage.evaluate(() => window.__audioContexts.length),
      0,
      "Opening is silent before a gesture",
    );
    await originPage.screenshot({ path: join(evidence, "origin-story-1440.png") });
    assert.equal(await originPage.evaluate(() => document.activeElement?.id), "prologue-next");
    await originPage.keyboard.press("Enter");
    assert(await originPage.getByText("A promise worth keeping.", { exact: true }).isVisible());
    await originPage.waitForFunction(() => document.activeElement?.id === "prologue-next");
    await originPage.keyboard.press("Enter");
    assert(await originPage.getByText("One brave first step.", { exact: true }).isVisible());
    await originPage.waitForFunction(() => document.activeElement?.id === "prologue-next");
    await originPage.keyboard.press("Enter");
    await originPage.waitForFunction(() => window.__audioLoops === 2);
    assert.equal(await originPage.evaluate(() => window.__audioContexts.length), 1);
    await originPage.getByRole("button", { name: "Brace W", exact: true }).waitFor();
    assert(
      await originPage.getByRole("button", { name: "Breakthrough E", exact: true }).isVisible(),
    );
    assert.equal(
      await originPage.locator(":is(.cast-skill, .command-skill)").count(),
      0,
      "Fresh Rook has not earned an active skill",
    );
    assert.equal(
      await originPage.evaluate(() => window.__draws.companion),
      0,
      "Fresh Rook begins without a companion",
    );
    assert.equal(
      await originPage.evaluate(() => window.__draws.pet),
      0,
      "Fresh Rook begins without a pet",
    );
    await originPage.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.meta.experience.lessons.battle,
      storageKey,
    );
    for (let wait = 0; wait < 70; wait++) {
      if (await originPage.locator(":is(.cast-skill, .command-skill):not(:disabled)").count())
        break;
      await answerThreat(originPage);
      await chooseDiscoveryTrail(originPage);
      const choice = originPage.locator(".decision--choice[open] [data-perk]").first();
      if (await choice.count()) await choice.click();
      await originPage.waitForTimeout(500);
    }
    await originPage.waitForFunction(
      () =>
        !document.querySelector(":is(.cast-skill, .command-skill)")?.disabled &&
        !!document.querySelector(":is(.cast-skill, .command-skill)"),
    );
    await originPage.keyboard.press("q");
    await originPage.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.meta.experience.lessons.skill,
      storageKey,
    );
    await originPage.locator("#settings-toggle").click();
    await originPage.getByRole("switch", { name: "Background music", exact: true }).click();
    await originPage.waitForFunction(
      (key) =>
        JSON.parse(localStorage.getItem(key)).state.meta.experience.audio.musicEnabled === false,
      storageKey,
    );
    const firstSaved = await stored(originPage);
    assert(firstSaved.state.meta.experience.introSeen);
    assert.equal(firstSaved.state.meta.experience.audio.musicEnabled, false);
    const pausedRun = structuredClone(firstSaved.state.run);
    await originPage.getByRole("button", { name: "Watch the opening", exact: true }).click();
    await originPage.getByRole("dialog", { name: "How the journey began" }).waitFor();
    assert.equal(
      await originPage.locator(".opening-mira").count(),
      firstSaved.state.adventures.discoveries.mira ? 1 : 0,
      "Replay respects the company unlock",
    );
    assert.equal(
      await originPage.locator(".opening-cinder").count(),
      firstSaved.state.adventures.discoveries.cinder ? 1 : 0,
      "Replay respects the pet unlock",
    );
    assert.deepEqual(
      (await stored(originPage)).state.run,
      pausedRun,
      "The running journey stays frozen under the replayed opening",
    );
    await originPage.locator("#skip-prologue").click();
    assert.match(await originPage.locator("#start").innerText(), /^RESUME/);
    const heldRun = (await stored(originPage)).state.run;
    assert.equal(heldRun.chapter, pausedRun.chapter);
    assert.equal(heldRun.cleared, pausedRun.cleared);
    assert.deepEqual(heldRun.perks, pausedRun.perks);
    await originPage.waitForTimeout(2600);
    assert.deepEqual(
      (await stored(originPage)).state.run,
      heldRun,
      "The whole run stays frozen beyond a normal autosave interval until explicit Resume",
    );
    await originPage.reload();
    await originPage.waitForFunction(
      () => !document.getElementById("save-status")?.textContent.includes("Loading"),
    );
    assert.equal(await originPage.locator(".story-opening[open]").count(), 0);
    assert.equal((await stored(originPage)).state.meta.experience.audio.musicEnabled, false);
    result.storyOpeningGuidanceAndAudioPreferences = true;
    await originContext.close();
    const c = await context(await fixture(initialState()));
    const page = await c.newPage();
    await ready(page);
    await page.waitForFunction(
      () =>
        document.querySelector(".camp-world")?.complete &&
        document.querySelector(".camp-world").naturalWidth > 0,
    );
    await assertCampActors(page);
    assert.equal(
      (await page.locator('[data-slot="button"]').count()) > 10,
      true,
      "Actual Fleet controls render",
    );
    for (const viewport of [
      { width: 1440, height: 1000 },
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      assert(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.documentElement.scrollHeight <= innerHeight,
        ),
        `No document overflow at ${viewport.width}`,
      );
      assert(
        await page.locator("#start").evaluate((button) => {
          const r = button.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
        }),
        `Begin action is visible without scrolling at ${viewport.width}x${viewport.height}`,
      );
      await page.screenshot({ path: join(evidence, `camp-${viewport.width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openCollection(page, "Pets");
    assert(
      await page.locator('[data-equip="pet:hound"]').isDisabled(),
      "Chapter-locked pets cannot equip",
    );
    await page.keyboard.press("Escape");
    await depart(page);
    await page.waitForFunction(() => window.__draws.backdrops > 0);
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 768, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      assert(
        await page.locator("#world").evaluate((canvas) => {
          const row = canvas
            .getContext("2d")
            .getImageData(0, canvas.height - 1, canvas.width, 1).data;
          for (let i = 3; i < row.length; i += 4) if (row[i] !== 255) return false;
          return true;
        }),
        `Actual atlas covers the bottom pixel row at ${viewport.width}x${viewport.height}`,
      );
      assert(
        await page.evaluate(() => {
          const world = document.querySelector("#world").getBoundingClientRect();
          const hud = document.querySelector(".battle-status").getBoundingClientRect();
          const belt = document.querySelector(".toon-shell > .powers-belt").getBoundingClientRect();
          return (
            world.bottom <= hud.top + 1 && hud.bottom <= innerHeight && belt.bottom <= innerHeight
          );
        }),
        "Combat controls own a complete bottom rail outside the battlefield",
      );
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator("#pause").click();
    await page.getByRole("dialog", { name: "The road can wait.", exact: true }).waitFor();
    const paused = await page.locator("#world").evaluate((c) => c.toDataURL());
    await page.waitForTimeout(400);
    assert.equal(
      paused,
      await page.locator("#world").evaluate((c) => c.toDataURL()),
      "Pause freezes the actual canvas pixels, independently of the composited dialog",
    );
    await page.screenshot({ path: join(evidence, "paused-1440.png") });
    await page.getByRole("button", { name: "Resume journey", exact: true }).click();
    await page.waitForFunction(() => window.__draws.group && window.__draws.arrows > 0, null, {
      timeout: 10000,
    });
    result.groupedFrontRearCompanionPetAndArrows = await page.evaluate(() => window.__draws);
    await page.screenshot({ path: join(evidence, "battle-1440.png") });
    await page.locator(".decision--choice[open]").waitFor({ timeout: 30000 });
    assert.equal(
      await page.locator(".decision--choice[open] .perk-art").count(),
      3,
      "Every offered oath has its own game illustration",
    );
    const beforeSkip = await stored(page);
    const originalOptions = await page
      .locator("[data-oath]")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.oath));
    await page.locator("[data-reroll]").click();
    await page.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.phase.rerolls === 0,
      storageKey,
    );
    const options = await page
      .locator("[data-oath]")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.oath));
    assert(
      options.every((id) => !originalOptions.includes(id)),
      "Refresh offers different eligible powers",
    );
    assert.deepEqual(
      (await stored(page)).state.run.perks,
      beforeSkip.state.run.perks,
      "Refresh grants no oath",
    );
    assert.deepEqual(
      (await stored(page)).state.quests,
      beforeSkip.state.quests,
      "Refresh grants no quest progress",
    );
    await page.reload();
    await page.locator(".decision--choice[open]").waitFor();
    assert(
      await page.locator("[data-reroll]").isDisabled(),
      "A used refresh stays used after reload",
    );
    assert.deepEqual(
      await page.locator("[data-oath]").evaluateAll((nodes) => nodes.map((n) => n.dataset.oath)),
      options,
    );
    const chip = page.locator(".decision--choice[open] .power-chip").first();
    await chip.hover();
    await page.locator(".power-tooltip:popover-open").waitFor();
    await chip.click();
    assert(
      await page.locator(".power-tooltip:popover-open").isVisible(),
      "Power details remain visible above the choice dialog",
    );
    await chip.press("Enter");
    assert.equal(await page.locator(".power-tooltip:popover-open").count(), 0);
    await chip.press("Enter");
    assert.equal(await page.locator(".power-tooltip:popover-open").count(), 1);
    await chip.press("Escape");
    assert.equal(await page.locator(".power-tooltip:popover-open").count(), 0);
    assert.equal(await page.locator(".decision--choice[open]").count(), 1);
    await page.mouse.move(10, 10);
    assert(
      (
        await page
          .locator(".power-tooltip[popover]:not(:popover-open)")
          .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).display))
      ).every((display) => display === "none"),
      "Closed Fleet power tooltip cards never remain in layout",
    );
    await page.locator(".choice-tools").getByRole("button", { name: "Current stats" }).click();
    const statsDialog = page.getByRole("dialog", { name: "Current stats", exact: true });
    assert(await statsDialog.getByText("Critical chance", { exact: true }).isVisible());
    await page.getByRole("button", { name: "Close Current stats", exact: true }).click();
    await page.locator(".choice-tools").getByRole("button", { name: "Current powers" }).click();
    assert(
      await page
        .getByRole("dialog", { name: "Current powers", exact: true })
        .getByText("Whirlwind", { exact: true })
        .isVisible(),
    );
    await page.getByRole("button", { name: "Close Current powers", exact: true }).click();
    assert.deepEqual(
      await page.locator("[data-oath]").evaluateAll((nodes) => nodes.map((n) => n.dataset.oath)),
      options,
      "Inspection preserves the exact offer",
    );
    await page.waitForFunction(() => {
      const dialog = document.querySelector(".decision--choice[open]");
      return (
        dialog &&
        Number(getComputedStyle(dialog).opacity) === 1 &&
        [...dialog.querySelectorAll(".shrine-offer")].every(
          (card) => Number(getComputedStyle(card).opacity) === 1,
        )
      );
    });
    await page.screenshot({ path: join(evidence, "choice-1440.png") });
    await page.evaluate(() => {
      window.__closedChoiceFrames = [];
      const sample = () => {
        const dialog = document.querySelector(".decision--choice");
        if (!dialog.open) {
          const rect = dialog.getBoundingClientRect();
          window.__closedChoiceFrames.push({
            display: getComputedStyle(dialog).display,
            height: rect.height,
          });
        }
        if (window.__closedChoiceFrames.length < 8) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await page.locator("#skip-perk").click();
    await page.waitForFunction(() => window.__closedChoiceFrames.length >= 8);
    assert(
      (await page.evaluate(() => window.__closedChoiceFrames)).every(
        (frame) => frame.display === "none" && frame.height === 0,
      ),
      "Closing choices never paint a retained empty dialog",
    );
    await page.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.phase.kind !== "choice",
      storageKey,
    );
    const afterSkip = await stored(page);
    assert.deepEqual(afterSkip.state.run.perks, beforeSkip.state.run.perks, "Skip grants no perk");
    assert.equal(afterSkip.state.meta.gold, beforeSkip.state.meta.gold, "Skip grants no reward");
    await page.getByRole("button", { name: "Camp", exact: true }).click();
    await openCollection(page, "Equipment");
    assert(
      await page.locator('[data-equip="weapon:greatsword"]').isDisabled(),
      "Mid-run gear cannot change",
    );
    await page.keyboard.press("Escape");
    await page.locator("#start").waitFor();
    assert.match(await page.locator("#start").innerText(), /^RESUME/);
    const inspectedBefore = await stored(page);
    await page.waitForTimeout(350);
    assert.equal(
      (await stored(page)).state.run.distance,
      inspectedBefore.state.run.distance,
      "Dismiss collection stays in paused hub",
    );
    await openCollection(page, "Equipment");
    await page
      .locator(".collection-dialog[open]")
      .getByRole("button", { name: "Return to camp and change build", exact: true })
      .click();
    await page.getByRole("button", { name: "Keep this journey", exact: true }).click();
    assert.notEqual(
      (await stored(page)).state.phase.kind,
      "camp",
      "Cancelling retreat preserves the run",
    );
    await page
      .locator(".collection-dialog[open]")
      .getByRole("button", { name: "Return to camp and change build", exact: true })
      .click();
    await page.getByRole("button", { name: "Return to camp", exact: true }).click();
    await page.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.phase.kind === "camp",
      storageKey,
    );
    const retreated = await stored(page);
    assert.equal(retreated.state.meta.gold, afterSkip.state.meta.gold);
    assert.deepEqual(retreated.state.run.perks, {});
    await c.close();

    const questContext = await context(await fixture(initialState()));
    const questPage = await questContext.newPage();
    await ready(questPage);
    await depart(questPage);
    const questDeadline = Date.now() + 45000;
    let earned;
    while (Date.now() < questDeadline) {
      earned = await stored(questPage);
      if (questBoard(earned.state.quests).daily.every((q) => q.ready)) break;
      await answerThreat(questPage);
      if (!(await chooseDiscoveryTrail(questPage))) {
        if (await questPage.locator(".decision--choice[open]").count())
          await questPage.locator("[data-perk]").first().click();
        else if (await questPage.locator(":is(.cast-skill, .command-skill)").isEnabled())
          await questPage.locator(":is(.cast-skill, .command-skill)").click();
      }
      await questPage.waitForTimeout(150);
    }
    assert(
      questBoard(earned.state.quests).daily.every((q) => q.ready),
      "Real combat, skill casts and oath choices earn all daily goals",
    );
    if (await questPage.locator(".decision--choice[open]").count())
      await questPage.locator("[data-perk]").first().click();
    await chooseDiscoveryTrail(questPage);
    await questPage.getByRole("button", { name: "Camp", exact: true }).click();
    await questPage
      .locator(".chapter-hub")
      .getByRole("button", { name: "Return to camp and change build", exact: true })
      .click();
    await questPage.getByRole("button", { name: "Return to camp", exact: true }).click();
    if (await questPage.locator(".collection-dialog[open]").count())
      await questPage.keyboard.press("Escape");
    await questPage.getByRole("button", { name: /Missions and quests/ }).click();
    await questPage
      .locator(".collection-dialog[open]")
      .getByRole("button", { name: /Daily quests/ })
      .click();
    const goldBeforeClaims = (await stored(questPage)).state.meta.gold;
    for (const quest of questBoard((await stored(questPage)).state.quests).daily)
      await questPage.locator(`[data-claim-quest="${quest.id}"]`).click();
    await questPage.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.quests.daily.claimed.length === 3,
      storageKey,
    );
    const claimed = await stored(questPage);
    assert.equal(claimed.version, 7);
    assert.equal(
      claimed.state.meta.gold,
      goldBeforeClaims + 45,
      "Daily rewards pay their exact gold once",
    );
    await questPage.screenshot({ path: join(evidence, "daily-quests-1440.png") });
    await ready(questPage);
    if (await questPage.locator(".collection-dialog[open]").count())
      await questPage.keyboard.press("Escape");
    await questPage.getByRole("button", { name: /Missions and quests/ }).click();
    await questPage
      .locator(".collection-dialog[open]")
      .getByRole("button", { name: /Daily quests/ })
      .click();
    assert.equal(
      await questPage.locator("[data-claim-quest]").count(),
      0,
      "Claimed rewards do not reappear after reload",
    );
    assert.equal((await stored(questPage)).state.meta.gold, claimed.state.meta.gold);
    await questPage
      .locator(".collection-dialog[open]")
      .getByRole("button", { name: /Weekly quests/ })
      .click();
    assert.equal(await questPage.locator("[data-quest]").count(), 3);
    await questPage.screenshot({ path: join(evidence, "weekly-quests-1440.png") });
    await questPage
      .locator(".collection-dialog[open]")
      .getByRole("button", { name: /Story missions/ })
      .click();
    assert.equal(await questPage.locator("[data-quest]").count(), 5);
    await questPage.screenshot({ path: join(evidence, "story-missions-1440.png") });
    result.earnedDailyWeeklyAndStoryBoard = true;
    result.questRewardsPersistOnce = true;
    await questContext.close();

    const build = initialState();
    build.meta.gold = 200;
    build.meta.earnedGold = 200;
    build.meta.unlockedChapter = 3;
    const buildContext = await context(await fixture(build));
    const buildPage = await buildContext.newPage();
    await ready(buildPage);
    await openCollection(buildPage, "Equipment");
    await buildPage.getByRole("button", { name: "Forge", exact: true }).click();
    await buildPage.locator('[data-upgrade="blade"]').click();
    await buildPage.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).state.meta.upgrades.blade === 1,
      storageKey,
    );
    assert.equal(
      (await stored(buildPage)).state.meta.gold,
      176,
      "Forge spends its exact 24 gold cost once",
    );
    await buildPage.getByRole("button", { name: /^Weapons/ }).click();
    await buildPage.locator('[data-equip="weapon:spear"]').click();
    await openCollection(buildPage, "Companions");
    await buildPage.locator('[data-equip="companion:sable"]').click();
    await openCollection(buildPage, "Pets");
    await buildPage.locator('[data-equip="pet:owl"]').click();
    await openCollection(buildPage, "Skills");
    await buildPage.locator('[data-equip="skill:aegis"]').click();
    await ready(buildPage);
    const gearSave = await stored(buildPage);
    assert.equal(gearSave.state.meta.gold, 176);
    assert.equal(gearSave.state.meta.upgrades.blade, 1);
    assert.equal(gearSave.state.meta.loadout.weapon, "spear");
    assert.equal(gearSave.state.meta.loadout.companion, "sable");
    assert.equal(gearSave.state.meta.loadout.pet, "owl");
    assert.equal(gearSave.state.meta.loadout.skill, "aegis");
    result.loadoutAndForgePersist = true;
    const savedJourney = JSON.stringify(gearSave);
    await buildContext.close();

    for (const phase of ["choice", "victory", "defeat", "camp", "travel"]) {
      const state = initialState();
      if (phase === "choice") {
        startRun(state);
        state.run.level = 2;
        state.phase = { kind: "choice", options: ["edge", "ward", "chain"] };
      }
      if (phase === "victory") {
        state.run.cleared = 12;
        state.run.context = { kind: "campaign", routes: [], junctionFloor: 12 };
        state.meta.unlockedChapter = 2;
        state.meta.victories = 1;
        state.phase = { kind: "victory", reward: 50 };
      }
      if (phase === "defeat") {
        state.run.hp = 0;
        state.meta.defeats = 1;
        state.phase = { kind: "defeat", enemy: beginBattle(state).enemies[0].name };
      }
      if (phase === "travel") startRun(state);
      const terminal = await context(await fixture(state));
      const p = await terminal.newPage();
      await ready(p);
      if (phase === "travel") await p.locator("#pause").click();
      await p.waitForFunction(
        () =>
          window.__draws.hero > 0 ||
          document.querySelector(".decision--defeat[open]") ||
          document.querySelector(".chapter-hub"),
      );
      if (phase === "camp") await assertCampActors(p);
      assert.equal(
        await p.evaluate(() => window.__draws.foe + window.__draws.archer),
        0,
        `${phase} reload draws no phantom foes`,
      );
      await terminal.close();
    }
    const squad = initialState();
    startRun(squad);
    delete squad.run.rules;
    squad.run.cleared = 8;
    squad.run.context = { kind: "campaign", routes: [], junctionFloor: 8 };
    squad.phase = beginBattle(squad);
    squad.run.hp = heroStats(squad).hp;
    const squadContext = await context(await fixture(squad));
    const squadPage = await squadContext.newPage();
    await ready(squadPage);
    await squadPage.waitForFunction(() => window.__draws.group);
    await squadPage.locator("#pause").click();
    await squadPage.screenshot({ path: join(evidence, "four-foe-squad-1440.png") });
    await squadContext.close();

    const delayed = await context();
    await delayed.addInitScript((raw) => {
      window.__sdkWrites = [];
      window.__sdkStored = raw;
      let reads = 0;
      const loading = new Promise((done) => {
        window.__finishSdkLoad = () => done(raw);
      });
      window.ytgame = {
        IN_PLAYABLES_ENV: true,
        game: {
          firstFrameReady() {},
          gameReady() {},
          loadData: () => (reads++ === 0 ? loading : Promise.resolve(window.__sdkStored)),
          saveData: async (value) => {
            window.__sdkWrites.push(value);
            window.__sdkStored = value;
          },
        },
        system: {
          isAudioEnabled: () => true,
          onAudioEnabledChange() {},
          onPause: (cb) => {
            window.__sdkPause = cb;
          },
          onResume() {},
        },
      };
    }, savedJourney);
    const delayedPage = await delayed.newPage();
    await delayedPage.goto(`${origin}/?campaign=1`);
    await delayedPage.waitForFunction(() => typeof window.__sdkPause === "function");
    await delayedPage.locator("#settings-toggle").click();
    await delayedPage.evaluate(() => window.__sdkPause());
    await delayedPage.waitForTimeout(100);
    assert.equal(
      await delayedPage.evaluate(() => window.__sdkWrites.length),
      0,
      "Pause/settings cannot save a fresh game before SDK load",
    );
    await delayedPage.evaluate(() => window.__finishSdkLoad());
    await delayedPage.waitForFunction(() => window.__sdkWrites.length > 0);
    assert.equal(
      await delayedPage.evaluate(() => JSON.parse(window.__sdkStored).state.meta.gold),
      176,
    );
    await delayedPage.keyboard.press("Escape");
    await openCollection(delayedPage, "Companions");
    assert(
      await delayedPage
        .locator(".collection-dialog[open] .selection-card")
        .evaluateAll((cards) =>
          cards.every((card) => Number(getComputedStyle(card).opacity) === 1),
        ),
      "Host pause keeps every collection card visible",
    );
    result.delayedSdkLoadPreservesProgress = true;
    await delayed.close();

    const future = '{"version":999,"state":{"gold":777}}';
    const protectedContext = await context(future);
    const protectedPage = await protectedContext.newPage();
    await ready(protectedPage);
    assert.match(await protectedPage.locator("#save-status").innerText(), /untouched/);
    assert(await protectedPage.locator("[data-save-warning]").isVisible());
    await depart(protectedPage);
    assert(
      await protectedPage.locator(".battle-layout > [data-save-warning]").isVisible(),
      "Protected save warning remains visible during the journey",
    );
    await protectedPage.locator("#pause").click();
    assert.equal(
      await protectedPage.evaluate((key) => localStorage.getItem(key), storageKey),
      future,
      "Future schema stays byte-for-byte untouched",
    );
    await protectedContext.close();
    const unavailableContext = await context();
    await unavailableContext.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("Storage is full", "QuotaExceededError");
      };
    });
    const unavailable = await unavailableContext.newPage();
    await ready(unavailable);
    await unavailable.waitForFunction(() =>
      document.getElementById("save-status").textContent.includes("unavailable"),
    );
    await depart(unavailable);
    await unavailable.waitForFunction(() => window.__draws.hero > 0 && window.__draws.foe > 0);
    assert(await unavailable.locator("[data-save-warning]").isVisible());
    result.storageFailureKeepsPlayable = true;
    await unavailableContext.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(external, [], "Raw certified build makes no network requests");
    result.errors = errors;
    result.externalRequests = external;
    await writeFile(join(evidence, "acceptance.json"), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`EMBER ROAD WEB passed. Evidence: ${evidence}`);
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
  }
});
