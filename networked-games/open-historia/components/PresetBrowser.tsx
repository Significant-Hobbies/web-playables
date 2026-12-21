import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { SavedGame } from '@/lib/game-storage';
import { getPresetsByCategory, PRESET_CATEGORIES, PRESETS } from '@/lib/presets';
import type { Preset } from '@/lib/types';

import AuthModal from './AuthModal';
import SavedGamesList from './SavedGamesList';
import UserMenu from './UserMenu';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------
interface PresetBrowserProps {
  returnTo?: { category: string; id: string };
  onSelectPreset: (preset: Preset, category?: string) => void;
  onCustomScenario: () => void;
  savedGames?: SavedGame[];
  savesLoading?: boolean;
  onLoadSavedGame?: (saveId: string) => void;
  onDeleteSavedGame?: (saveId: string) => void;
  getNationName?: (id: string) => string;
  authSession?: { user: { id: string; name: string; email: string } } | null;
  onRefreshSavedGames?: () => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const ICON_MAP: Record<string, string> = {
  globe: '\u{1F30D}',
  war: '\u2694\uFE0F',
  nuke: '\u2622\uFE0F',
  crown: '\u{1F451}',
  ship: '\u26F5',
  skull: '\u{1F480}',
  flag: '\u{1F3F4}',
  fire: '\u{1F525}',
  sword: '\u{1F5E1}\uFE0F',
  rocket: '\u{1F680}',
};

const DIFFICULTY_STYLES: Record<string, { bg: string; text: string; border: string }> = {
  Sandbox: {
    bg: 'bg-slate-700/40',
    text: 'text-slate-300',
    border: 'border-slate-600/50',
  },
  Easy: {
    bg: 'bg-emerald-900/30',
    text: 'text-emerald-400',
    border: 'border-emerald-700/40',
  },
  Realistic: {
    bg: 'bg-amber-900/30',
    text: 'text-amber-400',
    border: 'border-amber-700/40',
  },
  Hardcore: {
    bg: 'bg-red-900/30',
    text: 'text-red-400',
    border: 'border-red-700/40',
  },
  Impossible: {
    bg: 'bg-purple-900/30',
    text: 'text-purple-400',
    border: 'border-purple-700/40',
  },
};

// ---------------------------------------------------------------------------
// Tiny star-field canvas (purely cosmetic, no deps)
// ---------------------------------------------------------------------------
function StarField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let w = 0;
    let h = 0;

    interface Star {
      x: number;
      y: number;
      r: number;
      speed: number;
      opacity: number;
      phase: number;
    }

    const stars: Star[] = [];

    const resize = () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
      if (stars.length === 0) {
        const count = Math.min(Math.floor((w * h) / 5000), 250);
        for (let i = 0; i < count; i++) {
          stars.push({
            x: Math.random() * w,
            y: Math.random() * h,
            r: Math.random() * 1.2 + 0.2,
            speed: Math.random() * 0.15 + 0.02,
            opacity: Math.random() * 0.5 + 0.15,
            phase: Math.random() * Math.PI * 2,
          });
        }
      }
    };

    resize();
    window.addEventListener('resize', resize);

    let t = 0;
    const draw = () => {
      t += 0.006;
      ctx.clearRect(0, 0, w, h);

      for (const s of stars) {
        const flicker = Math.sin(t * s.speed * 30 + s.phase) * 0.25 + 0.75;
        ctx.globalAlpha = s.opacity * flicker;
        ctx.fillStyle = '#e8dcc0';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      animId = requestAnimationFrame(draw);
    };

    draw();

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 pointer-events-none"
      style={{ zIndex: 0 }}
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}

// ---------------------------------------------------------------------------
// Individual preset card
// ---------------------------------------------------------------------------
interface PresetCardProps {
  preset: Preset;
  index: number;
  onSelect: (preset: Preset) => void;
  immediate: boolean;
}

function PresetCard({ preset, index, onSelect, immediate }: PresetCardProps) {
  const [visible, setVisible] = useState(immediate);
  const diff = DIFFICULTY_STYLES[preset.difficulty] ?? DIFFICULTY_STYLES.Realistic;

  useEffect(() => {
    if (immediate) return;
    const timer = setTimeout(() => setVisible(true), 60 + index * 50);
    return () => clearTimeout(timer);
  }, [index, immediate]);

  return (
    <button
      type="button"
      data-preset-id={preset.id}
      onClick={() => onSelect(preset)}
      className={`group relative flex flex-col text-left bg-slate-900/70 border border-slate-700/40 rounded-2xl overflow-hidden cursor-pointer transition-all duration-300 ease-out hover:-translate-y-1 hover:border-amber-600/40 hover:shadow-xl hover:shadow-amber-900/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3'}`}
      style={{
        transitionProperty: 'opacity, transform, border-color, box-shadow',
        transitionDuration: '400ms, 400ms, 250ms, 250ms',
      }}
    >
      {/* Hover glow overlay */}
      <div className="absolute inset-0 bg-gradient-to-b from-amber-500/0 to-amber-500/0 group-hover:from-amber-500/[0.03] group-hover:to-amber-500/[0.03] transition-all duration-300 pointer-events-none rounded-2xl" />

      {/* Header band */}
      <div className="relative px-5 pt-5 pb-3 flex items-start gap-3">
        <span
          className="text-2xl leading-none shrink-0 select-none transition-transform duration-300 group-hover:scale-110"
          role="img"
          aria-label={preset.icon}
        >
          {ICON_MAP[preset.icon] ?? ICON_MAP.globe}
        </span>

        <div className="min-w-0 flex-1">
          <h3 className="text-base font-serif font-bold text-slate-100 leading-tight group-hover:text-amber-200 transition-colors duration-200 truncate">
            {preset.name}
          </h3>
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-800/80 border border-slate-700/50 text-slate-500">
              {preset.year < 0
                ? `${Math.abs(preset.year)} BC`
                : preset.year <= 100
                  ? `${preset.year} AD`
                  : preset.year}
            </span>
            <span
              className={`inline-flex items-center text-[11px] font-bold px-2 py-0.5 rounded-md border ${diff.bg} ${diff.text} ${diff.border}`}
            >
              {preset.difficulty}
            </span>
          </div>
        </div>
      </div>

      {/* Description */}
      <div className="px-5 pb-3 flex-1">
        <p className="text-[13px] text-slate-400 leading-relaxed line-clamp-3">
          {preset.description}
        </p>
      </div>

      {/* Suggested nations */}
      <div className="px-5 pb-5">
        <p className="text-[10px] uppercase tracking-widest text-slate-600 mb-1.5 font-bold">
          Nations
        </p>
        <div className="flex flex-wrap gap-1">
          {preset.suggestedNations.slice(0, 5).map((nation) => (
            <span
              key={nation}
              className="text-[11px] px-2 py-0.5 rounded-md bg-slate-800/60 border border-slate-700/30 text-slate-500 group-hover:text-slate-400 group-hover:border-slate-600/50 transition-colors duration-200"
            >
              {nation}
            </span>
          ))}
          {preset.suggestedNations.length > 5 && (
            <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-800/30 text-slate-600">
              +{preset.suggestedNations.length - 5}
            </span>
          )}
        </div>
      </div>

      {/* Bottom accent line */}
      <div className="h-[2px] w-full bg-gradient-to-r from-transparent via-slate-700/50 to-transparent group-hover:via-amber-500/50 transition-all duration-400" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function PresetBrowser({
  returnTo,
  onSelectPreset,
  onCustomScenario,
  savedGames,
  savesLoading,
  onLoadSavedGame,
  onDeleteSavedGame,
  getNationName,
  authSession,
  onRefreshSavedGames,
}: PresetBrowserProps) {
  const [activeCategory, setActiveCategory] = useState<string>(returnTo?.category ?? 'all');
  const [headerVisible, setHeaderVisible] = useState(false);
  const [tabsVisible, setTabsVisible] = useState(false);
  const [footerVisible, setFooterVisible] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);

  // Sample timeline proof — one concrete historical thread shown on the landing
  // so first-time visitors can see the shape of a run before picking anything.
  const sampleTimeline = PRESETS.find((p) => p.id === 'ww2-1939');

  // Staggered mount animation
  useEffect(() => {
    const t1 = setTimeout(() => setHeaderVisible(true), 80);
    const t2 = setTimeout(() => setTabsVisible(true), 280);
    const t3 = setTimeout(() => setFooterVisible(true), 450);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, []);

  // Derive displayed presets
  const filteredPresets = useCallback(() => {
    if (activeCategory === 'all') return PRESETS;
    return getPresetsByCategory(activeCategory);
  }, [activeCategory]);

  const presets = filteredPresets();

  // Setup replaces this list. Restore the card once, after the saved-games
  // section above it has settled, without persisting a position across visits.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!returnTo || restored.current || savesLoading) return;
    const card = scrollRef.current?.querySelector<HTMLButtonElement>(
      `[data-preset-id="${CSS.escape(returnTo.id)}"]`
    );
    if (!card) return;
    restored.current = true;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [returnTo, savesLoading]);

  const hasCampaigns = Boolean(savedGames?.length && onLoadSavedGame && onDeleteSavedGame);
  const showSaveSection = savesLoading || hasCampaigns;
  const saveControls = (
    <>
      {/* Saved games */}
      {savesLoading && (
        <div className="w-full mb-4 text-center text-sm text-slate-300 animate-pulse">
          Loading saves...
        </div>
      )}
      {!savesLoading &&
        onLoadSavedGame &&
        onDeleteSavedGame &&
        Boolean((savedGames?.length ?? 0) > 0 || onRefreshSavedGames) && (
          <div className="w-full mb-4">
            <SavedGamesList
              savedGames={savedGames ?? []}
              onLoad={onLoadSavedGame}
              onDelete={onDeleteSavedGame}
              onImport={onRefreshSavedGames}
              getNationName={getNationName}
            />
          </div>
        )}
    </>
  );

  // All category tabs (built-in + "All")
  const tabs = [
    { id: 'all', name: 'All', description: 'Browse every available scenario' },
    ...PRESET_CATEGORIES,
  ];

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      {/* Star field background */}
      <StarField />

      {/* Layered gradient overlays for depth */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(ellipse at 50% 0%, rgba(160,120,40,0.04) 0%, transparent 50%), radial-gradient(ellipse at 50% 100%, rgba(6,6,16,0.9) 0%, transparent 60%)',
          zIndex: 1,
        }}
        aria-hidden="true"
      />

      {/* Auth Modal */}
      <AuthModal
        open={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        onSuccess={() => onRefreshSavedGames?.()}
      />

      {/* Content wrapper */}
      <div className="relative z-10 flex flex-col h-full overflow-y-auto setup-scroll">
        {/* Auth bar (top-right) */}
        <div
          className={
            authSession?.user
              ? 'relative z-20 shrink-0 px-4 pt-4 sm:px-6'
              : 'absolute top-4 right-6 z-20'
          }
        >
          {authSession?.user ? (
            <UserMenu
              key={authSession.user.id}
              getNationName={getNationName}
              user={authSession.user}
              onRefreshSaves={onRefreshSavedGames}
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowAuthModal(true)}
              className="text-xs uppercase font-bold px-4 py-2 bg-slate-800/60 hover:bg-slate-700/70 text-slate-400 hover:text-slate-200 border border-slate-700/50 rounded-xl transition-all duration-200 backdrop-blur-sm"
            >
              Sign In
            </button>
          )}
        </div>

        {/* ----------------------------------------------------------------- */}
        {/* Header                                                            */}
        {/* ----------------------------------------------------------------- */}
        <header
          className={`shrink-0 ${authSession?.user ? 'pt-5' : 'pt-14'} pb-4 px-6 text-center select-none transition-all duration-700 ease-out ${headerVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-6'}`}
        >
          <h1 className="text-4xl sm:text-5xl md:text-6xl font-serif font-bold tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 drop-shadow-lg">
            OPEN HISTORIA
          </h1>
          <p className="mt-2.5 text-sm sm:text-base text-slate-500 tracking-widest uppercase">
            Rewrite the Course of History
          </p>
          <p className="mt-1 text-xs text-slate-700 tracking-wide">
            {hasCampaigns
              ? 'Resume a campaign or start a new scenario'
              : 'Choose a scenario below or craft your own'}
          </p>
          {/* Decorative rule */}
          <div className="mx-auto mt-5 w-48 h-px bg-gradient-to-r from-transparent via-amber-700/40 to-transparent" />
        </header>

        {/* ----------------------------------------------------------------- */}
        {/* Sample timeline proof                                             */}
        {/* ----------------------------------------------------------------- */}
        {showSaveSection ? (
          <section aria-label="Saved campaigns" className="shrink-0 px-4 sm:px-6">
            {saveControls}
          </section>
        ) : (
          sampleTimeline?.storyPath && (
            <section
              aria-label="Sample historical timeline"
              className={`sample-timeline-proof shrink-0 px-4 sm:px-6 pb-4 transition-all duration-700 ease-out ${headerVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
            >
              <div className="sample-timeline-card max-w-3xl mx-auto rounded-2xl border border-amber-700/30 bg-slate-900/60 backdrop-blur-sm px-5 sm:px-7 py-5">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="min-w-0">
                    <p className="text-[10px] uppercase tracking-[0.2em] text-amber-500/80 font-bold">
                      Sample timeline
                    </p>
                    <h2 className="mt-1 text-lg sm:text-xl font-serif text-slate-100">
                      {sampleTimeline.storyPath.name}
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 max-w-xl">
                      A real, sourced historical thread you can rewind, branch, or rewrite.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectPreset(sampleTimeline)}
                    className="shrink-0 inline-flex items-center gap-2 px-4 py-2 text-xs font-bold uppercase tracking-widest text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
                  >
                    Start exploring
                    <span aria-hidden="true">&rarr;</span>
                  </button>
                </div>

                <ol className="sample-timeline-steps mt-4 relative border-l border-amber-700/30 pl-5 space-y-3">
                  {sampleTimeline.storyPath.steps.map((step) => (
                    <li key={step.id} className="relative">
                      <span
                        className="absolute -left-[27px] top-1.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-slate-900"
                        aria-hidden="true"
                      />
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <span className="text-[11px] font-mono text-amber-400">{step.year}</span>
                        <span className="text-sm font-bold text-slate-200">{step.title}</span>
                      </div>
                      <p className="text-xs text-slate-500 leading-relaxed line-clamp-2">
                        {step.description}
                      </p>
                    </li>
                  ))}
                </ol>

                {sampleTimeline.storyPath.sourceNotes && (
                  <p className="sample-timeline-source mt-3 text-[10px] text-slate-600 italic">
                    {sampleTimeline.storyPath.sourceNotes}
                  </p>
                )}
              </div>
            </section>
          )
        )}

        {/* ----------------------------------------------------------------- */}
        {/* Category tabs                                                     */}
        {/* ----------------------------------------------------------------- */}
        <nav
          className={`shrink-0 px-4 sm:px-6 pb-4 transition-all duration-600 ease-out ${tabsVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
        >
          <div className="flex items-center justify-center gap-1.5 sm:gap-2 flex-wrap">
            {tabs.map((tab) => {
              const isActive = activeCategory === tab.id;
              const count = tab.id === 'all' ? PRESETS.length : getPresetsByCategory(tab.id).length;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => {
                    if (!isActive) {
                      setActiveCategory(tab.id);
                      scrollRef.current?.scrollTo({ top: 0, behavior: 'instant' });
                    }
                  }}
                  title={tab.description}
                  className={`relative px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-bold uppercase tracking-wider rounded-xl transition-all duration-250 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${isActive ? 'text-amber-300 bg-amber-900/20 border border-amber-700/40' : 'text-slate-400 hover:text-slate-200 border border-transparent hover:border-slate-700/30 hover:bg-slate-800/20'}`}
                >
                  {tab.name}
                  <span
                    className={`ml-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded-full ${isActive ? 'bg-amber-800/40 text-amber-400' : 'bg-slate-800/60 text-slate-400'}`}
                  >
                    {count}
                  </span>
                  {isActive && (
                    <span className="absolute -bottom-px left-1/2 -translate-x-1/2 w-6 h-0.5 bg-amber-500/80 rounded-full" />
                  )}
                </button>
              );
            })}
          </div>

          <p className="text-center text-[11px] text-slate-700 mt-2 h-4">
            {tabs.find((t) => t.id === activeCategory)?.description ?? ''}
          </p>
          <button
            type="button"
            onClick={() => footerRef.current?.focus()}
            className="mx-auto mt-1 flex min-h-11 items-center gap-2 rounded-lg px-3 text-xs font-medium text-slate-400 hover:text-amber-300 focus-visible:ring-2 focus-visible:ring-amber-500 lg:hidden"
          >
            {showSaveSection ? 'Jump to custom scenario' : 'Jump to import or custom scenario'}
            <span aria-hidden="true">↓</span>
          </button>
        </nav>

        {/* ----------------------------------------------------------------- */}
        {/* Scrollable preset grid                                            */}
        {/* ----------------------------------------------------------------- */}
        <div
          ref={scrollRef}
          data-category={activeCategory}
          className="scenario-grid-scroll shrink-0 px-4 sm:px-8 md:px-12 lg:px-20 pb-4 lg:min-h-80 lg:flex-1 lg:overflow-y-auto lg:overflow-x-hidden lg:touch-pan-y lg:scroll-smooth setup-scroll"
        >
          {presets.length === 0 ? (
            <div className="flex items-center justify-center h-48 text-slate-600 text-sm">
              No presets in this category yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5 max-w-6xl mx-auto pt-2 pb-6">
              {presets.map((preset, i) => (
                <PresetCard
                  key={preset.id}
                  preset={preset}
                  index={i}
                  immediate={!!returnTo}
                  onSelect={(item) => onSelectPreset(item, activeCategory)}
                />
              ))}
            </div>
          )}
        </div>

        {/* ----------------------------------------------------------------- */}
        {/* Footer: Custom scenario button                                    */}
        {/* ----------------------------------------------------------------- */}
        <footer
          ref={footerRef}
          tabIndex={-1}
          className={`shrink-0 px-6 pt-3 pb-8 flex flex-col items-center gap-3 transition-all duration-600 ease-out ${footerVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
        >
          {!showSaveSection && saveControls}

          {/* Decorative rule */}
          <div className="w-48 h-px bg-gradient-to-r from-transparent via-slate-700/50 to-transparent mb-1" />

          <button
            type="button"
            onClick={onCustomScenario}
            className="group relative inline-flex items-center gap-3 px-8 py-3.5 text-sm font-bold uppercase tracking-widest text-slate-500 hover:text-amber-300 border border-slate-700/40 hover:border-amber-600/40 rounded-xl bg-slate-900/30 hover:bg-slate-900/60 transition-all duration-300 ease-out hover:shadow-lg hover:shadow-amber-900/10 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
          >
            <svg
              aria-hidden="true"
              className="w-5 h-5 text-slate-600 group-hover:text-amber-400 transition-colors duration-300"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.8}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"
              />
            </svg>
            Write Your Own Scenario
          </button>

          <p className="text-[11px] text-slate-700">
            Craft a custom scenario with your own rules, year, and world context
          </p>
        </footer>
      </div>
    </div>
  );
}
