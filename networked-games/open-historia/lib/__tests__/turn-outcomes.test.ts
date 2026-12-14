import { describe, expect, it } from 'vitest';
import { buildGameMasterPrompt } from '../ai-prompts';
import { DEFAULT_PROMPT_OVERRIDES } from '../prompt-overrides';

const base = {
  command: 'Fund a library from the education budget. Advance one month.',
  gameState: { turn: 1900, players: { player: { name: 'Britain' } } },
  config: { scenario: 'Britain in 1900', difficulty: 'Realistic' },
};

describe('turn outcomes', () => {
  it.each([
    ['5d', '5 days'],
    ['1m', '1 month'],
    ['6m', '6 months'],
    ['1y', '1 year'],
  ])('clarifies %s on both queued and idle turns', (step, duration) => {
    for (const command of [
      'ORDERS:\n1. Fund a library.\n\nThen Advance time by ' + step + '.',
      'No new orders. Advance time by ' + step + '. Describe what happens in the world.',
    ]) {
      const prompt = buildGameMasterPrompt({ ...base, command });
      expect(prompt).toContain('Advance time by ' + duration + '.');
      expect(prompt).toContain('YEAR: 1900');
    }
  });

  it('preserves the approved phase, budget and next decision across turns', () => {
    const storySoFar = 'The council approved a site. Construction awaits a survey.';
    const prompt = buildGameMasterPrompt({
      ...base,
      storySoFar,
      promptOverrides: DEFAULT_PROMPT_OVERRIDES,
    });
    expect(prompt).toContain(storySoFar);
    expect(prompt).toContain('Funding alone');
    expect(prompt).toContain('same budget');
    expect(prompt).toContain('next decision');
    expect(prompt).toContain('unfinished work in storySoFar');
    expect(prompt).toBe(buildGameMasterPrompt({ ...base, storySoFar }));
  });

  it('respects custom timing and rule replacements, and keeps Sandbox permissive', () => {
    const command = 'No new orders. Advance time by 18 months. Describe what happens in the world.';
    const custom = buildGameMasterPrompt({
      ...base,
      command,
      promptOverrides: { adjudicationRules: 'Use a dream calendar.' },
    });
    expect(custom).toContain(command);
    expect(custom).toContain('Use a dream calendar.');
    expect(custom).not.toContain('Funding alone');
    const sandbox = buildGameMasterPrompt({
      ...base,
      config: { ...base.config, difficulty: 'Sandbox' },
    });
    expect(sandbox).not.toContain('Funding alone');
  });
});
