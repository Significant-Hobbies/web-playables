// A single bit coalesces decisions until the same tab returns to the hub.
// Game pages never load a tracker or send an event. Never inspect saves.
const KEY = "playables:progress";

function allowed() {
  return (
    window === window.top &&
    navigator.doNotTrack !== "1" &&
    !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
  );
}

export function markProgress() {
  try {
    if (allowed()) sessionStorage.setItem(KEY, "1");
  } catch {
    // Storage restrictions must not interrupt play.
  }
}

function takeProgress() {
  try {
    if (sessionStorage.getItem(KEY) !== "1") return false;
    sessionStorage.removeItem(KEY);
    return allowed();
  } catch {
    return false;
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
            appHealth?: { trackOnNextBatch?(name: string): boolean };
          }
        ).appHealth;
        if (takeProgress()) health?.trackOnNextBatch?.("game_progressed");
      };
      report();
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) report();
      });
    },
    { once: true },
  );
}
