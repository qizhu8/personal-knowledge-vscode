/** Deferred entry points: importing the business controller never initializes a native host. */
export const configurePersonaProfiles: typeof import("./persona-profile-ui").configurePersonaProfiles =
  (...args) => require("./persona-profile-ui").configurePersonaProfiles(...args);
export const warmMcpPythonProbes: typeof import("../mcp/mcp").warmMcpPythonProbes =
  (...args) => require("../mcp/mcp").warmMcpPythonProbes(...args);
export const mcpServerDefinitionData: typeof import("../mcp/mcp").mcpServerDefinitionData =
  (...args) => require("../mcp/mcp").mcpServerDefinitionData(...args);
export const managedMcpServerDirectory: typeof import("../mcp/mcp").managedMcpServerDirectory =
  (...args) => require("../mcp/mcp").managedMcpServerDirectory(...args);
export const runFixtureChatAcceptance: typeof import("./api-chat-acceptance").runFixtureChatAcceptance =
  (...args) => require("./api-chat-acceptance").runFixtureChatAcceptance(...args);
