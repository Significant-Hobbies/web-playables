import { useCallback, useEffect, useRef, useState } from 'react';

import { loadPromptOverrides } from '@/components/PromptSettings';
import type { GameConfig } from '@/lib/types';
import type { AdvisorMessage, DiplomaticRelation, GameEvent, GameState } from '@/lib/types';

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useAdvisor(deps: {
  gameState: GameState | null;
  gameConfig: GameConfig | null;
  events: GameEvent[];
  relations: DiplomaticRelation[];
}) {
  const { gameState, gameConfig, events, relations } = deps;

  const [advisorMessages, setMessages] = useState<AdvisorMessage[]>([]);
  const [processingAdvisor, setProcessingAdvisor] = useState(false);

  const [draft, setDraft] = useState('');
  const [failedQuestion, setFailedQuestion] = useState('');
  const pending = useRef<AbortController | null>(null);

  const cancelRequest = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  useEffect(() => cancelRequest, [cancelRequest]);

  // Every campaign replacement (including a rewind) invalidates pending advice.
  const setAdvisorMessages = useCallback(
    (messages: AdvisorMessage[]) => {
      cancelRequest();
      setMessages(messages);
      setProcessingAdvisor(false);
      setDraft('');
      setFailedQuestion('');
    },
    [cancelRequest]
  );

  const handleAskAdvisor = useCallback(
    async (question: string) => {
      if (!gameConfig || !gameState || pending.current || !question.trim()) return;

      const request = new AbortController();
      pending.current = request;
      setFailedQuestion('');
      // Quick prompts may be used while another question is being composed.
      setDraft((current) => (current.trim() ? current : question));

      setProcessingAdvisor(true);

      const userMsg: AdvisorMessage = {
        id: uid(),
        role: 'user',
        content: question,
        timestamp: Date.now(),
      };

      try {
        const res = await fetch('/api/advisor', {
          method: 'POST',
          signal: request.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question,
            playerNation: gameState.players['player'].name,
            gameContext: {
              year: gameState.turn,
              scenario: gameConfig.scenario,
              difficulty: gameConfig.difficulty,
            },
            recentEvents: events.slice(-10),
            relations,
            history: advisorMessages.slice(-10).map((m) => ({
              content: m.content,
              role: m.role,
            })),
            config: gameConfig,
            promptOverrides: loadPromptOverrides(),
          }),
        });

        if (!res.ok) {
          throw new Error(`Advisor request failed (${res.status})`);
        }

        const data = await res.json();

        if (request.signal.aborted) return;
        if (data?.error || typeof data?.advice !== 'string' || !data.advice.trim()) {
          throw new Error('Missing advisor response');
        }

        const advisorMsg: AdvisorMessage = {
          id: uid(),
          role: 'advisor',
          content: data.advice.trim(),
          timestamp: Date.now(),
          category: ['military', 'diplomacy', 'economy', 'domestic'].includes(data.category)
            ? data.category
            : 'general',
        };
        setMessages((prev) => [...prev, userMsg, advisorMsg]);
        setDraft((current) => (current.trim() === question ? '' : current));
      } catch {
        if (!request.signal.aborted) setFailedQuestion(question);
      } finally {
        if (pending.current === request) {
          pending.current = null;
          setProcessingAdvisor(false);
        }
      }
    },
    [gameConfig, gameState, events, relations, advisorMessages]
  );

  return {
    advisorMessages,
    setAdvisorMessages,
    draft,
    editDraft: (value: string) => {
      setDraft(value);
      setFailedQuestion('');
    },
    failedQuestion,
    processingAdvisor,
    handleAskAdvisor,
  };
}
