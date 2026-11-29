// ../../packages/deepspace/src/client/agent-tools.ts
async function connectAgentTools(options) {
  const context = typeof document === "undefined" ? void 0 : document.modelContext ?? (typeof navigator === "undefined" ? void 0 : navigator.modelContext);
  if (!context?.registerTool) return { supported: false, names: [], dispose() {
  } };
  const base = options.basePath ?? "/_deepspace/agent/browser";
  if (!/^\/(?!\/)[a-zA-Z0-9/_-]+$/.test(base)) throw new Error("Use a same-origin agent route.");
  const controller = new AbortController();
  const names = [];
  const dispose = () => {
    controller.abort();
    for (const name of names.splice(0)) context.unregisterTool?.(name);
    options.signal?.removeEventListener("abort", dispose);
  };
  options.signal?.addEventListener("abort", dispose, { once: true });
  if (options.signal?.aborted) dispose();
  const request = async (path, input, signal, toolName) => {
    controller.signal.throwIfAborted();
    const token = await options.getToken(toolName);
    controller.signal.throwIfAborted();
    const response = await fetch(base + path, {
      method: input === void 0 ? "GET" : "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...token ? { Authorization: `Bearer ${token}` } : {}
      },
      ...input === void 0 ? {} : { body: JSON.stringify({ input }) },
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    });
    const body = await response.json();
    if (!response.ok || !body.ok)
      throw new Error(body.error ?? `Agent request failed (${response.status}).`);
    return body;
  };
  try {
    const { tools } = await request("/tools");
    if (!Array.isArray(tools)) throw new Error("Invalid agent tool list.");
    for (const tool of tools) {
      controller.signal.throwIfAborted();
      await context.registerTool(
        {
          name: tool.name,
          description: tool.description || tool.name,
          inputSchema: tool.inputSchema,
          execute: async (input, call) => {
            const result = (await request(
              `/tools/${encodeURIComponent(tool.name)}`,
              input ?? {},
              call?.signal,
              tool.name
            )).result;
            controller.signal.throwIfAborted();
            options.onResult?.(tool.name, result);
            return result;
          }
        },
        { signal: controller.signal }
      );
      names.push(tool.name);
      if (controller.signal.aborted) {
        dispose();
        controller.signal.throwIfAborted();
      }
    }
    return { supported: true, names: [...names], dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
export {
  connectAgentTools
};
