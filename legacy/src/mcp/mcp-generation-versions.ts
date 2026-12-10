export const UNIFIED_MCP_VERSION = "3.0.0";
export const KNOWLEDGE_MCP_VERSION = "1.6.0";
export const CHAT_MCP_VERSION = "2.3.6";
export const RECIPE_MCP_VERSION = "1.8.2";
export const AGENT_SESSION_MCP_VERSION = "2.0.0";

export const managedMcpGenerationVersions = {
  version: UNIFIED_MCP_VERSION,
  components: {
    knowledge: KNOWLEDGE_MCP_VERSION, chat: CHAT_MCP_VERSION,
    recipes: RECIPE_MCP_VERSION, agent_sessions: AGENT_SESSION_MCP_VERSION,
  },
};
