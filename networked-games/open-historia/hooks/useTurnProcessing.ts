import { QUEUE_NOTICE, clearQueuedLog } from '@/lib/queued-orders';
import { resolveStoryContext } from '@/lib/story-progress';
import { useCallback, useRef, useState } from 'react';

import { loadPromptOverrides } from '@/components/PromptSettings';
import { trackActivated, trackCoreAction } from '@/lib/analytics';
import { recordGameStep } from '@/lib/game-funnel';
import type { LogEntry } from '@/lib/game-storage';
import { readTurnDispatch } from '@/lib/turn-parser';
import type { GameConfig } from '@/lib/types';
import type { DiplomaticRelation, GameEvent, GameState, TimelineSnapshot } from '@/lib/types';

const MAX_LOGS = 200;
const MAX_EVENTS = 200;

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseCustomYearDelta(input: string): number {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return 0;
  const match = trimmed.match(/(\d+(?:\.\d+)?)\s*(years?|y|months?|m|days?|d)\b/);
  if (!match) return 0;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return 0;

  const unit = match[2][0];
  if (unit === 'y') return Math.trunc(amount);
  if (unit === 'm') return Math.trunc(amount / 12);
  return 0;
}

export function useTurnProcessing(deps: {
  gameState: GameState | null;
  gameConfig: GameConfig | null;
  setGameState: React.Dispatch<React.SetStateAction<GameState | null>>;
  relations: DiplomaticRelation[];
  setRelations: React.Dispatch<React.SetStateAction<DiplomaticRelation[]>>;
  timelineSnapshots: TimelineSnapshot[];
  captureContext: () => Pick<
    NonNullable<TimelineSnapshot['memory']>,
    'chatThreads' | 'advisorHistory'
  >;
  setTimelineSnapshots: React.Dispatch<React.SetStateAction<TimelineSnapshot[]>>;
}) {
  const {
    gameState,
    gameConfig,
    setGameState,
    relations,
    setRelations,
    setTimelineSnapshots,
    captureContext,
  } = deps;

  const [processingTurn, setProcessingTurn] = useState(false);
  const turnInFlight = useRef(false);
  // A text-only turn may change neither the year nor the timeline.
  const [checkpointVersion, setCheckpointVersion] = useState(0);
  const [pendingOrders, setPendingOrders] = useState<string[]>([]);
  const [timeStep, setTimeStep] = useState('1m');
  const [customTime, setCustomTime] = useState('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [storySoFar, setStorySoFar] = useState('');
  const [completedStepIds, setCompletedStepIds] = useState<string[]>([]);

  const addLog = useCallback((text: string, type: LogEntry['type'] = 'info') => {
    setLogs((prev) => {
      const next = [...prev, { id: uid(), type, text }];
      return next.length > MAX_LOGS ? next.slice(-MAX_LOGS) : next;
    });
  }, []);

  const queueOrder = useCallback(
    (cmd: string) => {
      if (!gameState || !gameConfig) return;
      addLog(cmd, 'command');
      setPendingOrders((prev) => [...prev, cmd]);
      addLog(QUEUE_NOTICE, 'info');
    },
    [gameState, gameConfig, addLog]
  );

  const clearOrders = useCallback(() => {
    if (turnInFlight.current || !pendingOrders.length) return;
    const clear = clearQueuedLog(logs, pendingOrders, {
      id: uid(),
      type: 'info',
      text: 'Queue cleared.',
    });
    setLogs((prev) => clear(prev).slice(-MAX_LOGS));
    setPendingOrders([]);
    setCheckpointVersion((previous) => previous + 1);
  }, [logs, pendingOrders]);

  const processCommand = useCallback(
    async (cmd: string, turnOverride?: number, submittedOrders = 0) => {
      if (!gameState || !gameConfig || turnInFlight.current) return;

      turnInFlight.current = true;

      setProcessingTurn(true);
      const turnYear = turnOverride ?? gameState.turn;
      const nextLogs = [...logs];
      const recordLog = (text: string, type: LogEntry['type'] = 'info', narrative = false) => {
        const entry = { id: uid(), type, text, ...(narrative ? { narrative: true } : {}) };
        nextLogs.push(entry);
        setLogs((prev) => [...prev, entry].slice(-MAX_LOGS));
      };
      const nextCompletedStepIds = [...completedStepIds];
      const storyContext = resolveStoryContext(gameConfig.presetId, completedStepIds);
      let nextEvents = [...events];
      let nextRelations = [...relations];

      try {
        const provinceSummary = gameState.provinces
          .filter((p) => p.ownerId !== null)
          .map((p) => ({ name: p.name, ownerId: p.ownerId }));

        recordGameStep('turn_attempted');
        const res = await fetch('/api/turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            command: cmd,
            gameState: {
              turn: turnYear,
              players: gameState.players,
              provinces: provinceSummary,
            },
            config: gameConfig,
            history: logs.slice(-15),
            events: events.slice(-10),
            relations,
            provinceSummary,
            storySoFar,
            completedStepIds,
            promptOverrides: loadPromptOverrides(),
          }),
        });

        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const failure = body as { message?: unknown; error?: unknown } | null;
          const reason =
            (typeof failure?.message === 'string' && failure.message) ||
            (typeof failure?.error === 'string' && failure.error) ||
            (res.status === 429
              ? 'Too many commands too quickly — wait a moment and retry.'
              : res.status === 504
                ? 'The Game Master took too long to respond. No changes were applied — try again.'
                : res.status === 502
                  ? 'The Game Master returned an unreadable response. No changes were applied — try again.'
                  : 'The Game Master is unavailable right now. No changes were applied — try again.');
          recordLog(reason, 'error');
          return;
        }

        // Validate the entire response before consuming orders, logging success or saving.
        const data = readTurnDispatch(body, turnYear);
        if (!data) {
          recordLog(
            'The Game Master returned no dispatch. No changes were applied — try again.',
            'error'
          );
          return;
        }

        // Commit time and consume only the submitted queue after a successful turn.
        let nextGameState = { ...gameState, turn: turnYear };
        setPendingOrders((prev) => prev.slice(submittedOrders));

        recordLog(data.message, 'info', true);

        if (data.storyDecision?.achieved === false && data.storyDecision.evidence) {
          recordLog(`Objective pending: ${data.storyDecision.evidence}`);
        }

        if (typeof data.storySoFar === 'string') {
          setStorySoFar(data.storySoFar);
        }

        // Owner-facing analytics — the Game Master successfully processed a
        // turn. `activated` is de-duplicated to a once-per-user milestone.
        trackActivated();
        trackCoreAction('turn_advanced');

        let hasSignificantEvent = false;
        const turnEvents: string[] = [];

        if (data.updates.length) {
          data.updates.forEach((update) => {
            if (update.type === 'owner') {
              const provinceName = update.provinceName;
              const newOwner = update.newOwnerId;
              const isPlayerCapture = newOwner === 'player';

              {
                const prev = nextGameState;
                const pLower = provinceName.toLowerCase();
                let target = prev.provinces.find((p) => p.name.toLowerCase() === pLower);
                if (!target) {
                  target = prev.provinces.find(
                    (p) =>
                      p.name.toLowerCase().startsWith(pLower + ' (') ||
                      p.name.replace(/\s*\(.*\)$/, '').toLowerCase() === pLower
                  );
                }
                if (!target) {
                  target = prev.provinces.find(
                    (p) => (p.parentCountryName || '').toLowerCase() === pLower && !p.isSubNational
                  );
                }
                if (target) {
                  nextGameState = {
                    ...prev,
                    provinces: prev.provinces.map((p) =>
                      p.id === target.id ? { ...p, ownerId: newOwner } : p
                    ),
                  };
                }
              }

              hasSignificantEvent = true;
              if (isPlayerCapture) {
                recordLog(`CAPTURED: ${provinceName} is now under your control!`, 'capture');
                turnEvents.push(`Captured ${provinceName}`);
              } else {
                recordLog(`${provinceName} seized by ${newOwner}`, 'war');
                turnEvents.push(`${provinceName} fell to ${newOwner}`);
              }
            }

            if (update.type === 'event') {
              const eventType = update.eventType;
              const newEvent: GameEvent = {
                id: uid(),
                year: update.year || turnYear,
                description: update.description,
                type: (eventType as GameEvent['type']) || 'flavor',
              };
              nextEvents = [...nextEvents, newEvent];

              const logType = (
                eventType === 'war'
                  ? 'war'
                  : eventType === 'diplomacy'
                    ? 'diplomacy'
                    : eventType === 'economy'
                      ? 'economy'
                      : eventType === 'crisis'
                        ? 'crisis'
                        : 'info'
              ) as LogEntry['type'];

              if (eventType !== 'flavor') {
                hasSignificantEvent = true;
                turnEvents.push(update.description);
              }
              recordLog(update.description, logType);
            }

            if (update.type === 'relation') {
              const rel: DiplomaticRelation = {
                nationA: update.nationA,
                nationB: update.nationB,
                type: (update.relationType as DiplomaticRelation['type']) || 'neutral',
                treaties: [],
              };
              nextRelations = nextRelations.filter(
                (r) =>
                  !(
                    (r.nationA === rel.nationA && r.nationB === rel.nationB) ||
                    (r.nationA === rel.nationB && r.nationB === rel.nationA)
                  )
              );
              nextRelations = [...nextRelations, rel];

              hasSignificantEvent = true;
              const relType = update.relationType;
              const logType = (
                relType === 'war' ? 'war' : relType === 'allied' ? 'diplomacy' : 'info'
              ) as LogEntry['type'];
              recordLog(`${update.nationA} ↔ ${update.nationB}: ${relType}`, logType);
              turnEvents.push(`${update.nationA} & ${update.nationB} now ${relType}`);
            }

            if (update.type === 'storyStep') {
              const stepId = update.stepId;
              const msg = update.message;
              if (stepId !== storyContext?.currentStep?.id || nextCompletedStepIds.includes(stepId))
                return;
              nextCompletedStepIds.push(stepId);
              setCompletedStepIds(nextCompletedStepIds);
              recordLog(`STORY ACHIEVED: ${msg}`, 'success');
              hasSignificantEvent = true;
              turnEvents.push(`Story Achievement: ${msg}`);
            }
          });
        }

        const snapshotId = hasSignificantEvent ? uid() : null;
        if (snapshotId) nextGameState = { ...nextGameState, currentTimelineSnapshotId: snapshotId };
        setGameState(nextGameState);
        setEvents(nextEvents.length > MAX_EVENTS ? nextEvents.slice(-MAX_EVENTS) : nextEvents);
        setRelations(nextRelations);

        if (turnEvents.length > 0) {
          const summary = turnEvents.map((e) => `  - ${e}`).join('\n');
          recordLog(`--- Events This Period ---\n${summary}`, 'event-summary');
        }

        if (hasSignificantEvent) {
          const memory = {
            ...captureContext(),
            storySoFar: typeof data.storySoFar === 'string' ? data.storySoFar : storySoFar,
            logs: nextLogs.slice(-MAX_LOGS),
            completedStepIds: nextCompletedStepIds,
            pendingOrders: pendingOrders.slice(submittedOrders),
          };
          setTimelineSnapshots((prev) => {
            const next = [
              ...prev,
              {
                id: snapshotId!,
                turnYear,
                timestamp: Date.now(),
                description: turnEvents[0] || data.message?.slice(0, 100) || cmd.slice(0, 100),
                command: cmd,
                gameStateSlim: {
                  turn: turnYear,
                  provinceOwners: Object.fromEntries(
                    nextGameState.provinces.map((p) => [String(p.id), p.ownerId])
                  ),
                  events: nextEvents.slice(-MAX_EVENTS),
                  relations: nextRelations,
                },
                memory,
                parentSnapshotId:
                  gameState.currentTimelineSnapshotId ??
                  (prev.length > 0 ? prev[prev.length - 1].id : null),
              },
            ];
            return next.length > 50 ? next.slice(-50) : next;
          });
        }
        setCheckpointVersion((previous) => previous + 1);
      } catch (err) {
        console.error(err);
        addLog('Communication with HQ lost (Network Error).', 'error');
      } finally {
        turnInFlight.current = false;
        setProcessingTurn(false);
      }
    },
    [
      gameState,
      gameConfig,
      logs,
      events,
      relations,
      storySoFar,
      completedStepIds,
      addLog,
      setGameState,
      setRelations,
      setTimelineSnapshots,
      captureContext,
      pendingOrders,
    ]
  );

  const handleNextTurn = useCallback(() => {
    if (!gameState || !gameConfig || processingTurn) return;

    const period = timeStep === 'custom' ? customTime : timeStep;
    const label = period || '1 month';

    const orders = [...pendingOrders];
    const timeCmd = `Advance time by ${label}`;

    let fullCommand: string;
    if (orders.length > 0) {
      fullCommand = `ORDERS:\n${orders.map((o, i) => `${i + 1}. ${o}`).join('\n')}\n\nThen ${timeCmd}.`;
    } else {
      fullCommand = `No new orders. ${timeCmd}. Describe what happens in the world.`;
    }

    const yearDelta =
      timeStep === 'custom' ? parseCustomYearDelta(customTime) : period === '1y' ? 1 : 0;
    const nextTurn = gameState.turn + yearDelta;
    processCommand(fullCommand, nextTurn, orders.length);
  }, [gameState, gameConfig, processingTurn, timeStep, customTime, pendingOrders, processCommand]);

  return {
    checkpointVersion,
    processingTurn,
    pendingOrders,
    setPendingOrders,
    timeStep,
    setTimeStep,
    customTime,
    setCustomTime,
    logs,
    setLogs,
    events,
    setEvents,
    storySoFar,
    setStorySoFar,
    completedStepIds,
    setCompletedStepIds,
    addLog,
    queueOrder,
    clearOrders,
    handleNextTurn,
  };
}
