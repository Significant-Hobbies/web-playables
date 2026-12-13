import { browserKey, browserProject } from './browser-project';
import type { CoreAction } from './analytics';

type Step = CoreAction | 'play_opened' | 'scenario_selected' | 'visit';
const comparison = '/pax-historia-alternative';
let visit: { id: string; entry: string; steps: Set<Step> } | undefined;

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
      steps: new Set(),
    };
    recordGameStep('visit');
  } catch {
    // Storage and analytics are optional.
  }
}

export function recordGameStep(step: Step) {
  if (!visit || visit.steps.has(step)) return;
  visit.steps.add(step);
  try {
    const event = {
      event_id: crypto.randomUUID(),
      timestamp: Date.now(),
      path: step === 'visit' ? visit.entry : '/play',
      ...(step === 'visit' ? { type: 'pageview' } : { type: 'event', name: `historia.${step}` }),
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
