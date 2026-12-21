import React, { useEffect, useRef, useState } from 'react';

import { authClient } from '@/lib/auth-client';
import { MAX_SLOTS } from '@/lib/cloud-saves/contract';
import {
  GuestUploadError,
  guestSavedGames,
  uploadLocalSavesToCloud,
  type SavedGame,
} from '@/lib/game-storage';

const UPLOAD_PROMPTED_KEY = 'oh_upload_prompted';

interface UserMenuProps {
  getNationName?: (id: string) => string;
  user: { id: string; name: string; email: string };
  onRefreshSaves?: () => void;
}

export default function UserMenu({ user, getNationName, onRefreshSaves }: UserMenuProps) {
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<string | null>(null);
  const [showUploadPrompt, setShowUploadPrompt] = useState(false);

  useEffect(() => {
    const alreadyPrompted = localStorage.getItem(`${UPLOAD_PROMPTED_KEY}:${user.email}`);
    if (alreadyPrompted) return;
    const localSaves = guestSavedGames();
    if (localSaves.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShowUploadPrompt(true);
    }
  }, [user.email]);

  const dialog = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<SavedGame[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState(false);

  const chooseSaves = () => {
    const saves = guestSavedGames();
    setUploadResult(null);
    setFailed(false);
    if (!saves.length) {
      setUploadResult('No guest campaigns found in this browser.');
      return;
    }
    setChoices(saves);
    setSelected(new Set(saves.length === 1 ? [saves[0].id] : []));
    dialog.current?.showModal();
  };

  const handleUpload = async () => {
    if (uploading || !selected.size || selected.size > MAX_SLOTS) return;
    dialog.current?.close();
    setUploading(true);
    try {
      dismissPrompt();
      const result = await uploadLocalSavesToCloud(
        user.id,
        choices.filter((save) => selected.has(save.id))
      );
      setUploadResult(
        `${result.uploaded} uploaded · ${result.alreadyPresent} already present${result.conflicts.length ? ` · ${result.conflicts.length} kept locally` : ''}.`
      );
      onRefreshSaves?.();
    } catch (error) {
      setFailed(true);
      setUploadResult(
        error instanceof GuestUploadError
          ? error.message
          : 'Upload incomplete. No guest copies were removed. Review your saves before retrying.'
      );
    } finally {
      setUploading(false);
      setChoices([]);
    }
  };

  const dismissPrompt = () => {
    setShowUploadPrompt(false);
    localStorage.setItem(`${UPLOAD_PROMPTED_KEY}:${user.email}`, '1');
  };

  const handleSignOut = async () => {
    await authClient.signOut();
    window.location.reload();
  };

  const initial = (user.name || user.email || '?').charAt(0).toUpperCase();

  return (
    <div className="flex flex-col items-end gap-2">
      {/* Upload prompt banner */}
      {showUploadPrompt && (
        <div className="bg-sky-900/50 border border-sky-700/40 rounded-xl px-3 py-2.5 text-xs text-sky-200 flex items-center gap-2 backdrop-blur-sm animate-slide-down">
          <span>Upload local saves to play on another device.</span>
          <button
            type="button"
            onClick={dismissPrompt}
            className="text-sky-300 hover:text-sky-300 text-[11px] transition-colors"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex flex-wrap justify-end items-center gap-2">
        <div className="w-7 h-7 rounded-full bg-amber-900/40 border border-amber-700/30 flex items-center justify-center text-[11px] font-bold text-amber-400 shrink-0">
          {initial}
        </div>
        <span className="text-xs text-slate-500 hidden sm:inline max-w-[120px] truncate">
          {user.name || user.email}
        </span>
        <button
          type="button"
          onClick={chooseSaves}
          disabled={uploading}
          className="text-[11px] uppercase bg-sky-800/50 hover:bg-sky-700/60 disabled:opacity-50 text-white font-bold px-2.5 py-1.5 rounded-lg transition-colors border border-sky-700/30"
          title="Upload local saves to cloud"
        >
          {uploading ? 'Uploading...' : 'Upload Saves'}
        </button>
        <button
          type="button"
          disabled={uploading}
          onClick={handleSignOut}
          className="text-[11px] uppercase bg-slate-800/50 hover:bg-slate-700/60 text-slate-300 font-bold px-2.5 py-1.5 rounded-lg transition-colors border border-slate-700/30"
        >
          Sign Out
        </button>
      </div>
      {uploadResult && (
        <p
          role="status"
          className={`text-xs text-right ${failed ? 'text-rose-300' : 'text-emerald-300'}`}
        >
          {uploadResult}
        </p>
      )}
      <dialog
        ref={dialog}
        aria-label="Upload guest campaigns"
        onClose={() => setChoices([])}
        className="fixed inset-0 m-auto w-[min(28rem,92vw)] max-h-[90dvh] rounded-2xl border border-slate-700 bg-slate-950 p-5 text-slate-100 backdrop:bg-black/75"
      >
        <h2 className="font-serif text-xl font-bold text-amber-400">Upload guest campaigns</h2>
        <p className="mt-2 text-sm text-slate-300 break-all">{user.email}</p>
        <p className="my-3 text-xs text-slate-400">
          Choose up to {MAX_SLOTS} campaigns. Your originals stay in this browser.
        </p>
        <div className="max-h-[40dvh] overflow-y-auto divide-y divide-slate-800">
          {choices.map((save, index) => (
            <label key={save.id} className="flex items-center gap-3 py-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-amber-400"
                checked={selected.has(save.id)}
                disabled={!selected.has(save.id) && selected.size >= MAX_SLOTS}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(save.id);
                  else next.delete(save.id);
                  setSelected(next);
                }}
              />
              <span className="min-w-0 break-words">
                {index + 1}.{' '}
                {getNationName?.(save.gameConfig.playerNationId) || save.gameConfig.playerNationId}{' '}
                · Year {String(save.gameState.turn ?? '?')}
                <span className="block text-xs text-slate-400">
                  {String(save.gameConfig.scenario ?? '').slice(0, 48)} ·{' '}
                  {new Date(save.timestamp).toLocaleString()}
                </span>
              </span>
            </label>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap justify-between items-center gap-2 text-sm">
          <button
            type="button"
            className="py-2 text-slate-300"
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!selected.size || uploading}
            onClick={handleUpload}
            className="rounded-lg bg-amber-400 text-slate-950 font-bold px-3 py-2 disabled:opacity-50"
          >
            Upload selected ({selected.size})
          </button>
        </div>
      </dialog>
    </div>
  );
}
