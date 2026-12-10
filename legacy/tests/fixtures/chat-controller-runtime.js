const path = require("node:path");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../../dist");

/** Explicit test ports; native access is confined to the supplied synthetic host. */
function chatControllerRuntime(host = {}, overrides = {}) {
  const unavailable = capability => { throw new Error(`Unbound fixture capability: ${capability}`); };
  return {
    knowledgeRoot: () => path.resolve(__dirname, ".unused-chat-root"),
    configuration: () => host.workspace?.getConfiguration("personalKnowledge")
      || { get: (_key, fallback) => fallback, update: async () => {} },
    workspaceFolders: () => host.workspace?.workspaceFolders || [],
    isTrusted: () => host.workspace?.isTrusted !== false,
    get language() { return host.env?.language || "en"; },
    get version() { return host.version || "synthetic-native-fixture"; },
    dialogs: host.window || {},
    render: (...args) => require(path.join(dist, "chat/api-chat-shell")).renderApiChat(...args),
    builtinTools: (enabled, _host, ...args) =>
      require(path.join(dist, "chat/api-chat-tools")).createBuiltinTools(enabled, host, ...args),
    nativeMcp: true,
    nativeToolsAvailable: true,
    focusChat: () => host.commands?.executeCommand?.("personalKnowledge.apiChat.focus"),
    actionRequest: () => unavailable("Actions"),
    memoryPython: () => ({ path: "", valid: false, error: "No Memory Python runtime configured in this fixture." }),
    native: capability => {
      if (!Object.keys(host).length) return unavailable(capability);
      return host;
    },
    ...overrides,
  };
}

function bindChatControllerRuntime(Controller, host, overrides = {}) {
  return class extends Controller {
    constructor(context, retrieval, prepareMcp, selectGateway, runtime = chatControllerRuntime(host, overrides)) {
      super(context, retrieval, prepareMcp, selectGateway, runtime);
    }
  };
}

module.exports = { chatControllerRuntime, bindChatControllerRuntime };
