import { describe, expect, it } from 'vitest';
import type { LogEntry } from '../game-storage';
import { QUEUE_NOTICE, withoutQueuedOrders } from '../queued-orders';

const entry = (id: string, type: LogEntry['type'], text: string): LogEntry => ({ id, type, text });
const notice = entry('notice', 'info', QUEUE_NOTICE);
const order = entry('new', 'command', 'Rebuild');

describe('Clearing unsubmitted orders', () => {
  it('preserves earlier identical commands and intervening reports', () => {
    const old = entry('old', 'command', order.text);
    const report = { ...entry('result', 'info', 'Finished.'), narrative: true };
    const failure = entry('failure', 'error', 'Unavailable.');
    const logs = [old, notice, order, notice, report, order, notice, failure];
    expect(withoutQueuedOrders(logs, ['Rebuild', 'Rebuild'])).toEqual([
      old,
      notice,
      report,
      failure,
    ]);
    expect(logs).toHaveLength(8);
  });
  it('does not search past an unrelated command in a restored log', () => {
    const logs = [order, notice, entry('other', 'command', 'Wait')];
    expect(withoutQueuedOrders(logs, ['Rebuild'])).toEqual(logs);
    expect(withoutQueuedOrders(logs, [])).toEqual(logs);
  });
  it('handles capped logs and keeps narrative text even if it matches a notice', () => {
    const report = { ...notice, narrative: true };
    expect(withoutQueuedOrders([order, report], ['Older', 'Rebuild'])).toEqual([report]);
  });
});
