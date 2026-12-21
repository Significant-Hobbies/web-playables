import type React from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { LogEntry } from '@/lib/game-storage';

interface CommandTerminalProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  logs: LogEntry[];
  onCommand: (cmd: string) => void;
  processing?: boolean;
}

const COMMAND_SUGGESTIONS = [
  'Declare war on',
  'Send trade offer to',
  'Form alliance with',
  'Send diplomatic message to',
  'Build military units',
  'Develop infrastructure',
  'Research technology',
  'Wait / Advance Time by',
];

function loadCommandHistory(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const saved = localStorage.getItem('oh_command_history');
    if (!saved) return [];
    const parsed = JSON.parse(saved) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

export default function CommandTerminal({
  inputRef,
  logs,
  onCommand,
  processing,
}: CommandTerminalProps) {
  const [input, setInput] = useState('');
  const [commandHistory, setCommandHistory] = useState<string[]>(() => loadCommandHistory());
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const draftBeforeHistory = useRef('');
  const logViewportRef = useRef<HTMLDivElement>(null);
  const prevLogCountRef = useRef(logs.length);

  // Track which logs are "new" (appended since last render) for entry animations
  const newLogStartIndex = prevLogCountRef.current;
  useEffect(() => {
    prevLogCountRef.current = logs.length;
  }, [logs.length]);

  const previousTail = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const viewport = logViewportRef.current;
    if (!viewport) return;
    let readFraction = 0;
    const alignOpening = (entry: Element) => {
      const box = entry.getBoundingClientRect();
      viewport.scrollTop +=
        box.top - viewport.getBoundingClientRect().top - 12 + box.height * readFraction;
    };
    const positionLog = () => {
      // Only consume new entries once the dialog has a layout. A restored
      // campaign can already have a dispatch when Orders first opens.
      const tail = previousTail.current;
      const latest = logs.at(-1)?.id;
      if (latest === tail) return;
      previousTail.current = latest;
      // The log is capped, so compare IDs even when the length is unchanged.
      for (let i = logs.length - 1; i >= 0 && logs[i].id !== tail; i--) {
        // Keep the latest queued command or failure visible on restore.
        // World updates belonging to a report still start at its first line.
        if (logs[i].type === 'command' || logs[i].type === 'error') break;
        if (!logs[i].narrative) continue;
        const entry = viewport.children[i];
        if (!entry) break;
        alignOpening(entry);
        return entry;
      }
      viewport.scrollTop = viewport.scrollHeight;
    };

    let opening: Element | undefined;
    let width = 0;
    let height = 0;
    let alignedTop = 0;
    const observer = new ResizeObserver(updatePosition);
    function stop() {
      observer.disconnect();
      viewport?.removeEventListener('scroll', onScroll);
    }
    function onScroll() {
      // Ignore automatic scroll adjustments during reflow. Track the reader's
      // progress within the dispatch until they scroll into another entry.
      if (
        !viewport ||
        !opening ||
        viewport.clientWidth !== width ||
        viewport.clientHeight !== height ||
        viewport.scrollTop === alignedTop
      )
        return;
      const box = opening.getBoundingClientRect();
      const offset = viewport.getBoundingClientRect().top + 12 - box.top;
      if (offset < 0 || offset >= box.height) return stop();
      readFraction = offset / box.height;
      alignedTop = viewport.scrollTop;
    }
    function updatePosition() {
      if (!viewport?.clientHeight) return;
      if (opening) alignOpening(opening);
      else opening = positionLog();
      if (!opening) return stop();
      width = viewport.clientWidth;
      height = viewport.clientHeight;
      alignedTop = viewport.scrollTop;
    }
    viewport.addEventListener('scroll', onScroll);
    observer.observe(viewport);
    updatePosition();
    return stop;
  }, [logs]);

  // Derived state for suggestions
  const filteredSuggestions = useMemo(() => {
    const query = input.trim().toLowerCase();
    if (!query) return COMMAND_SUGGESTIONS;
    return COMMAND_SUGGESTIONS.filter((cmd) => cmd.toLowerCase().includes(query));
  }, [input]);

  const suggestionRef = useRef<HTMLButtonElement>(null);
  // Typing can open the list while the sticky heading covers its first row.
  // Reveal that row without selecting it or changing what Enter queues.
  const visibleSuggestion = filteredSuggestions[Math.max(0, selectedSuggestionIndex)];
  useLayoutEffect(() => {
    if (showSuggestions && visibleSuggestion) {
      suggestionRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [showSuggestions, visibleSuggestion]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;

    // Add to history
    const newHistory = [input, ...commandHistory.filter((cmd) => cmd !== input)].slice(0, 50);
    setCommandHistory(newHistory);
    try {
      localStorage.setItem('oh_command_history', JSON.stringify(newHistory));
    } catch {
      // History is best-effort only; command submission should never fail here.
    }

    onCommand(input);
    inputRef.current?.focus();
    setInput('');
    setHistoryIndex(-1);
    setShowSuggestions(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const suggesting = showSuggestions && filteredSuggestions.length > 0;
    if (e.key === 'Tab') {
      setShowSuggestions(false);
      return;
    }
    if (e.key === 'Escape' && suggesting) {
      e.preventDefault();
      setShowSuggestions(false);
      return;
    }
    if (e.key === 'Enter' && suggesting && selectedSuggestionIndex >= 0) {
      e.preventDefault();
      setInput(filteredSuggestions[selectedSuggestionIndex]);
      setHistoryIndex(-1);
      setShowSuggestions(false);
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const up = e.key === 'ArrowUp';
    if (suggesting || (!up && !input.trim() && historyIndex < 0)) {
      const count = filteredSuggestions.length;
      setShowSuggestions(true);
      setSelectedSuggestionIndex((prev) =>
        !suggesting ? 0 : up && prev <= 0 ? count - 1 : (prev + (up ? -1 : 1)) % count
      );
      return;
    }

    // Restore the unfinished order when returning from command history.
    if (up && historyIndex === -1) draftBeforeHistory.current = input;
    if (!up && historyIndex === -1) return;
    const next = up ? Math.min(historyIndex + 1, commandHistory.length - 1) : historyIndex - 1;
    setHistoryIndex(next);
    setInput(next < 0 ? draftBeforeHistory.current : commandHistory[next]);
    setShowSuggestions(false);
  };

  return (
    <div className="campaign-terminal relative w-[32rem] max-w-[90vw] h-64 bg-slate-950/90 border border-slate-700 rounded-lg shadow-2xl grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] font-mono text-sm overflow-hidden backdrop-blur-md">
      {/* Log Display */}
      <div
        ref={logViewportRef}
        className="col-start-1 row-start-1 overflow-y-auto p-4 space-y-2 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-transparent"
      >
        {logs.length === 0 && (
          <div className="text-slate-500 italic">History awaits your command...</div>
        )}
        {/* eslint-disable-next-line react-hooks/refs */}
        {logs.map((log, idx) => {
          const isNew = idx >= newLogStartIndex;
          const staggerDelay = isNew ? `${(idx - newLogStartIndex) * 50}ms` : undefined;
          const entryAnim = isNew ? 'animate-slide-in-left' : '';
          const flashAnim =
            isNew && (log.type === 'capture' || log.type === 'war' || log.type === 'crisis')
              ? 'animate-flash-border'
              : '';

          if (log.type === 'capture') {
            return (
              <div
                key={log.id}
                className={`px-2 py-1.5 rounded bg-amber-900/30 border-l-2 border-amber-500 ${entryAnim} ${flashAnim}`}
                style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
              >
                <span className="text-amber-400 font-bold text-xs uppercase tracking-wider">
                  TERRITORY CAPTURED
                </span>
                <div className="text-amber-200 font-bold mt-0.5">{log.text}</div>
              </div>
            );
          }
          if (log.type === 'war') {
            return (
              <div
                key={log.id}
                className={`px-2 py-1 rounded bg-red-950/30 border-l-2 border-red-500 ${entryAnim} ${flashAnim}`}
                style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
              >
                <span className="text-red-400 font-bold text-[10px] uppercase tracking-wider mr-1">
                  WAR
                </span>
                <span className="text-red-300">{log.text}</span>
              </div>
            );
          }
          if (log.type === 'diplomacy') {
            return (
              <div
                key={log.id}
                className={`px-2 py-1 rounded bg-sky-950/30 border-l-2 border-sky-500 ${entryAnim}`}
                style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
              >
                <span className="text-sky-400 font-bold text-[10px] uppercase tracking-wider mr-1">
                  DIPLOMACY
                </span>
                <span className="text-sky-200">{log.text}</span>
              </div>
            );
          }
          if (log.type === 'economy') {
            return (
              <div
                key={log.id}
                className={`px-2 py-1 rounded bg-emerald-950/30 border-l-2 border-emerald-500 ${entryAnim}`}
                style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
              >
                <span className="text-emerald-400 font-bold text-[10px] uppercase tracking-wider mr-1">
                  ECONOMY
                </span>
                <span className="text-emerald-200">{log.text}</span>
              </div>
            );
          }
          if (log.type === 'crisis') {
            return (
              <div
                key={log.id}
                className={`px-2 py-1.5 rounded bg-purple-950/30 border-l-2 border-purple-500 ${entryAnim} ${flashAnim}`}
                style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
              >
                <span className="text-purple-400 font-bold text-[10px] uppercase tracking-wider mr-1">
                  CRISIS
                </span>
                <span className="text-purple-200 font-bold">{log.text}</span>
              </div>
            );
          }
          if (log.type === 'event-summary') {
            let offset = 0;
            const lines = log.text.split('\n').map((line) => {
              const entry = { line, offset };
              offset += line.length + 1;
              return entry;
            });
            return (
              <div
                key={log.id}
                className={`px-2 py-2 rounded bg-slate-800/50 border border-slate-700 mt-1 ${entryAnim}`}
                style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
              >
                {lines.map(({ line, offset }) => (
                  <div
                    key={`${log.id}-${offset}`}
                    className={
                      offset === 0
                        ? 'text-amber-500 font-bold text-[10px] uppercase tracking-wider mb-1'
                        : 'text-slate-300 text-xs'
                    }
                  >
                    {line}
                  </div>
                ))}
              </div>
            );
          }
          return (
            <div
              key={log.id}
              className={`${log.type === 'command' ? 'text-slate-400 font-bold' : ''} ${log.type === 'info' ? 'text-slate-300' : ''} ${log.type === 'error' ? 'text-red-400' : ''} ${log.type === 'success' ? 'text-emerald-400' : ''} ${entryAnim}`}
              style={staggerDelay ? { animationDelay: staggerDelay } : undefined}
            >
              {log.type === 'command' && <span className="mr-2 text-slate-600">&gt;</span>}
              {log.text}
            </div>
          );
        })}

        {/* Processing shimmer bar */}
        {processing && (
          <div className="flex items-center gap-2 px-2 py-1.5 animate-slide-in-left">
            <div className="h-1.5 flex-1 rounded-full bg-slate-800 overflow-hidden">
              <div className="h-full w-full animate-shimmer rounded-full" />
            </div>
            <span className="text-amber-500 text-[10px] uppercase tracking-wider">Processing</span>
          </div>
        )}
      </div>

      {/* Suggestions Dropdown */}
      {showSuggestions && filteredSuggestions.length > 0 && (
        <div className="col-start-1 row-start-1 z-10 mx-2 min-h-0 self-end bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl backdrop-blur-md max-h-[min(12rem,100%)] overflow-y-auto">
          {filteredSuggestions.map((suggestion, idx) => (
            <button
              type="button"
              key={suggestion}
              ref={suggestion === visibleSuggestion ? suggestionRef : undefined}
              tabIndex={-1}
              className={`w-full text-left px-4 py-2 cursor-pointer transition-colors ${
                idx === selectedSuggestionIndex
                  ? 'bg-amber-700/50 text-amber-200'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
              onClick={() => {
                setInput(suggestion);
                setHistoryIndex(-1);
                inputRef.current?.focus();
                setShowSuggestions(false);
              }}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}

      {/* Input Area */}
      <form
        onSubmit={handleSubmit}
        className="col-start-1 row-start-2 border-t border-slate-800 p-2 bg-slate-900/50"
      >
        <div className="flex items-center gap-2">
          <span className="text-amber-500 font-bold animate-pulse">&gt;</span>
          <input
            ref={inputRef}
            aria-label="Enter orders"
            aria-describedby="order-hint"
            type="text"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setHistoryIndex(-1);
              setShowSuggestions(Boolean(e.target.value.trim()));
              setSelectedSuggestionIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            className="min-w-0 flex-1 bg-transparent border-none text-slate-200 placeholder-slate-400"
            placeholder="Enter orders"
          />
          <button
            type="submit"
            disabled={!input.trim()}
            className="rounded border border-amber-600 px-3 font-bold text-amber-300 hover:bg-amber-900/40 disabled:opacity-50"
          >
            Queue
          </button>
        </div>
        <p id="order-hint" role="status" className="mt-2 text-xs text-slate-300">
          {showSuggestions && selectedSuggestionIndex >= 0
            ? `Enter to use “${filteredSuggestions[selectedSuggestionIndex]}”.`
            : input.trim()
              ? 'Queue or erase before advancing.'
              : '↑ History · ↓ Suggestions · Enter queues'}
        </p>
      </form>
    </div>
  );
}
