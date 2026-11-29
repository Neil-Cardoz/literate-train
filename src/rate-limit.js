const DAY_MS = 86_400_000;
const DAILY_TOTAL = 100;
const DAILY_PER_CLIENT = 10;

/** Consume one quota token in an atomic Durable Object storage transaction. */
export async function consumeQuota(storage, request, kind = "plan") {
  const client = request.headers.get("x-client-key");
  if (request.method !== "POST" || !client || !/^[a-f0-9]{64}$/.test(client)) {
    return Response.json(
      { error: "Invalid rate-limit request" },
      { status: 400 },
    );
  }
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const storageKey = `urban-air:${kind}-usage`;
  const allowed = await storage.transaction(async (txn) => {
    let usage = await txn.get(storageKey);
    if (!usage || usage.day !== day) usage = { day, total: 0, clients: {} };
    if (
      usage.total >= (kind === "pledge" ? 200 : DAILY_TOTAL) ||
      (usage.clients[client] || 0) >= DAILY_PER_CLIENT
    )
      return false;
    usage.total++;
    usage.clients[client] = (usage.clients[client] || 0) + 1;
    await txn.put(storageKey, usage);
    return true;
  });
  const nextDay = Date.parse(`${day}T00:00:00.000Z`) + DAY_MS;
  return Response.json({
    allowed,
    retryAfter: Math.max(1, Math.ceil((nextDay - now) / 1000)),
  });
}

/** Only a keyed digest of the Cloudflare-provided client address is persisted. */
export async function checkLimit(request, env, board, kind = "plan") {
  const address = request.headers.get("cf-connecting-ip") || "unknown";
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.APP_OWNER_JWT || "local-development"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(address),
  );
  const client = [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const response = await board.fetch(
    `https://board.internal/__urban_air/${kind}-limit`,
    {
      method: "POST",
      headers: { "x-client-key": client },
    },
  );
  if (!response.ok) throw new Error("Rate limiter unavailable");
  return response.json();
}
