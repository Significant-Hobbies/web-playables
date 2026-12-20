import { Link } from 'react-router-dom';

const COMPARISON = [
  {
    label: 'Cost model',
    openHistoria:
      'Guest play is free. Shared AI has usage limits. If you use your own key, your provider may charge you.',
    theirs: 'Hosted platform where play runs through its own service.',
  },
  {
    label: 'Source',
    openHistoria: 'MIT-licensed and public on GitHub.',
    theirs: 'Closed-source platform.',
  },
  {
    label: 'Where it runs',
    openHistoria: 'Play in your browser. Guests save locally. Sign in for cloud saves.',
    theirs: 'Hosted web and mobile apps.',
  },
  {
    label: 'How you play',
    openHistoria:
      'Give orders in plain English. The AI Game Master describes what happens and can change the map or diplomatic relations.',
    theirs: 'Create, share, and play community-built AI sandbox worlds.',
  },
];

const PICKS = [
  {
    title: 'Plain-English grand strategy',
    body: 'Propose a treaty, improve a port or change trade policy. The AI Game Master tells you how the world responds.',
  },
  {
    title: '20+ scenarios',
    body: 'Historical, modern, alternate-history, and fictional presets — pick a nation and start a campaign in seconds.',
  },
  {
    title: 'Rewindable timeline',
    body: 'Significant events create checkpoints. Rewind to an earlier checkpoint with saved campaign memory to try a different order.',
  },
];

export default function PaxHistoriaAlternativePage() {
  return (
    <div className="h-screen overflow-y-auto bg-[#0B0F19] text-slate-200">
      <header className="mx-auto max-w-5xl px-5 pt-6 pb-6 text-center sm:pt-20 sm:pb-10">
        <Link
          to="/"
          className="text-xs uppercase tracking-[0.2em] text-amber-500/80 hover:text-amber-400"
        >
          Open Historia
        </Link>
        <h1 className="mx-auto mt-5 max-w-3xl text-balance text-3xl font-bold leading-tight tracking-tight text-amber-400 sm:text-5xl">
          A free, open-source Pax Historia alternative
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-pretty text-base leading-7 text-slate-300 sm:text-lg">
          Play free as a guest in your browser. No account or API key required. Shared AI is subject
          to availability and usage limits.
        </p>
        <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link
            to="/play"
            className="inline-flex min-h-12 w-full items-center justify-center rounded-lg bg-amber-500 px-6 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 sm:w-auto"
          >
            Start or resume a campaign
          </Link>
          <a
            href="#compare"
            className="inline-flex min-h-12 w-full items-center justify-center rounded-lg border border-slate-700 px-6 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800 sm:w-auto"
          >
            Compare
          </a>
        </div>
        <p className="mx-auto mt-4 max-w-xl text-sm leading-6 text-slate-300">
          Returning as a guest? Use the same browser and select <strong>Resume</strong>.
        </p>
        <p className="mx-auto mt-5 max-w-xl text-pretty text-sm leading-6 text-slate-300 sm:text-base">
          Choose a scenario and nation, then select <strong>Initialize Simulation</strong>. In{' '}
          <strong>Orders</strong>, type{' '}
          <span className="text-amber-300">“Offer our neighbors a grain trade deal.”</span> Press{' '}
          <strong>Enter</strong> to queue it, then select <strong>Advance</strong>.
        </p>
      </header>

      <section className="mx-auto max-w-5xl px-5 py-12">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PICKS.map((p) => (
            <div key={p.title} className="rounded-xl border border-slate-800 bg-[#151B2B] p-5">
              <h3 className="text-base font-semibold text-amber-400">{p.title}</h3>
              <p className="mt-2 text-sm leading-6 text-slate-300">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="compare" className="mx-auto max-w-3xl px-5 py-12">
        <h2 className="text-center text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
          Open Historia vs. Pax Historia
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-center text-sm text-slate-400">
          Pax Historia is a polished hosted platform with a large community. Open Historia is a
          smaller open-source experiment.
        </p>
        <div className="mt-8 overflow-hidden rounded-xl border border-slate-800">
          {COMPARISON.map((row, i) => (
            <div
              key={row.label}
              className={`grid grid-cols-1 gap-2 p-5 sm:grid-cols-[10rem_1fr_1fr] sm:gap-6 ${
                i % 2 === 0 ? 'bg-[#151B2B]' : 'bg-[#0f1522]'
              }`}
            >
              <div className="text-sm font-semibold text-slate-100">{row.label}</div>
              <div className="text-sm leading-6 text-slate-300">{row.openHistoria}</div>
              <div className="text-sm leading-6 text-slate-400">{row.theirs}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-3xl px-5 py-12">
        <h2 className="text-xl font-semibold text-amber-500">Where it&apos;s still behind</h2>
        <p className="mt-2 text-sm leading-7 text-slate-300">
          The map and campaign pacing are still experimental. Open Historia has no multiplayer or
          community scenario marketplace.
        </p>
        <h2 className="mt-8 text-xl font-semibold text-amber-500">AI options</h2>
        <p className="mt-2 text-sm leading-7 text-slate-300">
          Choose <strong>Free AI (No Key)</strong> during setup to use the shared service. You can
          also supply your own provider key or use a local model when self-hosting.
        </p>
      </section>

      <section className="mx-auto max-w-3xl px-5 py-16 text-center">
        <h2 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
          Start an alternate history
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-sm text-slate-400">
          Pick a scenario, choose a nation, give your first order.
        </p>
        <div className="mt-7">
          <Link
            to="/play"
            className="inline-flex min-h-12 items-center justify-center rounded-lg bg-amber-500 px-8 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300"
          >
            Play Open Historia
          </Link>
        </div>
      </section>

      <footer className="border-t border-slate-800/60 py-8 text-center text-xs text-slate-600">
        Open Historia · open-source AI grand strategy ·{' '}
        <Link to="/about" className="hover:text-slate-400">
          About
        </Link>
        {' · '}
        <Link to="/privacy" className="hover:text-slate-400">
          Privacy
        </Link>
        {' · '}
        <a
          href="https://github.com/Significant-Hobbies/web-playables/tree/main/networked-games/open-historia"
          aria-label="GitHub repository"
          title="GitHub repository"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center align-middle text-slate-600 hover:text-slate-400"
        >
          <span className="sr-only">GitHub repository</span>
          <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
        </a>
      </footer>
    </div>
  );
}
