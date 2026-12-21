import type { LogEntry } from './game-storage';

export const QUEUE_NOTICE = 'Order queued. Click Advance to execute.';

// The terminal log also supplies recent commands to the game master. Match the
// pending tail in reverse so an earlier, completed copy of an order survives.
// A turn may finish (or fail) between commands queued for the following turn.
export function withoutQueuedOrders(logs: LogEntry[], pending: string[]): LogEntry[] {
  let next = pending.length - 1;
  const canceled = new Set<number>();
  for (let i = logs.length - 1; i >= 0 && next >= 0; i--) {
    const row = logs[i];
    if (row.type !== 'command') continue;
    if (row.text !== pending[next]) break;
    canceled.add(i);
    const notice = logs[i + 1];
    if (notice?.type === 'info' && !notice.narrative && notice.text === QUEUE_NOTICE) {
      canceled.add(i + 1);
    }
    next--;
  }
  return logs.filter((_, i) => !canceled.has(i));
}
