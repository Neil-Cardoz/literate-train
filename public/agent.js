import { connectAgentTools } from "/deepspace-agent.js";

connectAgentTools({
  basePath: "/_deepspace/agent",
  getToken: async () => null,
});
