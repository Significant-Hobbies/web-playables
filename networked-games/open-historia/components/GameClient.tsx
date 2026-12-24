import { confirmDeleteSave } from '@/lib/confirm-delete-save';
import { recordGameStep } from '@/lib/game-funnel';
import CouncilDispatch from './CouncilDispatch';
import CampaignCloudPanel from './CampaignCloudPanel';
import { storyProgress } from '@/lib/story-progress';
import type React from 'react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';

import {
  captureMeasurementTraffic,
  trackCoreAction,
  trackInitialResumeOnce,
  trackRestoreOutcome,
  trackResumeResult,
} from '@/lib/analytics';
import { useAdvisor } from '@/hooks/useAdvisor';
import { useDiplomacy } from '@/hooks/useDiplomacy';
import { useGameState } from '@/hooks/useGameState';
import { useSaveLoad } from '@/hooks/useSaveLoad';
import { useTimeline } from '@/hooks/useTimeline';
import { useTurnProcessing } from '@/hooks/useTurnProcessing';
import type { LogEntry } from '@/lib/game-storage';
import type { GameConfig } from '@/lib/types';

import { MapLoadingState, MapUnavailableState, SaveUnavailableState } from '@/components/MapShell';

const MapView = lazy(() => import('@/components/MapView'));
const DiplomacyChat = lazy(() => import('@/components/DiplomacyChat'));
const PresetBrowser = lazy(() => import('@/components/PresetBrowser'));
const GameSetup = lazy(() => import('@/components/GameSetup'));
const CommandTerminal = lazy(() => import('@/components/CommandTerminal'));
const Timeline = lazy(() => import('@/components/Timeline'));
const Advisor = lazy(() => import('@/components/Advisor'));
const StoryPath = lazy(() => import('@/components/StoryPath'));
const RelationsPanel = lazy(() => import('@/components/RelationsPanel'));
const PromptSettings = lazy(() => import('@/components/PromptSettings'));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function CampaignPanel({
  name,
  open,
  onClose,
  children,
}: {
  name: string;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      id={`campaign-panel-${name.toLowerCase()}`}
      className="campaign-panel"
      aria-label={name}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="campaign-panel-heading">
        <h2>{name}</h2>
        <button type="button" onClick={onClose}>
          Back to the map
        </button>
      </header>
      <div className="campaign-panel-content">{children}</div>
    </dialog>
  );
}

function GameClientInner({ initialGameId }: { initialGameId?: string } = {}) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [panel, setPanel] = useState<string | null>(null);
  const orderInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (panel !== 'Orders' || !orderInput.current?.value.trim()) return;
    // Allow the closing Menu dialog to restore focus before focusing the draft.
    const frame = requestAnimationFrame(() => orderInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [panel]);
  captureMeasurementTraffic();
  // ── Core game state + initialization ──
  const game = useGameState(initialGameId);
  const { relations, setRelations } = game;

  const [pickerReturn, setPickerReturn] = useState<{ category: string; id: string }>();
  const trackedInitialResume = useRef<string | null>(null);
  useEffect(() => {
    trackedInitialResume.current = trackInitialResumeOnce(
      game.initialGameIdLoaded,
      trackedInitialResume.current
    );
  }, [game.initialGameIdLoaded]);

  // ── Timeline (needs setEvents and setRelations) ──
  // We pass a placeholder addLog first and fix after turn hook is created
  const timeline = useTimeline({
    gameState: game.gameState,
    setGameState: game.setGameState,
    setEvents: (val) => turn.setEvents(val),
    setRelations,
    addLog: (text, type) => turn.addLog(text, type),
    canRewind: () =>
      !turn.processingTurn && !diplomacy.processingChat && !advisor.processingAdvisor,
    restoreMemory: (memory) => {
      turn.setLogs(memory.logs);
      turn.setStorySoFar(memory.storySoFar);
      turn.setCompletedStepIds(memory.completedStepIds);
      turn.setPendingOrders(memory.pendingOrders);
      diplomacy.setChatThreads(memory.chatThreads);
      advisor.setAdvisorMessages(memory.advisorHistory);
    },
  });

  // ── Turn processing ──
  const turn = useTurnProcessing({
    gameState: game.gameState,
    gameConfig: game.gameConfig,
    setGameState: game.setGameState,
    relations,
    setRelations,
    timelineSnapshots: timeline.timelineSnapshots,
    captureContext: () => ({
      chatThreads: diplomacy.chatThreads,
      advisorHistory: advisor.advisorMessages,
    }),
    setTimelineSnapshots: timeline.setTimelineSnapshots,
  });

  // ── Diplomacy ──
  const diplomacy = useDiplomacy({
    gameState: game.gameState,
    gameConfig: game.gameConfig,
    relations,
    setRelations,
    events: turn.events,
  });

  // ── Advisor ──
  const advisor = useAdvisor({
    gameState: game.gameState,
    gameConfig: game.gameConfig,
    events: turn.events,
    relations,
  });

  // ── Save/Load ──
  const save = useSaveLoad({
    checkpointVersion: turn.checkpointVersion,
    gameState: game.gameState
      ? {
          ...game.gameState,
          relations,
          chatThreads: diplomacy.chatThreads,
          timeline: timeline.timelineSnapshots,
          advisorHistory: advisor.advisorMessages,
          pendingOrders: turn.pendingOrders,
          completedStepIds: turn.completedStepIds,
        }
      : null,
    gameConfig: game.gameConfig,
    logs: turn.logs,
    events: turn.events,
    storySoFar: turn.storySoFar,
    completedStepIds: turn.completedStepIds,
    addLog: turn.addLog,
    refreshSavedGames: game.refreshSavedGames,
    initialGameIdLoaded: game.initialGameIdLoaded,
  });

  // ── Apply initial restore data from URL-loaded game ──
  const initialApplied = useRef(false);
  useEffect(() => {
    if (initialApplied.current) return;
    if (game.initialLogs.length > 0) {
      initialApplied.current = true;
      turn.setLogs(game.initialLogs);
      turn.setEvents(game.initialEvents);
      turn.setStorySoFar(game.initialStorySoFar);
      turn.setCompletedStepIds(game.initialCompletedStepIds);
      diplomacy.setChatThreads(game.gameState?.chatThreads || []);
      timeline.setTimelineSnapshots(game.gameState?.timeline || []);
      advisor.setAdvisorMessages(game.gameState?.advisorHistory || []);
      turn.setPendingOrders(game.gameState?.pendingOrders || []);
    }
  }, [
    game.initialLogs,
    game.initialEvents,
    game.initialStorySoFar,
    game.initialCompletedStepIds,
    game.gameState,
    turn,
    diplomacy,
    timeline,
    advisor,
  ]);

  // ── Game start handler (bridges game + turn + diplomacy + advisor state) ──
  const handleStartGame = useCallback(
    (config: GameConfig) => {
      const gameId = game.handleStartGame(config);
      save.setGameId(gameId);

      // Owner-facing analytics — a new game session was begun.
      trackCoreAction('game_started');

      // Reset subsystem state
      diplomacy.setChatThreads([]);
      advisor.setAdvisorMessages([]);
      timeline.setTimelineSnapshots([]);
      turn.setPendingOrders([]);

      turn.setLogs([
        { id: uid(), type: 'info', text: 'Welcome to Open Historia.' },
        { id: uid(), type: 'info', text: `Scenario: ${config.scenario.slice(0, 120)}...` },
        { id: uid(), type: 'info', text: `Difficulty: ${config.difficulty}` },
        { id: uid(), type: 'info', text: 'The AI Game Master is listening...' },
      ]);
      turn.setEvents([]);
      turn.setStorySoFar('');
      turn.setCompletedStepIds([]);
      setRelations([]);
    },
    [game, save, diplomacy, advisor, timeline, turn, setRelations]
  );

  // ── Load saved game handler ──
  const handleLoadSavedGame = useCallback(
    async (saveId: string) => {
      if (turn.processingTurn) return;
      try {
        const result = await game.handleLoadSavedGame(saveId);
        if (!result) {
          trackRestoreOutcome('unavailable', 'manual');
          turn.addLog(`Save "${saveId}" not found.`, 'error');
          return;
        }
        turn.setPendingOrders(result.state.pendingOrders || []);
        diplomacy.setChatThreads(result.state.chatThreads || []);
        advisor.setAdvisorMessages(result.state.advisorHistory || []);
        timeline.setTimelineSnapshots(result.state.timeline || []);
        setRelations(result.state.relations || []);
        turn.setEvents(result.events);
        turn.setStorySoFar(result.storySoFar);
        turn.setCompletedStepIds(result.completedStepIds);
        turn.setLogs([
          ...result.logs,
          {
            id: uid(),
            type: 'success' as LogEntry['type'],
            text: `Loaded save from ${new Date(Date.now()).toLocaleString()}.`,
          },
        ]);
        save.onLoadComplete(saveId);
        trackRestoreOutcome('success', 'manual');
        trackResumeResult(true);
      } catch (error) {
        trackRestoreOutcome('error', 'manual');
        throw error;
      }
    },
    [game, turn, save, diplomacy, advisor, timeline, setRelations]
  );

  // ── Save & Exit (reset all subsystems) ──
  const handleSaveAndExit = useCallback(async () => {
    if (turn.processingTurn || !(await save.handleSaveAndExit())) return;
    setPanel(null);
    setPickerReturn(undefined);
    game.setGameConfig(null);
    game.setGameState(null);
    game.setShowPresets(true);
    turn.setLogs([]);
    turn.setEvents([]);
    turn.setStorySoFar('');
    turn.setCompletedStepIds([]);
    turn.setPendingOrders([]);
    diplomacy.setChatThreads([]);
    setRelations([]);
    timeline.setTimelineSnapshots([]);
    advisor.setAdvisorMessages([]);
    await game.refreshSavedGames();
  }, [save, game, turn, diplomacy, timeline, advisor, setRelations]);

  // ── Year flash tracking ──
  const prevTurnRef = useRef<number | null>(null);
  const [yearFlash, setYearFlash] = useState(false);

  useEffect(() => {
    if (
      game.gameState &&
      prevTurnRef.current !== null &&
      prevTurnRef.current !== game.gameState.turn
    ) {
      setYearFlash(true);
      const timer = setTimeout(() => setYearFlash(false), 600);
      return () => clearTimeout(timer);
    }
    if (game.gameState) prevTurnRef.current = game.gameState.turn;
  }, [game.gameState]);

  // ── Render ──

  if (game.loading) {
    return <MapLoadingState />;
  }

  // World topology failed to load (or returned empty) — show a polished
  // fallback that still explains the situation instead of a blank map.
  if (game.provincesCache.length === 0) {
    return <MapUnavailableState error={game.worldLoadError} onRetry={game.retryWorldLoad} />;
  }

  if (initialGameId && game.initialRestoreUnavailable && !game.gameConfig) {
    return <SaveUnavailableState onRetry={game.retryWorldLoad} />;
  }

  // Phase 1: Preset selection
  if (game.showPresets && !game.gameConfig) {
    return (
      <PresetBrowser
        returnTo={pickerReturn}
        onSelectPreset={(preset, category) => {
          setPickerReturn(category ? { category, id: preset.id } : undefined);
          game.handleSelectPreset(preset);
          recordGameStep('scenario_selected');
        }}
        onCustomScenario={() => {
          setPickerReturn(undefined);
          game.handleCustomScenario();
          recordGameStep('scenario_selected');
        }}
        savedGames={game.savedGames}
        savesLoading={game.savesLoading}
        onLoadSavedGame={handleLoadSavedGame}
        onDeleteSavedGame={game.handleDeleteSavedGame}
        getNationName={game.getNationLabel}
        authSession={game.authSession}
        onRefreshSavedGames={game.refreshSavedGames}
      />
    );
  }

  // Phase 2: Game setup
  if (!game.gameConfig) {
    return (
      <GameSetup
        provinces={game.provincesCache}
        onStartGame={handleStartGame}
        onBack={() => {
          game.setShowPresets(true);
          game.setSelectedPreset(null);
        }}
        preset={
          game.selectedPreset
            ? {
                id: game.selectedPreset.id,
                year: game.selectedPreset.year,
                scenario: game.selectedPreset.scenario,
                difficulty: game.selectedPreset.difficulty,
                suggestedNations: game.selectedPreset.suggestedNations,
                scenarioName: game.selectedPreset.name,
              }
            : null
        }
      />
    );
  }

  // Phase 3: Main game
  const { gameState } = game;
  const storyPath = game.selectedPreset?.storyPath;
  const story = storyPath ? storyProgress(storyPath, turn.completedStepIds) : null;
  const nextStep = story?.current;
  const latestDispatch =
    [...turn.logs].reverse().find((entry) => entry.narrative)?.text || turn.storySoFar || null;
  const lastEvent = turn.events.at(-1);
  const closePanel = () => setPanel(null);
  const advance = () => {
    // Only explicitly queued orders enter a turn. Never advance past an unfinished draft.
    if (orderInput.current?.value.trim()) {
      if (panel === 'Orders') orderInput.current.focus();
      else setPanel('Orders');
      return;
    }
    turn.handleNextTurn();
  };

  return (
    <main className="campaign-shell relative w-screen h-screen overflow-hidden bg-slate-950 text-slate-100">
      <CampaignCloudPanel
        open={accountOpen}
        setOpen={setAccountOpen}
        user={game.authSession?.user}
        processing={turn.processingTurn}
        onSave={save.handleSaveGame}
        onLoad={handleLoadSavedGame}
      />
      {gameState && (
        <>
          <header className="campaign-hud">
            <a href="/" aria-label="Open Historia home">
              Open Historia
            </a>
            <span>
              {gameState.players['player'].name} · <b>{gameState.turn}</b>
            </span>
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.focus();
                setPanel('Menu');
              }}
            >
              Menu
            </button>
          </header>
          <button
            type="button"
            className="campaign-objective"
            onClick={(event) => {
              event.currentTarget.focus();
              setPanel('Journey');
            }}
          >
            <span>
              {storyPath
                ? `${story?.completed.length ?? 0} / ${storyPath.steps.length} milestones`
                : 'Your next chapter'}
            </span>
            <strong>
              {nextStep?.objective ||
                (storyPath
                  ? 'The story is yours to continue.'
                  : 'Choose a province. Give an order. Shape what happens next.')}
            </strong>
          </button>
          <CouncilDispatch
            narrative={latestDispatch}
            urgent={lastEvent?.type === 'war' || lastEvent?.type === 'crisis'}
            onOrders={() => setPanel('Orders')}
            onAdvisor={() => setPanel('Advisor')}
          />
          <nav className="campaign-dock" aria-label="Campaign controls">
            {['Orders', 'Journey', 'Diplomacy', 'Relations', 'Advisor', 'Timeline'].map((name) => (
              <button
                type="button"
                key={name}
                onClick={(event) => {
                  event.currentTarget.focus();
                  setPanel(name);
                }}
              >
                {name}
                {name === 'Orders' && turn.pendingOrders.length > 0
                  ? ` (${turn.pendingOrders.length})`
                  : ''}
              </button>
            ))}
          </nav>
        </>
      )}
      {/* Top Bar */}
      {gameState && (
        <CampaignPanel name="Menu" open={panel === 'Menu'} onClose={closePanel}>
          <div className="campaign-toolbar absolute top-0 left-0 w-full p-2 bg-gradient-to-b from-slate-950/90 to-transparent pointer-events-none flex justify-center items-center gap-8 text-slate-200 font-mono text-lg z-10">
            {/* On narrow screens the control pill exceeds the viewport — let it
              scroll inside itself (max-w-full + overflow-x-auto) so it never
              forces horizontal scroll on the whole page. */}
            <div className="max-w-full overflow-x-auto bg-slate-900/80 px-3 py-2 sm:px-4 rounded-full border border-slate-700 backdrop-blur pointer-events-auto flex items-center gap-3 sm:gap-4">
              <div className={yearFlash ? 'animate-flash-border rounded px-1 -mx-1' : ''}>
                <span className="text-slate-500 text-sm uppercase mr-2">Year</span>
                <span className="font-bold">{gameState.turn}</span>
              </div>
              <div className="w-px h-6 bg-slate-700" />
              <div>
                <span className="text-blue-400 text-sm uppercase mr-2">Nation</span>
                <span className="font-bold">{gameState.players['player'].name}</span>
              </div>
              <div className="w-px h-6 bg-slate-700" />
              <button
                type="button"
                onClick={save.handleSaveGame}
                className="bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold px-3 py-1 rounded transition-colors uppercase"
                title={
                  save.lastSaveTime
                    ? `Last: ${new Date(save.lastSaveTime).toLocaleString()}`
                    : 'Save'
                }
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => {
                  closePanel();
                  setAccountOpen(true);
                }}
                className="bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold px-3 py-1 rounded"
              >
                Account & saves
              </button>
              <button
                type="button"
                onClick={handleSaveAndExit}
                className="bg-rose-800 hover:bg-rose-700 text-white text-xs font-bold px-3 py-1 rounded transition-colors uppercase"
                title="Save game and return to main menu"
              >
                Save & Exit
              </button>
              <button
                type="button"
                onClick={() => {
                  game.refreshSavedGames();
                  closePanel();
                  save.setShowSavesPanel(true);
                }}
                className="bg-sky-700 hover:bg-sky-600 text-white text-xs font-bold px-3 py-1 rounded transition-colors uppercase"
              >
                Saves ({game.savedGames.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  closePanel();
                  save.setShowPromptSettings(true);
                }}
                className="bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold px-2 py-1 rounded transition-colors"
                title="Prompt Settings"
              >
                Settings
              </button>
              <div className="w-px h-6 bg-slate-700" />
              <div className="flex items-center gap-2 pointer-events-auto">
                <select
                  aria-label="Time per turn"
                  value={turn.timeStep}
                  onChange={(e) => turn.setTimeStep(e.target.value)}
                  className="bg-slate-800 text-white text-xs border border-slate-700 rounded px-2 py-1 outline-none"
                >
                  <option value="5d">5 Days</option>
                  <option value="1m">1 Month</option>
                  <option value="6m">6 Months</option>
                  <option value="1y">1 Year</option>
                  <option value="custom">Custom...</option>
                </select>
                {turn.timeStep === 'custom' && (
                  <input
                    type="text"
                    value={turn.customTime}
                    onChange={(e) => turn.setCustomTime(e.target.value)}
                    aria-label="Custom time per turn"
                    placeholder="e.g. 2 years"
                    className="bg-slate-800 text-white text-xs border border-slate-700 rounded px-2 py-1 w-20 outline-none"
                  />
                )}
                <button
                  type="button"
                  onClick={advance}
                  disabled={turn.processingTurn}
                  className={`bg-amber-700 hover:bg-amber-600 disabled:opacity-50 text-white text-xs font-bold px-3 py-1 rounded transition-colors uppercase ${turn.processingTurn ? 'animate-pulse-glow' : ''}`}
                >
                  {turn.processingTurn ? 'Processing...' : 'Advance'}
                </button>
              </div>
            </div>
          </div>
        </CampaignPanel>
      )}

      {/* Map */}
      {gameState && (
        <div className="campaign-map absolute inset-0">
          <MapView
            provinces={gameState.provinces}
            players={gameState.players}
            onSelectProvince={game.handleSelectProvince}
            selectedProvinceId={gameState.selectedProvinceId}
            theme={gameState.theme}
            relations={relations}
          />
        </div>
      )}

      {/* Command Terminal + Advance Button (bottom-left) */}
      <CampaignPanel name="Orders" open={panel === 'Orders'} onClose={closePanel}>
        <div className="campaign-commands absolute bottom-[140px] left-4 z-20">
          <CommandTerminal
            key={save.terminalSession}
            inputRef={orderInput}
            logs={turn.logs}
            onCommand={turn.queueOrder}
            processing={turn.processingTurn}
          />
          {/* Inline advance bar below terminal */}
          <div className="mt-1 flex items-center gap-2 bg-slate-900/90 border border-slate-700 rounded px-2 py-1.5 backdrop-blur font-mono">
            {turn.pendingOrders.length > 0 && (
              <span className="text-amber-400 text-xs">
                {turn.pendingOrders.length} order{turn.pendingOrders.length > 1 ? 's' : ''} queued
              </span>
            )}
            {turn.pendingOrders.length === 0 && (
              <span className="text-slate-500 text-xs">No orders queued</span>
            )}
            <button
              type="button"
              onClick={turn.clearOrders}
              disabled={turn.pendingOrders.length === 0 || turn.processingTurn}
              className="text-xs text-slate-400 hover:text-slate-200 disabled:opacity-30 px-1"
              title="Clear queued orders"
            >
              Clear
            </button>
            <div className="flex-1" />
            <button
              type="button"
              onClick={(event) => {
                // Disabling a focused Advance can strand keyboard users outside the dialog.
                if (event.detail === 0 && !orderInput.current?.value.trim()) {
                  orderInput.current?.focus({ preventScroll: true });
                }
                advance();
              }}
              disabled={turn.processingTurn}
              className={`bg-amber-700 hover:bg-amber-600 disabled:opacity-50 text-white text-xs font-bold px-4 py-1 rounded transition-colors uppercase ${turn.processingTurn ? 'animate-pulse-glow' : ''}`}
            >
              {turn.processingTurn ? 'Processing...' : 'Advance'}
            </button>
          </div>
        </div>
      </CampaignPanel>

      {/* Story Path (top-left) */}
      <CampaignPanel name="Journey" open={panel === 'Journey'} onClose={closePanel}>
        {gameState && storyPath ? (
          <StoryPath storyPath={storyPath} completedStepIds={turn.completedStepIds} />
        ) : (
          <div className="campaign-briefing">
            <p>{game.gameConfig?.scenario}</p>
            <p>
              Start with a promise to your nation. Queue an order, advance time, then read the
              consequences. Diplomacy can open another path. Your timeline keeps each turning point
              so you can return and try a different future.
            </p>
            <button type="button" onClick={() => setPanel('Orders')}>
              Give your first order
            </button>
          </div>
        )}
      </CampaignPanel>

      {/* Diplomacy Chat (top-right) */}
      {gameState && (
        <CampaignPanel name="Diplomacy" open={panel === 'Diplomacy'} onClose={closePanel}>
          <DiplomacyChat
            chatThreads={diplomacy.chatThreads}
            provinces={gameState.provinces}
            players={gameState.players}
            playerNationName={gameState.players['player'].name}
            currentYear={gameState.turn}
            onSendMessage={diplomacy.handleSendChatMessage}
            onCreateThread={diplomacy.handleCreateThread}
            selectedProvinceId={gameState.selectedProvinceId}
            processing={diplomacy.processingChat}
          />
        </CampaignPanel>
      )}

      {/* Relations Panel (bottom-right) */}
      {gameState && (
        <CampaignPanel name="Relations" open={panel === 'Relations'} onClose={closePanel}>
          {relations.length > 0 ? (
            <div className="campaign-relations absolute bottom-[140px] right-4 z-20">
              <RelationsPanel
                relations={relations}
                playerNationName={gameState.players['player'].name}
              />
            </div>
          ) : (
            <p>
              No diplomatic relations have been established yet. Open Diplomacy to begin a
              conversation.
            </p>
          )}
        </CampaignPanel>
      )}

      {/* Advisor */}
      {gameState && (
        <CampaignPanel name="Advisor" open={panel === 'Advisor'} onClose={closePanel}>
          <Advisor
            messages={advisor.advisorMessages}
            input={advisor.draft}
            onInputChange={advisor.editDraft}
            failedQuestion={advisor.failedQuestion}
            onAskAdvisor={advisor.handleAskAdvisor}
            processing={advisor.processingAdvisor}
            playerNation={gameState.players['player'].name}
            currentYear={gameState.turn}
          />
        </CampaignPanel>
      )}

      {/* Timeline (bottom) — always visible during gameplay for empty-state guidance */}
      <CampaignPanel name="Timeline" open={panel === 'Timeline'} onClose={closePanel}>
        <Timeline
          embedded
          snapshots={timeline.timelineSnapshots}
          activeSnapshotId={gameState?.currentTimelineSnapshotId}
          currentYear={gameState?.turn || 0}
          onRewind={timeline.handleTimelineRewind}
          onBranch={timeline.handleTimelineBranch}
        />
      </CampaignPanel>

      {/* Processing overlay */}
      {turn.processingTurn && (
        <div className="absolute inset-0 z-30 pointer-events-none overflow-hidden">
          <div
            className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-amber-500/30 to-transparent"
            style={{ animation: 'scanline 2s linear infinite' }}
          />
          <div className="absolute inset-0 bg-slate-950/10" />
        </div>
      )}

      {/* Save notification */}
      {save.showSaveNotif && (
        <div className="campaign-save-notification pointer-events-none absolute top-20 right-4 text-sm text-emerald-400 font-mono bg-slate-900/90 px-3 py-2 rounded border border-emerald-700 shadow-lg animate-slide-down z-40">
          Game Saved
        </div>
      )}

      {/* Saves Panel */}
      {save.showSavesPanel && (
        <div className="fixed inset-0 z-40 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-hidden rounded-lg border border-slate-700 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h2 className="text-sm uppercase tracking-wide text-slate-200 font-bold">
                Saved Games
              </h2>
              <button
                type="button"
                onClick={() => save.setShowSavesPanel(false)}
                className="text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1 rounded"
              >
                Close
              </button>
            </div>
            {deleteError && (
              <p role="alert" className="px-4 py-2 text-sm text-rose-300">
                {deleteError}
              </p>
            )}
            <div className="max-h-[70vh] overflow-y-auto">
              {game.savedGames.length === 0 && (
                <div className="px-4 py-6 text-sm text-slate-400">No saves yet.</div>
              )}
              {game.savedGames.map((s) => (
                <div
                  key={`${s.id}-${s.timestamp}`}
                  className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="text-sm text-slate-100 truncate">
                      {s.id === 'autosave' ? 'Autosave' : 'Manual Save'}
                      {' · '}
                      {game.getNationLabel(s.gameConfig.playerNationId)}
                      {' · '}
                      {s.gameConfig.provider}/{s.gameConfig.model}
                    </div>
                    <div className="text-xs text-slate-400 truncate">
                      {new Date(s.timestamp).toLocaleString()} · Turn {s.gameState.turn}
                    </div>
                    <div className="text-xs text-slate-500 truncate">{s.gameConfig.scenario}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleLoadSavedGame(s.id)}
                      className="bg-amber-700 hover:bg-amber-600 text-white text-xs font-bold px-3 py-1 rounded uppercase"
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!confirmDeleteSave(s, game.getNationLabel(s.gameConfig.playerNationId)))
                          return;
                        setDeleteError(null);
                        try {
                          await game.handleDeleteSavedGame(s.id);
                        } catch (cause) {
                          const message =
                            cause instanceof Error
                              ? cause.message
                              : 'Delete failed; local campaign kept.';
                          setDeleteError(message);
                          turn.addLog(message, 'error');
                        }
                      }}
                      className="bg-rose-700 hover:bg-rose-600 text-white text-xs font-bold px-3 py-1 rounded uppercase"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Prompt Settings */}
      <PromptSettings
        open={save.showPromptSettings}
        onClose={() => save.setShowPromptSettings(false)}
      />
    </main>
  );
}

export default function GameClient(props: { initialGameId?: string } = {}) {
  return (
    <Suspense fallback={<MapLoadingState />}>
      <GameClientInner {...props} />
    </Suspense>
  );
}
