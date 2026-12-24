import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LLM_TIMEOUT_MS } from '../llm-timeout';
import llm from '../../src/worker/routes/llm';

const app = new Hono().route('/', llm);
const routes = [
  {
    path: '/turn',
    input: {
      command: 'Negotiate aid.',
      gameState: { turn: 1940, players: { player: { name: 'Britain' } } },
    },
    output: { message: 'Aid agreed.', updates: [], storySoFar: 'Aid agreed.' },
    fallback: { message: expect.any(String), updates: [] },
  },
  {
    path: '/chat',
    input: { message: 'Request aid.', playerNation: 'Britain', targetNation: 'France' },
    output: { message: 'Agreed.', tone: 'friendly', relationChange: null },
    fallback: { message: expect.any(String), tone: 'neutral', relationChange: null },
  },
  {
    path: '/advisor',
    input: { question: 'How can we help?', playerNation: 'Britain' },
    output: { advice: 'Offer aid.', category: 'diplomacy', suggestedActions: ['Offer supplies.'] },
    fallback: {
      advice: expect.any(String),
      category: 'general',
      suggestedActions: ['Wait and try consulting the advisor again'],
    },
  },
];
let requestId = 0;

function requestRoute(route: (typeof routes)[number], fetch: ReturnType<typeof vi.fn>) {
  return app.request(
    route.path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-real-ip': `synthetic-gateway-test-${++requestId}`,
      },
      body: JSON.stringify({ ...route.input, config: { provider: 'free-ai', model: 'auto' } }),
    },
    { FREE_AI: { fetch } as unknown as Fetcher, NODE_ENV: 'production' } as never
  );
}

function gatewayOutput(content: string) {
  return Response.json({
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });
}

function gatewayFailure() {
  return Response.json({ error: { message: 'SYNTHETIC_PRIVATE_PROVIDER_ERROR' } }, { status: 503 });
}

describe('gateway route errors', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  for (const route of routes.filter(({ path }) => path !== '/turn')) {
    it.each([
      '',
      'SYNTHETIC_PRIVATE_OUTPUT {',
    ])(`returns 502 for ${route.path} output %j`, async (text) => {
      const fetch = vi.fn().mockResolvedValue(gatewayOutput(text));
      const response = await requestRoute(route, fetch);
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        ...route.fallback,
        error: 'The AI provider returned malformed output. Please try again.',
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(console.error).toHaveBeenCalledWith(
        route.path === '/chat' ? 'Diplomacy Chat Error:' : 'Advisor Error:',
        'malformed-provider-output'
      );
    });
  }

  const advisor = routes.find(({ path }) => path === '/advisor')!;
  it.each([
    '{}',
    '{"advice":null}',
    '{"advice":"   "}',
    '{"advice":{}}',
  ])('rejects unreadable advisor output %s without a second gateway call', async (text) => {
    const fetch = vi.fn().mockResolvedValue(gatewayOutput(text));
    const response = await requestRoute(advisor, fetch);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      ...advisor.fallback,
      error: 'The AI provider returned malformed output. Please try again.',
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('accepts advice without optional metadata in one gateway call', async () => {
    const fetch = vi.fn().mockResolvedValue(gatewayOutput('{"advice":" Offer aid. "}'));
    const response = await requestRoute(advisor, fetch);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      advice: 'Offer aid.',
      category: 'general',
      suggestedActions: ['Review the current diplomatic situation'],
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  const turn = routes[0];
  const fence = (text: string) => '```json\n' + text + '\n```';
  const valid = JSON.stringify(turn.output);

  it('accepts a single fenced turn in one gateway request and retains the receipt', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { role: 'assistant', content: fence(valid) }, finish_reason: 'stop' }],
        x_gateway: {
          request_id: 'test-1',
          project_id: 'open-historia',
          provider: 'example',
          model: 'example',
          attempts: 1,
        },
      })
    );
    const response = await requestRoute(turn, fetch);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(turn.output);
    expect(response.headers.get('x-open-historia-gateway-request-id')).toBe('test-1');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    valid,
    fence(valid),
  ])('rejects a length-limited turn even if its JSON closes (%#)', async (content) => {
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'length' }],
      })
    );
    const response = await requestRoute(turn, fetch);
    expect(response.status).toBe(502);
    expect((await response.json()).updates).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    fence('{"message":"cut off'),
    '{}',
    '[]',
    JSON.stringify({ ...turn.output, updates: [null] }),
    JSON.stringify({ ...turn.output, updates: [{ type: 'time', amount: 1 }, { type: 'unknown' }] }),
    JSON.stringify({ ...turn.output, message: ' ' }),
    fence('{}'),
    fence('[]'),
    fence(JSON.stringify({ ...turn.output, updates: [null] })),
    fence(JSON.stringify({ ...turn.output, message: ' ' })),
    fence(JSON.stringify({ message: 'No memory', updates: [] })),
    fence(valid) + '\n' + fence(valid),
    'Explanation\n' + fence(valid),
    fence(valid) + ' trailing text',
    fence(valid).slice(0, -1),
  ])('rejects unsafe turn wrapper %j without retrying', async (text) => {
    const fetch = vi.fn().mockResolvedValueOnce(gatewayOutput(text));
    const response = await requestRoute(turn, fetch);
    expect(response.status).toBe(502);
    expect((await response.json()).updates).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ['poland-invasion', 200],
    ['other', 502],
  ] as const)('checks the objective ID in a fenced decision for %s', async (stepId, status) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(gatewayOutput(valid))
      .mockResolvedValueOnce(
        gatewayOutput(fence(JSON.stringify({ stepId, achieved: true, evidence: 'Aid delivered.' })))
      );
    const response = await app.request(
      '/turn',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-real-ip': 'synthetic-fence-' + stepId },
        body: JSON.stringify({
          ...turn.input,
          config: { provider: 'free-ai', model: 'auto', presetId: 'ww2-1939' },
        }),
      },
      { FREE_AI: { fetch } as unknown as Fetcher, NODE_ENV: 'production' } as never
    );
    expect(response.status).toBe(status);
    expect((await response.json()).updates).toEqual(
      status === 200 ? [{ type: 'storyStep', stepId, message: 'Aid delivered.' }] : []
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(routes)('retries one transient gateway 503 for $path', async (route) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(gatewayFailure())
      .mockResolvedValueOnce(gatewayOutput(JSON.stringify(route.output)));
    const pending = requestRoute(route, fetch);
    await vi.advanceTimersByTimeAsync(3_000);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(route.output);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(routes)('returns 500 after one failed gateway retry for $path', async (route) => {
    const fetch = vi.fn().mockImplementation(async () => gatewayFailure());
    const pending = requestRoute(route, fetch);
    await vi.advanceTimersByTimeAsync(3_000);
    const response = await pending;
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject(route.fallback);
    if (route.path !== '/turn')
      expect(body.error).toBe('The AI provider could not complete this request.');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(body)).not.toContain('SYNTHETIC_PRIVATE_PROVIDER_ERROR');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'SYNTHETIC_PRIVATE_PROVIDER_ERROR'
    );
  });

  it('shares the 55-second deadline between simulation and objective evaluation', async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) =>
            setTimeout(() => resolve(gatewayOutput(JSON.stringify(routes[0].output))), 50_000)
          )
      )
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    const pending = app.request(
      '/turn',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-real-ip': 'synthetic-shared-judge-deadline',
        },
        body: JSON.stringify({
          ...routes[0].input,
          config: { provider: 'free-ai', model: 'auto', presetId: 'ww2-1939' },
        }),
      },
      { FREE_AI: { fetch } as unknown as Fetcher, NODE_ENV: 'production' } as never
    );
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(LLM_TIMEOUT_MS - 1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).status).toBe(504);
  });

  it.each(routes)('keeps the shared deadline across the gateway retry for $path', async (route) => {
    let finishRetry!: (response: Response) => void;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(gatewayFailure())
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishRetry = resolve;
          })
      );
    const pending = requestRoute(route, fetch);
    await vi.advanceTimersByTimeAsync(LLM_TIMEOUT_MS - 1);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject(route.fallback);
    finishRetry(gatewayOutput(JSON.stringify(route.output)));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
