import { describe, expect, it } from 'vitest';
import type { LogEntry } from '../game-storage';
import { QUEUE_NOTICE, clearQueuedLog } from '../queued-orders';

const entry = (id: string, type: LogEntry['type'], text: string): LogEntry => ({ id, type, text });
const notice = entry('notice', 'info', QUEUE_NOTICE);
const order = entry('new', 'command', 'Rebuild');

const confirmation = entry('cleared', 'info', 'Queue cleared.');

describe('Clearing unsubmitted orders', () => {
  it('preserves earlier identical commands and intervening reports', () => {
    const old = entry('old', 'command', order.text);
    const report = { ...entry('result', 'info', 'Finished.'), narrative: true };
    const failure = entry('failure', 'error', 'Unavailable.');
    const logs = [old, notice, order, { ...notice }, report, { ...order }, { ...notice }, failure];
    const clear = clearQueuedLog(logs, ['Rebuild', 'Rebuild'], confirmation);
    const result = clear(logs);
    expect(result).toEqual([old, notice, report, failure, confirmation]);
    expect(clear(result)).toBe(result);
    const saved = structuredClone(logs);
    expect(clear(saved)).toBe(saved);
    expect(clear([...logs, report])).toEqual([old, notice, report, failure, report, confirmation]);
    expect(logs).toHaveLength(8);
  });
  it('does not search past an unrelated command in a restored log', () => {
    const logs = [order, notice, entry('other', 'command', 'Wait')];
    expect(clearQueuedLog(logs, ['Rebuild'], confirmation)(logs)).toEqual([...logs, confirmation]);
  });
  it('handles capped logs and keeps narrative text even if it matches a notice', () => {
    const report = { ...notice, narrative: true };
    const logs = [order, report];
    expect(clearQueuedLog(logs, ['Older', 'Rebuild'], confirmation)(logs)).toEqual([
      report,
      confirmation,
    ]);
  });
});
