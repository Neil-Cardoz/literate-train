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
} from "./deepspace-agent.js";
import { schemas } from "./schemas.js";
import { consumeQuota, checkLimit } from "./src/rate-limit.js";
import { readJson, cleanText } from "./src/request.js";
import { fallbackPlan, generatePlan } from "./src/plans.js";

export class Board extends RecordRoom {
  constructor(ctx, env) {
    super(ctx, env, schemas, { ownerUserId: env.OWNER_USER_ID });
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (
      path === "/__urban_air/plan-limit" ||
      path === "/__urban_air/pledge-limit"
    ) {
      return consumeQuota(
        this.state.storage,
        request,
        path.includes("pledge") ? "pledge" : "plan",
      );
    }
    return super.fetch(request);
  }
}

const MAX_PLEDGE_LENGTH = 240;
async function handle(request, env) {
  const url = new URL(request.url);
  const scope = "app:" + env.DEEPSPACE_APP_ID;
  const board = env.BOARD.get(env.BOARD.idFromName(scope));

  if (url.pathname === "/api/plan") {
    if (request.method !== "POST")
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    const parsed = await readJson(request);
    if (parsed.error)
      return Response.json({ error: parsed.error }, { status: parsed.status });
    const body = parsed.data;
    const limits = {
      location: 80,
      household: 80,
      travel: 80,
      home: 80,
      priorities: 160,
    };
    if (
      Object.entries(limits).some(
        ([field, limit]) =>
          typeof body?.[field] !== "string" ||
          !body[field].trim() ||
          body[field].length > limit,
      )
    ) {
      return Response.json(
        {
          error: "Please complete each planning field within its length limit.",
        },
        { status: 400 },
      );
    }
    const profile = Object.fromEntries(
      Object.entries(limits).map(([field, limit]) => [
        field,
        cleanText(body[field], limit),
      ]),
    );
    let limit;
    try {
      limit = await checkLimit(request, env, board);
    } catch {
      console.error("plan_rate_limit_unavailable");
      return Response.json({
        plan: fallbackPlan(profile),
        source: "Safety fallback",
        notice: "Safety checks are temporarily unavailable.",
      });
    }
    if (!limit.allowed)
      return Response.json(
        {
          error:
            "The daily plan limit has been reached. Please try again later.",
        },
        {
          status: 429,
          headers: { "Retry-After": String(limit.retryAfter || 3600) },
        },
      );
    try {
      return Response.json(await generatePlan(env, profile));
    } catch {
      console.error("plan_ai_service_unavailable");
      return Response.json({
        plan: fallbackPlan(profile),
        source: "Safety fallback",
        notice: "The AI service is temporarily unavailable.",
      });
    }
  }

  if (
    url.pathname === "/api/live" ||
    url.pathname === "/ws/" + scope ||
    ["/api/items", "/api/delete"].includes(url.pathname)
  ) {
    const token = request.headers.get("Authorization")?.replace(/^Bearer /, "");
    const verifier = {
      publicKey: env.AUTH_JWT_PUBLIC_KEY,
      issuer: env.AUTH_JWT_ISSUER,
    };
    let auth = null;
    if (token && verifier.publicKey && verifier.issuer) {
      try {
        auth =
          (await verifyAgentToken(verifier, token, url.origin)).result ||
          (await verifyJwt(verifier, token)).result;
      } catch {
        // Invalid tokens and missing verifier configuration fail closed.
      }
    }
    if (token && !auth)
      return Response.json(
        { error: "Invalid or expired token" },
        { status: 401 },
      );
    if (url.pathname === "/api/live" || url.pathname === "/ws/" + scope) {
      url.pathname = "/ws/" + scope;
      const headers = new Headers(request.headers);
      headers.delete("X-App-Action");
      headers.delete("X-User-Id");
      return board.fetch(
        authenticatedRoomRequest(
          new Request(new Request(url, request), { headers }),
          auth,
        ),
      );
    }
    const execute = createUserToolExecutor(
      { ...env, RECORD_ROOMS: env.BOARD },
      auth?.userId || "",
      request.signal,
    );
    const call = async (name, params = {}) => {
      const result = await execute(name, { collection: "items", ...params });
      if (!result.success)
        throw new AgentToolError("record_operation_failed", result.error, 400);
      return result.data;
    };
    const list = async () =>
      (
        await call("records.query", {
          limit: 100,
          orderBy: "createdAt",
          orderDir: "desc",
        })
      ).records.map((record) => ({
        id: record.recordId,
        ...record.data,
        created: Date.parse(record.createdAt),
      }));
    if (request.method === "GET" && url.pathname === "/api/items")
      return Response.json(await list());
    if (request.method !== "POST")
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    if (url.pathname === "/api/delete" && !auth)
      return Response.json(
        { error: "Sign in as an administrator to remove a pledge." },
        { status: 403 },
      );
    const parsed = await readJson(request);
    if (parsed.error)
      return Response.json({ error: parsed.error }, { status: parsed.status });
    const body = parsed.data;
    if (
      request.method === "POST" &&
      url.pathname === "/api/items" &&
      typeof body?.text === "string"
    ) {
      const text = body.text.trim();
      if (!text || text.length > MAX_PLEDGE_LENGTH)
        return Response.json(
          { error: "Enter a pledge of up to 240 characters." },
          { status: 400 },
        );
      let limit;
      try {
        limit = await checkLimit(request, env, board, "pledge");
      } catch {
        console.error("pledge_write_limiter_unavailable");
        return Response.json(
          {
            error:
              "Sharing is temporarily unavailable. Please try again later.",
          },
          { status: 503 },
        );
      }
      if (!limit.allowed)
        return Response.json(
          { error: "The daily pledge limit has been reached." },
          {
            status: 429,
            headers: { "Retry-After": String(limit.retryAfter || 3600) },
          },
        );
      // Construct a new internal request; no caller-supplied headers may reach the privileged action.
      const response = await board.fetch(
        "https://board.internal/api/tools/execute",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-App-Action": "true",
          },
          body: JSON.stringify({
            tool: "records.create",
            params: { collection: "items", data: { text } },
          }),
        },
      );
      const created = await response.json();
      if (!response.ok || !created.success)
        throw new AgentToolError(
          "record_operation_failed",
          "Unable to share pledge.",
          503,
        );
      return Response.json(await list());
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/delete" &&
      typeof body?.id === "string"
    ) {
      await call("records.delete", { recordId: body.id });
      return Response.json(await list());
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  if (url.pathname.startsWith("/api/"))
    return Response.json({ error: "Not found" }, { status: 404 });
  return env.ASSETS.fetch(request);
}

const app = new Hono();
app.use("*", async (c, next) => {
  await next();
  if (c.res.status === 101) return;
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
  if (new URL(c.req.url).pathname === "/api/plan")
    c.header("Cache-Control", "no-store");
  c.header(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss: https://geocoding-api.open-meteo.com https://api.open-meteo.com https://air-quality-api.open-meteo.com; img-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  );
});
registerAgentToolTransports(app, {
  basePath: "/_deepspace/agent",
  describe: (env) => ({
    id: env.DEEPSPACE_APP_ID,
    name: env.APP_NAME || "Urban Air",
  }),
  resolveTools: async (request, env) => {
    const call = async (path, input) => {
      const response = await handle(
        new Request(new URL(path, request.url), {
          method: input === undefined ? "GET" : "POST",
          headers: {
            "Content-Type": "application/json",
            ...(request.headers.get("cf-connecting-ip")
              ? { "cf-connecting-ip": request.headers.get("cf-connecting-ip") }
              : {}),
            ...(request.headers.get("origin")
              ? { origin: request.headers.get("origin") }
              : {}),
          },
          ...(input === undefined ? {} : { body: JSON.stringify(input) }),
        }),
        env,
      );
      const data = await response.json();
      if (!response.ok)
        throw new AgentToolError(
          "request_failed",
          data.error || "Request failed",
          response.status,
        );
      return data;
    };
    return {
      community_pledges_list: tool({
        description: "List public low-emission community pledges.",
        inputSchema: jsonSchema({
          type: "object",
          properties: {},
          additionalProperties: false,
        }),
        execute: () => call("/api/items"),
      }),
      community_pledges_add: tool({
        description:
          "Add a public low-emission community pledge. Do not include personal details.",
        inputSchema: jsonSchema({
          type: "object",
          properties: {
            text: {
              type: "string",
              minLength: 1,
              maxLength: MAX_PLEDGE_LENGTH,
            },
          },
          required: ["text"],
          additionalProperties: false,
        }),
        execute: (input) => call("/api/items", input),
      }),
    };
  },
});
app.all("*", (c) => handle(c.req.raw, c.env));
app.onError((error, c) =>
  c.json(
    {
      error:
        error instanceof AgentToolError
          ? error.message
          : "An unexpected error occurred.",
    },
    error instanceof AgentToolError ? error.status : 500,
  ),
);
export default app;
