import test from "node:test";
import assert from "node:assert/strict";
import app, { Board } from "../../worker.js";
import { schemas } from "../../schemas.js";

const profile = {
  location: "Delhi",
  household: "Young children",
  travel: "Car",
  home: "Near a busy road",
  priorities: "School pickup",
};

function createEnv({ failModel = false, limited = false } = {}) {
  let calls = 0;
  const env = {
    DEEPSPACE_APP_ID: "app_test",
    APP_OWNER_JWT: "test-only",
    BOARD: {
      idFromName: () => "test",
      get: () => ({ fetch: async () => Response.json({ allowed: !limited }) }),
    },
    ASSETS: { fetch: async () => new Response("asset") },
    API_WORKER: {
      fetch: async () => {
        calls++;
        if (failModel) throw new Error("offline");
        return Response.json({
          success: true,
          data: { content: [{ text: "A tailored cleaner-air plan" }] },
        });
      },
    },
  };
  return { env, calls: () => calls };
}

function request(body, headers = {}) {
  return new Request("https://urban-air.test/api/plan", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("valid plan uses the server-side model and does not disclose credentials", async () => {
  const { env, calls } = createEnv();
  const response = await app.fetch(request(profile), env);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.plan, "A tailored cleaner-air plan");
  assert.equal(result.source, "Claude via DeepSpace McAPI");
  assert.equal(calls(), 1);
  assert.ok(!JSON.stringify(result).includes("test-only"));
});

test("model receives bounded household context and safety instructions", async () => {
  const { env } = createEnv();
  let sent;
  env.API_WORKER.fetch = async (_url, options) => {
    sent = options;
    return Response.json({ data: { content: [{ text: "Plan ready" }] } });
  };
  const response = await app.fetch(request(profile), env);
  assert.equal(response.status, 200);
  const payload = JSON.parse(sent.body);
  for (const value of Object.values(profile))
    assert.ok(payload.messages[0].content.includes(value));
  assert.match(payload.system, /untrusted data/i);
  assert.match(payload.system, /do not diagnose/i);
  assert.equal(sent.headers.Authorization, "Bearer test-only");
  assert.doesNotMatch(JSON.stringify(await response.json()), /test-only/);
});

test("each missing, blank, non-string, or overlong profile field is rejected", async () => {
  const limits = {
    location: 80,
    household: 80,
    travel: 80,
    home: 80,
    priorities: 160,
  };
  const { env, calls } = createEnv();
  for (const [field, limit] of Object.entries(limits)) {
    for (const value of [undefined, " \t", null, 42, "x".repeat(limit + 1)]) {
      const response = await app.fetch(
        request({ ...profile, [field]: value }),
        env,
      );
      assert.equal(response.status, 400, `${field}=${String(value)}`);
    }
  }
  assert.equal(calls(), 0);
});

test("invalid, oversized and cross-origin requests never reach the model", async () => {
  const { env, calls } = createEnv();
  assert.equal(
    (await app.fetch(request({ ...profile, location: "  " }), env)).status,
    400,
  );
  assert.equal(
    (
      await app.fetch(
        request({ ...profile, priorities: "x".repeat(5000) }),
        env,
      )
    ).status,
    413,
  );
  assert.equal(
    (await app.fetch(request(profile, { origin: "https://other.test" }), env))
      .status,
    403,
  );
  assert.equal(calls(), 0);
});

test("rate limit returns a retryable response without invoking the model", async () => {
  const { env, calls } = createEnv({ limited: true });
  const response = await app.fetch(request(profile), env);
  assert.equal(response.status, 429);
  assert.ok(response.headers.has("retry-after"));
  assert.equal(calls(), 0);
});

test("a failed limiter never invokes the paid model", async () => {
  const { env, calls } = createEnv();
  env.BOARD.get = () => ({
    fetch: async () => {
      throw new Error("storage unavailable");
    },
  });
  const result = await (await app.fetch(request(profile), env)).json();
  assert.equal(result.source, "Safety fallback");
  assert.equal(calls(), 0);
});

test("oversized streamed requests are rejected without a content length", async () => {
  const { env, calls } = createEnv();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(4097)));
      controller.close();
    },
  });
  const req = new Request("https://urban-air.test/api/plan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  });
  assert.equal((await app.fetch(req, env)).status, 413);
  assert.equal(calls(), 0);
});

test("model outage produces an explicitly labelled, useful fallback", async () => {
  const { env } = createEnv({ failModel: true });
  const response = await app.fetch(request(profile), env);
  const result = await response.json();
  assert.equal(result.source, "Safety fallback");
  assert.match(result.plan, /AT HOME/);
  assert.match(result.plan, /local public-health alerts/i);
});

test("fallback adapts to staying home, children, and a busy road", async () => {
  const { env } = createEnv({ failModel: true });
  const response = await app.fetch(
    request({ ...profile, travel: "Mostly at home" }),
    env,
  );
  const result = await response.json();
  assert.match(result.plan, /errands together when travel is needed/i);
  assert.match(result.plan, /sensitive household members/i);
  assert.match(result.plan, /traffic-facing windows/i);
  assert.doesNotMatch(result.plan, /choose transit, carpooling/i);
});

test("unsuccessful or malformed model responses produce a labelled fallback", async () => {
  for (const response of [
    new Response("unavailable", { status: 503 }),
    new Response("not-json", { status: 200 }),
    Response.json({ success: true, data: { content: [] } }),
  ]) {
    const { env } = createEnv();
    env.API_WORKER.fetch = async () => response;
    const result = await (await app.fetch(request(profile), env)).json();
    assert.equal(result.source, "Safety fallback");
    assert.ok(result.notice);
  }
});

test("unsupported methods and unknown routes fail safely", async () => {
  const { env } = createEnv();
  assert.equal(
    (await app.fetch(new Request("https://urban-air.test/api/plan"), env))
      .status,
    405,
  );
  assert.equal(
    (
      await app.fetch(
        new Request("https://urban-air.test/api/no-such-route"),
        env,
      )
    ).status,
    404,
  );
});

test("field limits, malformed content and response security headers are enforced", async () => {
  const { env, calls } = createEnv();
  assert.equal(
    (await app.fetch(request({ ...profile, location: "x".repeat(81) }), env))
      .status,
    400,
  );
  assert.equal(
    (
      await app.fetch(
        new Request("https://urban-air.test/api/plan", {
          method: "POST",
          body: "not json",
        }),
        env,
      )
    ).status,
    415,
  );
  assert.equal(
    (
      await app.fetch(
        new Request("https://urban-air.test/api/plan", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{",
        }),
        env,
      )
    ).status,
    400,
  );
  const response = await app.fetch(request(profile), env);
  assert.match(
    response.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(calls(), 1);
});

test("only administrators can delete shared pledges at the data layer", () => {
  const permissions = schemas.find(
    (schema) => schema.name === "items",
  ).permissions;
  assert.equal(permissions["*"].delete, false);
  assert.equal(permissions["*"].create, false);
  assert.equal(permissions.viewer.create, false);
  assert.equal(permissions.member.create, false);
  assert.equal(permissions.admin.create, true);
  assert.equal(permissions.member.delete, false);
  assert.equal(permissions.admin.delete, true);
});

test("durable plan limiter caps a client and uses bounded daily storage", async () => {
  const records = new Map();
  const txn = {
    get: async (key) => records.get(key),
    put: async (key, value) => records.set(key, value),
  };
  const board = { state: { storage: { transaction: (fn) => fn(txn) } } };
  const limit = async (client) => {
    const req = new Request("https://internal/__urban_air/plan-limit", {
      method: "POST",
      headers: { "x-client-key": client },
    });
    return (await Board.prototype.fetch.call(board, req)).json();
  };
  for (let i = 0; i < 10; i++)
    assert.equal((await limit("a".repeat(64))).allowed, true);
  const denied = await limit("a".repeat(64));
  assert.equal(denied.allowed, false);
  assert.ok(denied.retryAfter > 0);
  assert.equal((await limit("b".repeat(64))).allowed, true);
  assert.equal(records.size, 1);
  const usage = records.get("urban-air:plan-usage");
  usage.total = 100;
  assert.equal((await limit("c".repeat(64))).allowed, false);
  usage.day = "2000-01-01";
  assert.equal((await limit("c".repeat(64))).allowed, true);
});
