import { generateText, jsonSchema, Output, streamText } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

import llm, { selectFreeAiGatewayModel } from '../src/worker/routes/llm';

const app = new Hono().route('/', llm);

function gatewayBinding(responses: string[], x_gateway?: unknown) {
  const requests: Request[] = [];
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request);
    const body = JSON.parse(await request.clone().text()) as { stream?: boolean };
    if (body.stream) {
      return new Response(
        'data: {"choices":[{"delta":{"content":"streamed"},"finish_reason":null}]}' +
          '\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}' +
          '\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    }
    return Response.json({
      choices: [
        { message: { role: 'assistant', content: responses.shift() }, finish_reason: 'stop' },
      ],
      ...(x_gateway === undefined ? {} : { x_gateway }),
    });
  });
  return { binding: { fetch } as unknown as Fetcher, fetch, requests };
}

describe('Free AI gateway SDK adapter', () => {
  it('returns bounded gateway receipt headers with the completed turn response', async () => {
    const { binding } = gatewayBinding(
      [
        JSON.stringify({
          message: 'The agreement is accepted.',
          updates: [],
          storySoFar: 'Ready.',
        }),
      ],
      {
        request_id: 'gw_req-20261025-abc123',
        project_id: 'open-historia',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        attempts: 1,
        ignored: 'must not be exposed',
      }
    );
    const response = await app.request(
      '/turn',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: 'Negotiate aid.',
          gameState: { turn: 1940, players: { player: { name: 'Britain' } } },
          config: { provider: 'free-ai', model: 'auto' },
        }),
      },
      { FREE_AI: binding, NODE_ENV: 'production' } as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ message: 'The agreement is accepted.' });
    expect(response.headers.get('x-open-historia-gateway-request-id')).toBe(
      'gw_req-20261025-abc123'
    );
    expect(response.headers.get('x-open-historia-gateway-project-id')).toBe('open-historia');
    expect(response.headers.get('x-open-historia-gateway-provider')).toBe('gemini');
    expect(response.headers.get('x-open-historia-gateway-model')).toBe('gemini-2.5-flash');
    expect(response.headers.get('x-open-historia-gateway-attempts')).toBe('1');
    expect(response.headers.get('x-open-historia-gateway-ignored')).toBeNull();
    expect(Array.from(response.headers.keys()).join(' ')).not.toContain('prompt');
  });

  it('keeps a completed turn intact and omits headers for malformed gateway metadata', async () => {
    const { binding } = gatewayBinding(
      [
        JSON.stringify({
          message: 'The agreement is accepted.',
          updates: [],
          storySoFar: 'Ready.',
        }),
      ],
      {
        request_id: 'bad\r\nset-cookie: secret',
        project_id: 'open-historia',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        attempts: 1,
      }
    );
    const response = await app.request(
      '/turn',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: 'Negotiate aid.',
          gameState: { turn: 1940, players: { player: { name: 'Britain' } } },
          config: { provider: 'free-ai', model: 'auto' },
        }),
      },
      { FREE_AI: binding, NODE_ENV: 'production' } as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ message: 'The agreement is accepted.' });
    expect(response.headers.get('x-open-historia-gateway-request-id')).toBeNull();
    expect(response.headers.get('x-open-historia-gateway-attempts')).toBeNull();
  });

  it('attributes actual SDK JSON-mode and streaming calls and fails closed without production binding', async () => {
    const { binding, fetch, requests } = gatewayBinding(['{"message":"ok"}']);
    const model = selectFreeAiGatewayModel(binding, 'production');
    if (!model) throw new Error('Gateway model was not selected');

    await generateText({
      model,
      prompt: 'Synthetic JSON probe',
      output: Output.object({
        schema: jsonSchema({
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
        }),
      }),
      maxOutputTokens: 2048,
      maxRetries: 0,
    });
    const streamed = streamText({ model, prompt: 'Synthetic stream probe', maxRetries: 0 });
    await expect(streamed.text).resolves.toBe('streamed');

    expect(fetch).toHaveBeenCalledTimes(2);
    for (const request of requests) {
      expect(request.url).toBe('https://fleet-gateway.internal/v1/chat/completions');
      expect(request.headers.get('x-gateway-project-id')).toBe('open-historia');
      expect(request.headers.get('authorization')).toBe('Bearer service-binding');
      expect(JSON.parse(await request.clone().text()).model).toBe('auto');
    }
    const jsonBody = JSON.parse(await requests[0].clone().text());
    expect(jsonBody.response_format).toEqual({ type: 'json_object' });
    expect(jsonBody.max_tokens).toBe(2048);
    expect(JSON.parse(await requests[1].clone().text()).stream).toBe(true);
    expect(() => selectFreeAiGatewayModel(undefined, 'production')).toThrow(
      /required in production/
    );
    expect(selectFreeAiGatewayModel(undefined, 'development')).toBeNull();
  });

  it.each([
    [
      '/turn',
      {
        command: 'Negotiate aid.',
        gameState: { turn: 1940, players: { player: { name: 'Britain' } } },
        config: { provider: 'free-ai', model: 'auto' },
      },
      { message: 'Aid agreed.', updates: [], storySoFar: 'Aid agreed.' },
    ],
    [
      '/chat',
      {
        message: 'Can we arrange relief?',
        playerNation: 'Britain',
        targetNation: 'France',
        config: { provider: 'free-ai', model: 'auto' },
      },
      { message: 'Yes.', tone: 'friendly', relationChange: null },
    ],
    [
      '/advisor',
      {
        question: 'How can we help?',
        playerNation: 'Britain',
        config: { provider: 'free-ai', model: 'auto' },
      },
      { advice: 'Negotiate aid.', category: 'diplomacy', suggestedActions: ['Offer supplies.'] },
    ],
  ])('routes %s through the attributed gateway SDK model', async (path, input, output) => {
    const { binding, fetch, requests } = gatewayBinding([JSON.stringify(output)]);
    const response = await app.request(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
      { FREE_AI: binding, NODE_ENV: 'production' } as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(output);
    expect(fetch).toHaveBeenCalledOnce();
    expect(requests[0].url).toBe('https://fleet-gateway.internal/v1/chat/completions');
    expect(requests[0].headers.get('x-gateway-project-id')).toBe('open-historia');
    expect(requests[0].headers.get('authorization')).toBe('Bearer service-binding');
    const body = JSON.parse(await requests[0].clone().text());
    expect(body.model).toBe('auto');
    expect(body.min_reasoning_level).toBe(path === '/turn' ? 'high' : undefined);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.max_tokens).toBe(2048);
  });

  it('relaxes the tier only on the existing retry and resets it for the next turn', async () => {
    const output = { message: 'Aid agreed.', updates: [], storySoFar: 'Aid agreed.' };
    const { binding, fetch } = gatewayBinding([JSON.stringify(output), JSON.stringify(output)]);
    fetch.mockResolvedValueOnce(
      Response.json({ error: { code: 'no_candidate', message: 'Unavailable' } }, { status: 503 })
    );
    for (let i = 0; i < 2; i++) {
      const response = await app.request(
        '/turn',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            command: 'Negotiate aid.',
            gameState: { turn: 1940, players: { player: { name: 'Britain' } } },
            config: { provider: 'free-ai', model: 'auto' },
          }),
        },
        { FREE_AI: binding, NODE_ENV: 'production' } as never
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject(output);
    }
    expect(fetch).toHaveBeenCalledTimes(3);
    const bodies = await Promise.all(fetch.mock.calls.map(([req]) => req.clone().json()));
    expect(bodies[0]).toMatchObject({ model: 'auto', min_reasoning_level: 'high' });
    expect(bodies[1]).toEqual({ ...bodies[0], min_reasoning_level: undefined });
    expect(bodies[2]).toMatchObject({ model: 'auto', min_reasoning_level: 'high' });
  });

  it('does not use Workers AI when production gateway binding is missing', async () => {
    const run = vi.fn();
    const response = await app.request(
      '/turn',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: 'Negotiate aid.',
          gameState: { turn: 1940 },
          config: { provider: 'free-ai', model: 'auto' },
        }),
      },
      { AI: { run }, NODE_ENV: 'production' } as never
    );
    expect(response.status).toBe(500);
    expect(run).not.toHaveBeenCalled();
  });
});
