import type { LogEntry } from './game-storage';

export const QUEUE_NOTICE = 'Order queued. Click Advance to execute.';

// The terminal log also supplies recent commands to the game master. Match the
// pending tail in reverse so an earlier, completed copy of an order survives.
// A turn may finish (or fail) between commands queued for the following turn.
export function clearQueuedLog(logs: LogEntry[], pending: string[], confirmation: LogEntry) {
  let next = pending.length - 1;
  const canceled = new Set<LogEntry>();
  for (let i = logs.length - 1; i >= 0 && next >= 0; i--) {
    const row = logs[i];
    if (row.type !== 'command') continue;
    if (row.text !== pending[next]) break;
    canceled.add(row);
    const notice = logs[i + 1];
    if (notice?.type === 'info' && !notice.narrative && notice.text === QUEUE_NOTICE) {
      canceled.add(notice);
    }
    next--;
  }
  // Bind removal to the rendered entries. A second Clear before React commits
  // must never walk back into an older copy of the same order.
  return (current: LogEntry[]) => {
    if (current !== logs && !current.some((row) => canceled.has(row))) return current;
    return [...current.filter((row) => !canceled.has(row)), confirmation];
  };
}
