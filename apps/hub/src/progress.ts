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

export function takeProgress() {
  try {
    if (sessionStorage.getItem(KEY) !== "1") return false;
    sessionStorage.removeItem(KEY);
    return allowed();
  } catch {
    return false;
  }
}
