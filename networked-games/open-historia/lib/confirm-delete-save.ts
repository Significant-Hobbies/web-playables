import type { SavedGame } from './game-storage';

export function confirmDeleteSave(save: SavedGame, nation: string): boolean {
  const kind = save.id === 'autosave' ? 'autosave' : 'manual save';
  const date = new Date(save.timestamp).toLocaleString();
  return window.confirm(
    `Delete this ${kind} for ${nation}, year ${save.gameState.turn} (${date})?\nThis cannot be undone.`
  );
}
