import {
  Hono,
  tool,
  jsonSchema,
  RecordRoom,
  createUserToolExecutor,
  authenticatedRoomRequest,
  verifyJwt,
  verifyAgentToken,
  registerAgentToolTransports,
  AgentToolError,
} from './deepspace-agent.js';
import { schemas } from './schemas.js';

export class Board extends RecordRoom {
  constructor(ctx, env) {
    super(ctx, env, schemas, { ownerUserId: env.OWNER_USER_ID });
  }
}

const MAX_PLEDGE_LENGTH = 240;
const cleanText = (value, maxLength) =>
  typeof value === 'string' ? value.trim().slice(0, maxLength) : '';

function buildPlanPrompt(profile) {
  return `Create a practical, concise winter-smog action plan for a household.\nLocation: ${profile.location}\nHousehold: ${profile.household}\nDaily travel: ${profile.travel}\nHome: ${profile.home}\nPriorities: ${profile.priorities}\n\nReturn plain text using exactly these headings: TODAY, AT HOME, GETTING AROUND, COMMUNITY, IMPACT. Under each heading give 2 short bullets. Explain impact as an estimate or direction, never invent local AQI readings, medical diagnoses, or guaranteed health outcomes. Include a short note to follow local public-health alerts and seek professional advice for symptoms. Prefer low-cost, low-emission choices and make the plan kind, specific, and feasible.`;
}

function fallbackPlan(profile) {
  const travel = /walk|bike|transit|bus|metro/i.test(profile.travel)
    ? 'Keep your lower-emission trip where conditions allow; shift errands to one route.'
    : 'Combine errands, avoid idling, and choose transit, carpooling, walking, or cycling when local guidance says outdoor activity is safer.';
  return `TODAY\n• Check your local official AQI source before outdoor plans.\n• ${travel}\n\nAT HOME\n• Keep smoke out: close windows facing traffic during poor-air hours and ventilate when local conditions improve.\n• Create one cleaner-air room; avoid incense, smoking, and high-smoke cooking.\n\nGETTING AROUND\n• Choose the least-polluting practical trip and delay non-essential travel during severe alerts.\n• If driving is necessary, avoid idling near schools and homes.\n\nCOMMUNITY\n• Share an alert check-in with neighbours, especially households with children or older adults.\n• Suggest a no-idling pickup zone or a shared errand run.\n\nIMPACT\n• Fewer idling and vehicle kilometres reduce tailpipe emissions; indoor source control reduces particles generated inside.\n• This is general information, not medical advice. Follow local public-health alerts and seek professional advice for symptoms.`;
}

async function generatePlan(env, profile) {
  const response = await env.API_WORKER.fetch(
    'https://api.internal/api/integrations/anthropic/chat-completion',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + env.APP_OWNER_JWT,
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5',
        max_tokens: 650,
        temperature: 0.35,
        system:
          'You are Urban Air, a safety-conscious urban-air-quality assistant. Give general practical guidance only; do not diagnose, prescribe, or claim live pollution readings. Never recommend cloth or surgical masks as protection against fine particles. If mentioning respirators, say a well-fitting N95 or equivalent can reduce particle exposure for adults; fit and use for children require guidance from a qualified professional. Never suggest sealing a home indefinitely: maintain safe ventilation, especially when using combustion appliances. Do not invent daily pollution patterns.',
        messages: [{ role: 'user', content: buildPlanPrompt(profile) }],
      }),
    },
  );
  const payload = await response.json().catch(() => null);
  const content = payload?.data?.content ?? payload?.content;
  const text = Array.isArray(content)
    ? content.map((part) => part?.text || '').join('\n')
    : typeof content === 'string'
      ? content
      : '';
  return response.ok && text.trim()
    ? { plan: text.trim(), source: 'Claude via DeepSpace McAPI' }
    : { plan: fallbackPlan(profile), source: 'Safety fallback' };
}

async function handle(request, env) {
  const url = new URL(request.url);
  const scope = 'app:' + env.DEEPSPACE_APP_ID;
  const board = env.BOARD.get(env.BOARD.idFromName(scope));

  if (url.pathname === '/api/plan') {
    if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
    const body = await request.json().catch(() => null);
    const profile = {
      location: cleanText(body?.location, 80),
      household: cleanText(body?.household, 80),
      travel: cleanText(body?.travel, 80),
      home: cleanText(body?.home, 80),
      priorities: cleanText(body?.priorities, 160),
    };
    if (Object.values(profile).some((value) => !value))
      return Response.json({ error: 'Please complete each planning field.' }, { status: 400 });
    try {
      return Response.json(await generatePlan(env, profile));
    } catch {
      return Response.json({ plan: fallbackPlan(profile), source: 'Safety fallback' });
    }
  }

  if (
    url.pathname === '/api/live' ||
    url.pathname === '/ws/' + scope ||
    ['/api/items', '/api/delete'].includes(url.pathname)
  ) {
    const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') || url.searchParams.get('token');
    const verifier = { publicKey: env.AUTH_JWT_PUBLIC_KEY, issuer: env.AUTH_JWT_ISSUER };
    const auth = token
      ? (await verifyAgentToken(verifier, token, url.origin)).result || (await verifyJwt(verifier, token)).result
      : null;
    if (token && !auth) return Response.json({ error: 'Invalid or expired token' }, { status: 401 });
    if (url.pathname === '/api/live' || url.pathname === '/ws/' + scope) {
      url.pathname = '/ws/' + scope;
      return board.fetch(authenticatedRoomRequest(new Request(url, request), auth));
    }
    const execute = createUserToolExecutor({ ...env, RECORD_ROOMS: env.BOARD }, auth?.userId || '', request.signal);
    const call = async (name, params = {}) => {
      const result = await execute(name, { collection: 'items', ...params });
      if (!result.success) throw new AgentToolError('record_operation_failed', result.error, 400);
      return result.data;
    };
    const list = async () => (await call('records.query', { limit: 100, orderBy: 'createdAt', orderDir: 'desc' })).records.map((record) => ({ id: record.recordId, ...record.data, created: Date.parse(record.createdAt) }));
    if (request.method === 'GET' && url.pathname === '/api/items') return Response.json(await list());
    const body = await request.json().catch(() => null);
    if (request.method === 'POST' && url.pathname === '/api/items' && typeof body?.text === 'string') {
      const text = cleanText(body.text, MAX_PLEDGE_LENGTH);
      if (!text) return Response.json({ error: 'Enter a pledge before sharing.' }, { status: 400 });
      await call('records.create', { data: { text } });
      return Response.json(await list());
    }
    if (request.method === 'POST' && url.pathname === '/api/delete' && typeof body?.id === 'string') {
      await call('records.delete', { recordId: body.id });
      return Response.json(await list());
    }
    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  if (url.pathname.startsWith('/api/')) return Response.json({ error: 'Not found' }, { status: 404 });
  return env.ASSETS.fetch(request);
}

const app = new Hono();
registerAgentToolTransports(app, {
  basePath: '/_deepspace/agent',
  describe: (env) => ({ id: env.DEEPSPACE_APP_ID, name: env.APP_NAME || 'Urban Air' }),
  resolveTools: async (request, env) => {
    const call = async (path, input) => {
      const response = await handle(new Request(new URL(path, request.url), {
        method: input === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      }), env);
      const data = await response.json();
      if (!response.ok) throw new AgentToolError('request_failed', data.error || 'Request failed', response.status);
      return data;
    };
    return {
      community_pledges_list: tool({ description: 'List public low-emission community pledges.', inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }), execute: () => call('/api/items') }),
      community_pledges_add: tool({ description: 'Add a public low-emission community pledge. Do not include personal details.', inputSchema: jsonSchema({ type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: MAX_PLEDGE_LENGTH } }, required: ['text'], additionalProperties: false }), execute: (input) => call('/api/items', input) }),
    };
  },
});
app.all('*', (c) => handle(c.req.raw, c.env));
app.onError((error, c) => c.json({ error: error.message }, error instanceof AgentToolError ? error.status : 500));
export default app;
