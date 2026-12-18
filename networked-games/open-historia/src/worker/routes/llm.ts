import Anthropic from '@anthropic-ai/sdk';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { generateText, jsonSchema, NoObjectGeneratedError, Output } from 'ai';
import { Hono } from 'hono';
import { createWorkersAI } from 'workers-ai-provider';

import {
  buildAdvisorPrompt,
  buildDiplomacyPrompt,
  buildGameMasterPrompt,
} from '../../../lib/ai-prompts';
import { LLM_TIMEOUT_MS, LLMTimeoutError, withTimeout } from '../../../lib/llm-timeout';
import { callLocalAI } from '../../../lib/local-ai';
import { getClientIp, rateLimit } from '../../../lib/rate-limit';
import {
  extractJsonCandidate,
  parseAiTurnResponse,
  sanitizeAiPayload,
} from '../../../lib/turn-parser';
import {
  adjudicateStoryUpdates,
  storyDecisionPrompt,
  resolveStoryContext,
  type StoryTurnContext,
} from '../../../lib/story-progress';
import { reserveWorkersAiCall, SharedAiBudgetError } from '../shared-ai-budget';
import type { WorkerEnv } from '../../../lib/worker-env';
import { resolveWorkersAiModel } from '../../../lib/workers-ai-model';
import type { Provider } from '../../../lib/types';

const SUPPORTED_PROVIDERS = new Set<Provider>([
  'local',
  'free-ai',
  'google',
  'openai',
  'anthropic',
  'deepseek',
]);

const hasUnsupportedProvider = (provider: unknown) =>
  typeof provider === 'string' && !SUPPORTED_PROVIDERS.has(provider as Provider);

const DEFAULT_GEMINI_MODEL = 'gemini-3-flash-preview';
const FALLBACK_GEMINI_MODELS = [
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-flash-latest',
];

const normalizeGeminiModel = (model: string | undefined) => {
  if (!model) return DEFAULT_GEMINI_MODEL;
  const trimmed = model.trim();
  if (!trimmed) return DEFAULT_GEMINI_MODEL;
  return trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed;
};

const normalizeFreeAiModel = (model: string | undefined) => {
  const trimmed = model?.trim();
  const configured = process.env.AI_MODEL?.trim();
  if (!trimmed || trimmed === 'auto') {
    if (!configured) throw new Error('AI_MODEL is required for the direct free provider');
    return configured;
  }
  return trimmed;
};

type GatewayReceipt = {
  request_id: string;
  project_id: 'open-historia';
  provider: string;
  model: string;
  attempts: number;
};

const safeGatewayValue = (value: unknown, maxLength: number) =>
  typeof value === 'string' && value.length > 0 && value.length <= maxLength
    ? /^[A-Za-z0-9@._:/-]+$/.test(value)
      ? value
      : null
    : null;

export function sanitizeGatewayReceipt(value: unknown): GatewayReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const metadata = (value as Record<string, unknown>).x_gateway;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;

  const fields = metadata as Record<string, unknown>;
  const requestId = safeGatewayValue(fields.request_id, 128);
  const provider = safeGatewayValue(fields.provider, 64);
  const model = safeGatewayValue(fields.model, 128);
  if (
    !requestId ||
    fields.project_id !== 'open-historia' ||
    !provider ||
    !model ||
    !Number.isInteger(fields.attempts) ||
    (fields.attempts as number) < 1 ||
    (fields.attempts as number) > 8
  ) {
    return null;
  }

  return {
    request_id: requestId,
    project_id: 'open-historia',
    provider,
    model,
    attempts: fields.attempts as number,
  };
}

const setGatewayReceiptHeaders = (headers: Headers, receipt: GatewayReceipt | null) => {
  if (!receipt) return;
  headers.set('x-open-historia-gateway-request-id', receipt.request_id);
  headers.set('x-open-historia-gateway-project-id', receipt.project_id);
  headers.set('x-open-historia-gateway-provider', receipt.provider);
  headers.set('x-open-historia-gateway-model', receipt.model);
  headers.set('x-open-historia-gateway-attempts', String(receipt.attempts));
};

function createFreeAiGatewayModel(binding: Fetcher, structured: boolean, preferHigh: boolean) {
  // Each generation owns its adapter. Let the SDK's single retry use the full free pool.
  let firstAttempt = true;
  const provider = createOpenAICompatible({
    name: 'free-ai',
    baseURL: 'https://fleet-gateway.internal/v1',
    apiKey: 'service-binding',
    headers: { 'x-gateway-project-id': 'open-historia' },
    fetch: (input, init) => binding.fetch(new Request(input, init)),
    supportsStructuredOutputs: structured,
    transformRequestBody(body) {
      if (!preferHigh || !firstAttempt) return body;
      firstAttempt = false;
      return { ...body, min_reasoning_level: 'high' };
    },
  });
  return provider.chatModel('auto');
}

export function selectFreeAiGatewayModel(
  binding: Fetcher | undefined,
  nodeEnv: string | undefined,
  structured = false,
  preferHigh = false
) {
  if (binding) return createFreeAiGatewayModel(binding, structured, preferHigh);
  if ((nodeEnv ?? process.env.NODE_ENV) === 'production') {
    throw new Error('Free AI gateway service binding is required in production');
  }
  return null;
}

async function callOpenAICompatible({
  name,
  baseURL,
  apiKey,
  model,
  prompt,
}: {
  name: string;
  baseURL: string;
  apiKey: string;
  model: string;
  prompt: string;
}): Promise<string> {
  const provider = createOpenAICompatible({ name, baseURL, apiKey });
  const result = await generateText({
    model: provider.chatModel(model),
    prompt,
    maxRetries: 0,
  });
  return result.text || '{}';
}

const isModelSelectionError = (error: unknown) => {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return (
    message.includes('not found') ||
    message.includes('unsupported') ||
    message.includes('invalid model') ||
    message.includes('404')
  );
};

type DiplomacyTone = 'friendly' | 'neutral' | 'hostile' | 'threatening';

interface DiplomacyResponse {
  message: string;
  tone: DiplomacyTone;
  relationChange: { newType: string; reason: string } | null;
}

const VALID_TONES: DiplomacyTone[] = ['friendly', 'neutral', 'hostile', 'threatening'];

const sanitizeDiplomacyResponse = (raw: unknown): DiplomacyResponse => {
  const payload = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  const message =
    typeof payload.message === 'string' && payload.message.trim()
      ? payload.message.trim()
      : '... *The envoy delivers an unintelligible response.*';

  const tone: DiplomacyTone =
    typeof payload.tone === 'string' && VALID_TONES.includes(payload.tone as DiplomacyTone)
      ? (payload.tone as DiplomacyTone)
      : 'neutral';

  let relationChange: DiplomacyResponse['relationChange'] = null;
  if (payload.relationChange && typeof payload.relationChange === 'object') {
    const rc = payload.relationChange as Record<string, unknown>;
    if (typeof rc.newType === 'string' && typeof rc.reason === 'string') {
      relationChange = {
        newType: rc.newType.trim(),
        reason: rc.reason.trim(),
      };
    }
  }

  return { message, tone, relationChange };
};

type AdvisorCategory = 'military' | 'diplomacy' | 'economy' | 'domestic' | 'general';

interface AdvisorResponse {
  advice: string;
  category: AdvisorCategory;
  suggestedActions: string[];
}

const VALID_CATEGORIES: AdvisorCategory[] = [
  'military',
  'diplomacy',
  'economy',
  'domestic',
  'general',
];

const sanitizeAdvisorResponse = (raw: unknown): AdvisorResponse => {
  const payload = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  const advice =
    typeof payload.advice === 'string' && payload.advice.trim()
      ? payload.advice.trim()
      : 'My liege, I must confess that the situation confounds even my years of experience. Allow me a moment to gather my thoughts and consult the archives.';

  const category: AdvisorCategory =
    typeof payload.category === 'string' &&
    VALID_CATEGORIES.includes(payload.category as AdvisorCategory)
      ? (payload.category as AdvisorCategory)
      : 'general';

  let suggestedActions: string[] = [];
  if (Array.isArray(payload.suggestedActions)) {
    suggestedActions = payload.suggestedActions
      .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      .map((a) => a.trim())
      .slice(0, 5);
  }

  if (suggestedActions.length === 0) {
    suggestedActions = ['Review the current diplomatic situation'];
  }

  return { advice, category, suggestedActions };
};

const extractJson = (text: string): string => {
  return (
    text
      .replace(/```json/g, '')
      .replace(/```/g, '')
      .match(/(\{[\s\S]*\})/)?.[1] || text.trim()
  );
};

class MalformedProviderOutputError extends Error {}

const parseProviderJson = (text: string): unknown => {
  try {
    return JSON.parse(extractJson(text));
  } catch {
    // Classify provider output separately from request JSON without retaining private text.
    throw new MalformedProviderOutputError('Malformed provider output');
  }
};

const DIPLOMACY_OVERRIDE_KEYS = ['diplomacyInstructions'] as const;
const MAX_OVERRIDE_LENGTH = 4000;

const sanitizePromptOverrides = (raw: unknown): Record<string, string> | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const source = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of DIPLOMACY_OVERRIDE_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0 && value.length <= MAX_OVERRIDE_LENGTH) {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const AI_RESPONSE_SCHEMAS = {
  turn: {
    type: 'object',
    properties: {
      message: { type: 'string' },
      updates: { type: 'array', items: { type: 'object', additionalProperties: true } },
      storySoFar: { type: 'string' },
    },
    required: ['message', 'updates', 'storySoFar'],
  },
  chat: {
    type: 'object',
    properties: {
      message: { type: 'string' },
      tone: { type: 'string' },
      relationChange: { type: ['object', 'null'], additionalProperties: true },
    },
    required: ['message', 'tone', 'relationChange'],
  },
  advisor: {
    type: 'object',
    properties: {
      advice: { type: 'string' },
      category: { type: 'string' },
      suggestedActions: { type: 'array', items: { type: 'string' } },
    },
    required: ['advice', 'category', 'suggestedActions'],
  },
  storyDecision: {
    type: 'object',
    properties: {
      stepId: { type: 'string' },
      achieved: { type: 'boolean' },
      evidence: { type: 'string', minLength: 1 },
    },
    required: ['stepId', 'achieved', 'evidence'],
    additionalProperties: false,
  },
} satisfies Record<string, Parameters<typeof jsonSchema>[0]>;

function storyResponseSchema(context: StoryTurnContext): Parameters<typeof jsonSchema>[0] {
  return {
    ...AI_RESPONSE_SCHEMAS.storyDecision,
    properties: {
      ...AI_RESPONSE_SCHEMAS.storyDecision.properties,
      stepId: { type: 'string', enum: [context.currentStep!.id] },
    },
  };
}

// Some models return the requested JSON as one Markdown block. Let the SDK
// parse the inner document, never extract a fragment from prose or partial JSON.
function gatewayOutput(
  kind: keyof typeof AI_RESPONSE_SCHEMAS,
  schema: Parameters<typeof jsonSchema>[0]
) {
  const output = Output.object({ schema: jsonSchema(schema) });
  if (kind !== 'turn' && kind !== 'storyDecision') return output;
  const parseCompleteOutput: typeof output.parseCompleteOutput = async (input, context) => {
    const block = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(input.text.trim());
    if (!block || block[1].includes('```')) return output.parseCompleteOutput(input, context);
    const value = await output.parseCompleteOutput({ text: block[1] }, context);
    // A bare JSON schema does not provide runtime field validation.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      if (
        kind === 'turn' &&
        typeof v.message === 'string' &&
        v.message.trim() &&
        typeof v.storySoFar === 'string' &&
        Array.isArray(v.updates) &&
        v.updates.every((u) => u && typeof u === 'object' && !Array.isArray(u))
      )
        return value;
      if (
        kind === 'storyDecision' &&
        typeof v.stepId === 'string' &&
        v.stepId.trim() &&
        typeof v.achieved === 'boolean' &&
        typeof v.evidence === 'string' &&
        v.evidence.trim() &&
        Object.keys(v).length === 3
      )
        return value;
    }
    throw new NoObjectGeneratedError({
      message: 'Invalid fenced game response',
      text: input.text,
      ...context,
    });
  };
  return { ...output, parseCompleteOutput };
}

async function callProvider(
  prompt: string,
  config: { provider: string; apiKey: string; model: string },
  systemPrompt: string,
  env: WorkerEnv,
  responseKind: keyof typeof AI_RESPONSE_SCHEMAS = 'turn',
  onGatewayReceipt?: (receipt: GatewayReceipt | null) => void,
  responseSchema?: Parameters<typeof jsonSchema>[0]
): Promise<string> {
  const schema = responseSchema ?? AI_RESPONSE_SCHEMAS[responseKind];
  const maxOutputTokens = responseKind === 'storyDecision' ? 512 : 2048;
  switch (config.provider) {
    case 'local': {
      return callLocalAI({
        provider: config.model || 'claude',
        prompt,
        systemPrompt,
      });
    }
    case 'google': {
      const genAI = new GoogleGenerativeAI(config.apiKey);
      const preferredModel = normalizeGeminiModel(config.model);

      const requestGemini = async (modelName: string): Promise<string> => {
        const model = genAI.getGenerativeModel({
          model: modelName,
          generationConfig: { responseMimeType: 'application/json' },
        });
        const result = await model.generateContent(prompt);
        return result.response.text();
      };

      const modelCandidates = Array.from(new Set([preferredModel, ...FALLBACK_GEMINI_MODELS]));

      let lastModelError: unknown = null;
      for (const modelName of modelCandidates) {
        try {
          return await requestGemini(modelName);
        } catch (error) {
          if (!isModelSelectionError(error)) throw error;
          lastModelError = error;
        }
      }

      if (lastModelError) throw lastModelError;
      return '{}';
    }
    case 'free-ai': {
      const gatewayModel = selectFreeAiGatewayModel(
        env.FREE_AI,
        env.NODE_ENV,
        responseKind === 'storyDecision',
        responseKind === 'turn'
      );
      if (gatewayModel) {
        try {
          const result = await generateText({
            model: gatewayModel,
            maxOutputTokens,
            output: gatewayOutput(responseKind, schema),
            system: systemPrompt,
            prompt,
            // Recover once from transient gateway failures within the route's shared deadline.
            maxRetries: 1,
          });
          // The SDK skips complete-output parsing when generation is cut short.
          if (
            (responseKind === 'turn' || responseKind === 'storyDecision') &&
            result.finishReason !== 'stop'
          )
            return '';
          onGatewayReceipt?.(sanitizeGatewayReceipt(result.response.body));
          return result.text || '{}';
        } catch (error) {
          if (NoObjectGeneratedError.isInstance(error)) return '';
          throw error;
        }
      }
      if (env.AI) {
        const model = resolveWorkersAiModel(config.model, env.AI_MODEL);
        const budgetInput = {
          system: systemPrompt,
          prompt,
          outputSchema: schema,
          maxOutputTokens,
        };
        await reserveWorkersAiCall(env, model, budgetInput, maxOutputTokens);
        const workersAi = createWorkersAI({ binding: env.AI });
        try {
          const result = await generateText({
            model: workersAi(model),
            // Turn narratives and compressed memory need more than the provider default.
            maxOutputTokens,
            output: Output.object({ schema: jsonSchema(schema) }),
            system: systemPrompt,
            prompt,
            maxRetries: 0,
          });
          return result.text || '{}';
        } catch (error) {
          // Keep malformed output on the existing safe parse-failure path.
          // Do not log SDK errors containing the private campaign prompt/response.
          if (NoObjectGeneratedError.isInstance(error)) return '';
          throw error;
        }
      }
      const baseURL = process.env.AI_BASE_URL?.trim();
      const apiKey = config.apiKey || process.env.AI_API_KEY?.trim();
      if (!baseURL || !apiKey) {
        throw new Error('AI_BASE_URL and AI_API_KEY are required for the direct free provider');
      }
      return callOpenAICompatible({
        name: 'open-historia-direct-free',
        baseURL,
        apiKey,
        model: normalizeFreeAiModel(config.model),
        prompt,
      });
    }
    case 'deepseek': {
      return callOpenAICompatible({
        name: 'open-historia-deepseek',
        apiKey: config.apiKey,
        baseURL: 'https://api.deepseek.com',
        model: config.model,
        prompt,
      });
    }
    case 'openai': {
      return callOpenAICompatible({
        name: 'open-historia-openai',
        apiKey: config.apiKey,
        baseURL: 'https://api.openai.com/v1',
        model: config.model,
        prompt,
      });
    }
    case 'anthropic': {
      const anthropic = new Anthropic({ apiKey: config.apiKey });
      const msg = await anthropic.messages.create({
        model: config.model,
        max_tokens: 2048,
        system: systemPrompt,
        messages: [{ role: 'user', content: prompt }],
      });
      if (msg.content[0].type === 'text') {
        return msg.content[0].text;
      }
      return '{}';
    }
    default:
      throw new Error(`Unsupported provider: ${config.provider}`);
  }
}

const llm = new Hono<{ Bindings: WorkerEnv }>();

llm.post('/turn', async (c) => {
  const ip = getClientIp(c.req.raw.headers);
  const { allowed, retryAfterMs } = rateLimit(`turn:${ip}`, {
    maxRequests: 20,
    windowMs: 60_000,
  });
  if (!allowed) {
    return c.json({ error: 'Too many requests. Please slow down.' }, 429, {
      'Retry-After': String(Math.ceil(retryAfterMs / 1000)),
    });
  }

  try {
    const {
      command,
      gameState,
      config,
      history,
      events,
      relations,
      provinceSummary,
      storySoFar,
      completedStepIds,
      promptOverrides,
    } = await c.req.json();

    if (typeof command !== 'string' || command.trim().length === 0) {
      return c.json({ error: 'Command is required' }, 400);
    }
    if (command.length > 2000) {
      return c.json({ error: 'Command is too long (max 2000 characters)' }, 400);
    }
    if (!config || typeof config.provider !== 'string') {
      return c.json({ error: 'Provider config is required' }, 400);
    }
    if (hasUnsupportedProvider(config.provider)) {
      return c.json({ error: 'Unsupported provider' }, 400);
    }

    if (config.provider !== 'local' && config.provider !== 'free-ai' && !config.apiKey) {
      return c.json({ error: 'API Key missing' }, 400);
    }

    const storyContext = resolveStoryContext(config.presetId, completedStepIds);
    const systemPrompt = buildGameMasterPrompt({
      command,
      gameState,
      config,
      history,
      events,
      relations,
      provinceSummary,
      storySoFar,
      completedStepIds,
      promptOverrides,
    });

    const turnDeadline = Date.now() + LLM_TIMEOUT_MS;
    let responseText = '';
    let gatewayReceipt: GatewayReceipt | null = null;

    switch (config.provider) {
      case 'local': {
        responseText = await withTimeout(
          callLocalAI({
            provider: config.model || 'claude',
            prompt: systemPrompt,
            systemPrompt:
              'You are a JSON-only response bot for a grand strategy game. Never explain your answer, only return valid JSON.',
          }),
          'local'
        );
        break;
      }
      case 'google': {
        const genAI = new GoogleGenerativeAI(config.apiKey);
        const preferredModel = normalizeGeminiModel(config.model);

        const requestGemini = async (modelName: string) => {
          const model = genAI.getGenerativeModel({
            model: modelName,
            generationConfig: { responseMimeType: 'application/json' },
          });
          const result = await withTimeout(model.generateContent(systemPrompt), 'google');
          return result.response.text();
        };

        const modelCandidates = Array.from(new Set([preferredModel, ...FALLBACK_GEMINI_MODELS]));

        let lastModelError: unknown = null;
        for (const modelName of modelCandidates) {
          try {
            responseText = await requestGemini(modelName);
            lastModelError = null;
            break;
          } catch (error) {
            if (!isModelSelectionError(error)) throw error;
            lastModelError = error;
          }
        }

        if (!responseText && lastModelError) {
          throw lastModelError;
        }
        break;
      }
      case 'free-ai':
      case 'deepseek':
      case 'openai':
      case 'anthropic': {
        responseText = await withTimeout(
          callProvider(
            systemPrompt,
            config,
            'You are a JSON-only response bot for a grand strategy game. Never explain your answer, only return valid JSON.',
            c.env,
            'turn',
            config.provider === 'free-ai' ? (receipt) => (gatewayReceipt = receipt) : undefined
          ),
          config.provider
        );
        break;
      }
      default:
        throw new Error(`Unsupported provider: ${config.provider}`);
    }

    const fallbackYear = gameState && typeof gameState.turn === 'number' ? gameState.turn : 0;
    let parsedTurn = parseAiTurnResponse(responseText, fallbackYear);
    if (!parsedTurn.parseError && storyContext?.currentStep) {
      const remaining = turnDeadline - Date.now();
      if (remaining <= 0) throw new LLMTimeoutError(config.provider);
      const assessment = await withTimeout(
        callProvider(
          storyDecisionPrompt(storyContext, parsedTurn, command),
          config,
          'Judge the supplied resolved outcome. Return only the requested JSON decision.',
          c.env,
          'storyDecision',
          undefined,
          storyResponseSchema(storyContext)
        ),
        config.provider,
        remaining
      );
      let rawDecision: unknown = null;
      try {
        rawDecision = JSON.parse(extractJsonCandidate(assessment) ?? 'null');
      } catch {
        // An invalid assessment never becomes a fabricated completion.
      }
      parsedTurn = {
        ...parsedTurn,
        storyDecision: sanitizeAiPayload({ storyDecision: rawDecision }, fallbackYear)
          .storyDecision,
      };
    }
    const updates = adjudicateStoryUpdates(parsedTurn, storyContext);
    if (!parsedTurn.parseError) {
      const headers = new Headers();
      setGatewayReceiptHeaders(headers, gatewayReceipt);
      headers.forEach((value, name) => {
        c.header(name, value);
      });
    }
    if (
      !parsedTurn.parseError &&
      storyContext?.currentStep &&
      parsedTurn.storyDecision?.stepId !== storyContext.currentStep.id &&
      !updates.some((update) => update.type === 'storyStep')
    ) {
      return c.json(
        {
          message:
            'The Game Master did not judge the current objective. No changes were applied — try the turn again.',
          updates: [],
        },
        502
      );
    }
    return c.json(
      {
        message: parsedTurn.message,
        updates,
        storySoFar: parsedTurn.storySoFar,
        ...(storyContext?.currentStep ? { storyDecision: parsedTurn.storyDecision } : {}),
      },
      parsedTurn.parseError ? 502 : 200
    );
  } catch (error) {
    console.error(
      'AI Error:',
      error instanceof LLMTimeoutError ? 'timeout' : 'provider-or-response'
    );
    const status =
      error instanceof LLMTimeoutError ? 504 : error instanceof SharedAiBudgetError ? 503 : 500;
    return c.json(
      {
        message:
          error instanceof LLMTimeoutError
            ? 'The Game Master took too long. No changes were applied — try again.'
            : 'The Game Master is unavailable. No changes were applied — try again.',
        updates: [],
      },
      status
    );
  }
});

llm.post('/chat', async (c) => {
  const ip = getClientIp(c.req.raw.headers);
  const { allowed, retryAfterMs } = rateLimit(`chat:${ip}`, {
    maxRequests: 30,
    windowMs: 60_000,
  });
  if (!allowed) {
    return c.json({ error: 'Too many requests. Please slow down.' }, 429, {
      'Retry-After': String(Math.ceil(retryAfterMs / 1000)),
    });
  }

  try {
    const body = await c.req.json();
    const {
      message,
      playerNation,
      targetNation,
      chatHistory,
      gameContext,
      relations,
      recentEvents,
      config,
      promptOverrides: rawPromptOverrides,
    } = body;

    if (hasUnsupportedProvider(config?.provider)) {
      return c.json({ error: 'Unsupported provider' }, 400);
    }
    const promptOverrides = sanitizePromptOverrides(rawPromptOverrides);

    if (config?.provider !== 'local' && config?.provider !== 'free-ai' && !config?.apiKey) {
      return c.json({ error: 'API Key missing' }, 400);
    }
    if (!message || !playerNation || !targetNation) {
      return c.json({ error: 'Missing required fields: message, playerNation, targetNation' }, 400);
    }
    if (typeof message !== 'string' || message.length > 2000) {
      return c.json({ error: 'Message must be a string under 2000 characters' }, 400);
    }

    const prompt = buildDiplomacyPrompt({
      playerNation,
      targetNation,
      message,
      chatHistory: chatHistory || [],
      gameContext: gameContext || { year: 2026, scenario: '', difficulty: 'Realistic' },
      relations: relations || null,
      recentEvents: recentEvents || [],
      promptOverrides,
    });

    const responseText = await withTimeout(
      callProvider(
        prompt,
        config,
        "You are a JSON-only response bot for a grand strategy game's diplomacy system. Never explain your answer, only return valid JSON.",
        c.env,
        'chat'
      ),
      config.provider
    );

    const parsed = parseProviderJson(responseText);
    const sanitized = sanitizeDiplomacyResponse(parsed);

    return c.json(sanitized);
  } catch (error) {
    console.error(
      'Diplomacy Chat Error:',
      error instanceof MalformedProviderOutputError
        ? 'malformed-provider-output'
        : 'provider-or-response'
    );
    const status =
      error instanceof LLMTimeoutError
        ? 504
        : error instanceof SharedAiBudgetError
          ? 503
          : error instanceof MalformedProviderOutputError
            ? 502
            : 500;
    return c.json(
      {
        message:
          'The diplomatic envoy was unable to deliver the message. A courier returns with troubling news of communication failure.',
        tone: 'neutral' as DiplomacyTone,
        relationChange: null,
        error:
          error instanceof MalformedProviderOutputError
            ? 'The AI provider returned malformed output. Please try again.'
            : 'The AI provider could not complete this request.',
      },
      status
    );
  }
});

llm.post('/advisor', async (c) => {
  const ip = getClientIp(c.req.raw.headers);
  const { allowed, retryAfterMs } = rateLimit(`advisor:${ip}`, {
    maxRequests: 20,
    windowMs: 60_000,
  });
  if (!allowed) {
    return c.json({ error: 'Too many requests. Please slow down.' }, 429, {
      'Retry-After': String(Math.ceil(retryAfterMs / 1000)),
    });
  }

  try {
    const body = await c.req.json();
    const {
      question,
      playerNation,
      gameContext,
      recentEvents,
      relations,
      history,
      config,
      promptOverrides,
    } = body;

    if (hasUnsupportedProvider(config?.provider)) {
      return c.json({ error: 'Unsupported provider' }, 400);
    }
    if (config?.provider !== 'local' && config?.provider !== 'free-ai' && !config?.apiKey) {
      return c.json({ error: 'API Key missing' }, 400);
    }
    if (!question || !playerNation) {
      return c.json({ error: 'Missing required fields: question, playerNation' }, 400);
    }
    if (typeof question !== 'string' || question.length > 2000) {
      return c.json({ error: 'Question must be a string under 2000 characters' }, 400);
    }

    const prompt = buildAdvisorPrompt({
      question,
      playerNation,
      gameContext: gameContext || { year: 2026, scenario: '', difficulty: 'Realistic' },
      recentEvents: recentEvents || [],
      relations: relations || [],
      history: history || [],
      promptOverrides,
    });

    const responseText = await withTimeout(
      callProvider(
        prompt,
        config,
        "You are a JSON-only response bot for a grand strategy game's advisor system. Never explain your answer, only return valid JSON.",
        c.env,
        'advisor'
      ),
      config.provider
    );

    const parsed = parseProviderJson(responseText);
    const sanitized = sanitizeAdvisorResponse(parsed);

    return c.json(sanitized);
  } catch (error) {
    console.error(
      'Advisor Error:',
      error instanceof MalformedProviderOutputError
        ? 'malformed-provider-output'
        : 'provider-or-response'
    );
    const status =
      error instanceof LLMTimeoutError
        ? 504
        : error instanceof SharedAiBudgetError
          ? 503
          : error instanceof MalformedProviderOutputError
            ? 502
            : 500;
    return c.json(
      {
        advice:
          'Forgive me, my liege. An unforeseen disturbance has interrupted my counsel. I shall compose my thoughts and return shortly.',
        category: 'general' as AdvisorCategory,
        suggestedActions: ['Wait and try consulting the advisor again'],
        error:
          error instanceof MalformedProviderOutputError
            ? 'The AI provider returned malformed output. Please try again.'
            : 'The AI provider could not complete this request.',
      },
      status
    );
  }
});

export default llm;
