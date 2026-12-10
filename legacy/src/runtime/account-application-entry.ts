import * as fs from "node:fs";
import * as path from "node:path";
import { installAccountApplicationPayloadGuard, readAccountApplicationPayload } from "./account-application-payload";
import { readAccountApplicationJson, type AccountApplicationBinding } from "./account-application-state";

if (require.main === module) {
  if (process.argv.length !== 5 || process.argv[2] !== "--account-application" || !process.send)
    throw new Error("Private account application bootstrap required.");
  const directory = process.argv[3], extensionPath = process.argv[4];
  if ([directory, extensionPath].some(value => !path.isAbsolute(value) || fs.realpathSync(value) !== value))
    throw new Error("Canonical account application bootstrap paths required.");
  const send = (message: unknown) => { if (process.connected) process.send!(message); };
  send({ type: "account-backend-client-lifecycle/v1" });
  const binding = readAccountApplicationJson<AccountApplicationBinding>(path.join(directory, "binding.json"));
  const reviewedPayload = readAccountApplicationPayload(directory, binding.payloadBuild || "", extensionPath);
  const payload = installAccountApplicationPayloadGuard(reviewedPayload);
  const { startAccountApplicationHost } = require(path.join(reviewedPayload.sourceRoot, "dist/runtime/account-application-host")) as typeof import("./account-application-host");
  const { controlAccountDevelopmentTask } = require(path.join(reviewedPayload.sourceRoot, "dist/runtime/account-development-task-control")) as typeof import("./account-development-task-control");
  let startupStage: import("./account-application-host").AccountApplicationStartupStage = "binding";
  const starting = startAccountApplicationHost(directory, reviewedPayload.sourceRoot, send, payload, {
    startupStage: stage => { startupStage = stage; },
  });
  process.on("message", raw => {
    if (!raw || typeof raw !== "object") return;
    const message = raw as Record<string, any>;
    if (message.type === "account-backend-client-detached" && !message.accountBackendClientId) {
      void starting.then(host => { host.detachCredentialClient(message.clientId); host.detachNativeClient(message.clientId); }, () => {});
      return;
    }
    if (typeof message.id !== "string" || message.id.length > 128) return;
    void (async () => {
      try {
        const host = await starting;
        const value = message.command === "status" ? host.status()
          : message.command === "public-mcp-definition" ? await host.publicMcpDefinition()
          : message.command === "github-sync-source" ? host.attachGitHubSyncStatus(message.accountBackendClientId, message.directory)
          : message.command === "credential-attach" ? host.attachCredentials(message.bridgeId, message.initial, message.accountBackendClientId)
          : message.command === "credential-detach" ? host.detachCredentials(message.bridgeId, message.accountBackendClientId)
          : message.command === "credential-result" ? host.credentialResult({ bridgeId: message.bridgeId,
            id: message.requestId, ok: message.ok === true, clientId: message.accountBackendClientId })
          : message.command === "chat" ? await host.control(message.operation, message.arguments || {})
          : message.command === "portal" ? await host.portal(message.operation, message.arguments || {})
          : message.command === "knowledge" ? await host.knowledge(message.operation, message.arguments || {})
          : message.command === "system" ? await host.system(message.operation, message.arguments || {})
          : message.command === "development-task" ? await controlAccountDevelopmentTask(host, message.request)
          : message.command === "native-surface" ? await host.nativeSurface(message.accountBackendClientId, message.operation, message.arguments || {})
          : message.command === "native-capability" ? await host.nativeCapability(message.accountBackendClientId, message.operation, message.arguments || {})
          : message.command === "close" ? await host.close()
          : (() => { throw new Error("Unsupported account application command."); })();
        send({ type: "account-application-result", id: message.id, value });
        if (message.command === "close") process.disconnect!();
      } catch (error) {
        send({ type: "account-application-result", id: message.id,
          error: error instanceof Error ? error.message : "Account application request failed." });
      }
    })();
  });
  void starting.then(() => send({ type: "account-application-ready" }), error => {
    const code = error && typeof error === "object" && ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "ELOOP", "EBUSY", "ESTALE", "EINVAL", "ENOSPC"]
      .includes(error.code) ? error.code : "INVARIANT";
    const known = new Map([
      ["Historical business lifecycle receipts remain unresolved; no owner was adopted or cleared.", "UNRESOLVED_BUSINESS_RECEIPTS"],
      ["Chat runtime plugin must contain only owner-controlled regular artifacts.", "UNSAFE_CHAT_RUNTIME_ARTIFACT"],
      ["Account Browser endpoint does not match the reviewed Root and session. No endpoint was changed.", "STALE_BROWSER_ENDPOINT"],
      ["Chat runtime publication is uncertain; explicit reconciliation is required.", "UNRESOLVED_RUNTIME_PUBLICATION"],
      ["Original compatibility custody requires explicit recovery; no adapter was started.", "UNRESOLVED_MCP_CUSTODY"],
    ]);
    const invariant = error instanceof Error ? known.get(error.message) ?? code : code;
    console.error("PKM_ACCOUNT_APPLICATION_START_FAILED", startupStage, invariant);
    process.exitCode = 1;
    if (process.connected) process.disconnect!();
  });
}
