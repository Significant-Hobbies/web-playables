import { GAME_IDS, type GameId } from "@games/cloud-contract";

// Coalesce repeated decisions for each game until this tab returns to the arcade.
// Game pages never load a tracker or send an event. Never inspect saves.
const KEY = "playables:progress";

function allowed() {
  return (
    window === window.top &&
    navigator.doNotTrack !== "1" &&
    !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
  );
}

export function markProgress(game: GameId) {
  try {
    if (!allowed()) return;
    const games = new Set((sessionStorage.getItem(KEY) ?? "").split(",").filter(Boolean));
    games.add(game);
    sessionStorage.setItem(KEY, [...games].join(","));
  } catch {
    // Storage restrictions must not interrupt play.
  }
}

function takeProgress() {
  try {
    const pending = sessionStorage.getItem(KEY)?.split(",") ?? [];
    sessionStorage.removeItem(KEY);
    return allowed() ? pending : [];
  } catch {
    return [];
  }
}

export function onHubReturn() {
  const tracker = document.querySelector('script[src="https://health.sassmaker.com/tracker.js"]');
  // The SDK queues a pageview at startup and on persisted pageshow. Join that
  // batch synchronously, even when images delay the first pageshow past flush.
  tracker?.addEventListener(
    "load",
    () => {
      const report = () => {
        // Older SDKs cannot reserve space without risking an extra request.
        const health = (
          window as Window & {
            appHealth?: {
              trackOnNextBatch?(name: string): boolean;
              track(name: string, properties: { game_id: GameId }): void;
            };
          }
        ).appHealth;
        const pending = takeProgress();
        const games = GAME_IDS.filter((id) => id !== "open-historia" && pending.includes(id));
        // Keep the original aggregate and accept the previous host's anonymous bit.
        if (!games.length && !pending.includes("1")) return;
        if (!health?.trackOnNextBatch?.("game_progressed")) return;
        for (const game of games) health.track("arcade.progress", { game_id: game });
      };
      report();
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) report();
      });
    },
    { once: true },
  );
}
