import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { trackCoreAction } from '@/lib/analytics';
import type { LogEntry } from '@/lib/game-storage';
import { autoSave, cancelAutoSave, saveGame } from '@/lib/game-storage';
import type { GameConfig, GameEvent, GameState } from '@/lib/types';

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useSaveLoad(deps: {
  checkpointVersion: number;
  gameState: GameState | null;
  gameConfig: GameConfig | null;
  logs: LogEntry[];
  events: GameEvent[];
  storySoFar: string;
  completedStepIds: string[];
  addLog: (text: string, type?: LogEntry['type']) => void;
  refreshSavedGames: () => Promise<void>;
  initialGameIdLoaded: string | null;
}) {
  const {
    checkpointVersion,
    gameState,
    gameConfig,
    logs,
    events,
    storySoFar,
    completedStepIds,
    addLog,
    refreshSavedGames,
    initialGameIdLoaded,
  } = deps;

  const [currentGameId, setCurrentGameId] = useState<string | null>(null);
  const [terminalSession, setTerminalSession] = useState(0);
  const [lastSaveTime, setLastSaveTime] = useState<number | null>(null);
  const [showSaveNotif, setShowSaveNotif] = useState(false);
  const [showSavesPanel, setShowSavesPanel] = useState(false);
  const [showPromptSettings, setShowPromptSettings] = useState(false);

  // Initialize from URL-loaded game
  useEffect(() => {
    if (initialGameIdLoaded) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCurrentGameId(initialGameIdLoaded);
    }
  }, [initialGameIdLoaded]);

  const continueCopy = useCallback(
    (id: string) => {
      setCurrentGameId(id);
      window.history.replaceState(null, '', `/play/${encodeURIComponent(id)}`);
      addLog(
        'Another tab changed this campaign. Your progress is saved in a separate copy.',
        'info'
      );
      void refreshSavedGames();
    },
    [addLog, refreshSavedGames]
  );

  const handleSaveGame = useCallback(async () => {
    if (!gameState || !gameConfig) return false;
    try {
      const id = currentGameId || uid();
      const savedId = await saveGame(
        gameState,
        gameConfig,
        logs,
        id,
        events,
        storySoFar,
        completedStepIds
      );
      if (savedId !== id) continueCopy(savedId);
      else if (!currentGameId) {
        setCurrentGameId(id);
        window.history.replaceState(null, '', `/play/${encodeURIComponent(id)}`);
      }
      setLastSaveTime(Date.now());
      setShowSaveNotif(true);
      setTimeout(() => setShowSaveNotif(false), 2000);
      await refreshSavedGames();
      trackCoreAction('game_saved');
      addLog('Game saved.', 'success');
      return true;
    } catch (error) {
      addLog(`Save failed: ${error instanceof Error ? error.message : 'Unknown error'}`, 'error');
      return false;
    }
  }, [
    gameState,
    gameConfig,
    logs,
    events,
    storySoFar,
    completedStepIds,
    currentGameId,
    continueCopy,
    refreshSavedGames,
    addLog,
  ]);

  const handleSaveAndExit = useCallback(async (): Promise<boolean> => {
    if (!gameState || !gameConfig) return false;
    if (!(await handleSaveGame())) return false;
    setCurrentGameId(null);
    window.history.replaceState(null, '', '/play');
    return true;
  }, [gameState, gameConfig, handleSaveGame]);

  // Set game ID when a new game starts
  const setGameId = useCallback((id: string) => {
    setCurrentGameId(id);
  }, []);

  // Load a save and set the current game ID
  const onLoadComplete = useCallback((saveId: string) => {
    setTerminalSession((session) => session + 1);
    setCurrentGameId(saveId);
    setShowSavesPanel(false);
  }, []);

  // Persist completed turns and explicit cancellations before paint. Restoring
  // a save, rewinding and ordinary UI updates stay debounced.
  const savedVersion = useRef(checkpointVersion);
  useLayoutEffect(() => {
    const committed = savedVersion.current !== checkpointVersion;
    savedVersion.current = checkpointVersion;
    if (!gameState || !gameConfig || !currentGameId) {
      cancelAutoSave();
      return;
    }
    try {
      autoSave(
        gameState,
        gameConfig,
        logs,
        events,
        2000,
        currentGameId,
        storySoFar,
        completedStepIds,
        committed ? 'checkpoint' : 'debounced',
        continueCopy
      );
    } catch {
      // Recording this once also schedules a normal retry with the latest state.
      addLog(
        'Could not save your changes on this device. Keep this tab open and retry Save from Menu.',
        'error'
      );
    }
  }, [
    gameState,
    gameConfig,
    logs,
    events,
    currentGameId,
    continueCopy,
    storySoFar,
    completedStepIds,
    checkpointVersion,
    addLog,
  ]);

  return {
    currentGameId,
    terminalSession,
    setGameId,
    lastSaveTime,
    showSaveNotif,
    showSavesPanel,
    setShowSavesPanel,
    showPromptSettings,
    setShowPromptSettings,
    handleSaveGame,
    handleSaveAndExit,
    onLoadComplete,
  };
}
