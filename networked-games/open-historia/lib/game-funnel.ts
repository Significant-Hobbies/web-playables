import { browserKey, browserProject } from './browser-project';
import type { CoreAction } from './analytics';

type Step = CoreAction | 'play_opened' | 'scenario_selected' | 'turn_attempted' | 'visit';
type Milestone = Step | 'third_turn_advanced';
const comparison = '/pax-historia-alternative';
let visit: { id: string; entry: string; turns: number; steps: Set<Milestone> } | undefined;

// The SPA rewrites /play to private save paths. Only send fixed route labels,
// never the current URL, game data, referrer, or a persistent player identifier.
export function beginGameVisit(traffic: string) {
  if (visit || traffic !== 'unclassified' || location.hostname !== 'historia.aliveville.com')
    return;
  const path = location.pathname;
  if (path !== comparison && path !== '/play' && !path.startsWith('/play/')) return;
  try {
    if (localStorage.getItem(`h:${browserProject}:ignore`) === '1') return;
    visit = {
      id: crypto.randomUUID(),
      entry: path === comparison ? comparison : '/play',
      turns: 0,
      steps: new Set(),
    };
    recordGameStep('visit');
  } catch {
    // Storage and analytics are optional.
  }
}

export function recordGameStep(step: Step) {
  // Keep the staged attempt signal local until its additional ingest cost is approved.
  if (!visit || step === 'turn_attempted') return;
  // Starts and successful restores reset the streak even when their own event was sent.
  if (step === 'game_started' || step === 'game_resumed') visit.turns = 0;
  let milestone: Milestone = step;
  if (step === 'turn_advanced' && visit.turns < 3) {
    visit.turns += 1;
    if (visit.turns === 3) milestone = 'third_turn_advanced';
  }
  if (visit.steps.has(milestone)) return;
  visit.steps.add(milestone);
  try {
    const event = {
      event_id: crypto.randomUUID(),
      timestamp: Date.now(),
      path: step === 'visit' ? visit.entry : '/play',
      ...(step === 'visit'
        ? { type: 'pageview' }
        : { type: 'event', name: `historia.${milestone}` }),
    };
    void fetch('https://ingest.sassmaker.com/v1/browser', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      body: JSON.stringify({
        schema_version: 1,
        public_key: browserKey,
        batch_id: crypto.randomUUID(),
        session_id: visit.id,
        attribution: { entry_path: visit.entry },
        events: [event],
      }),
    }).catch(() => {});
  } catch {
    // A failed measurement must never interrupt play.
  }
}
