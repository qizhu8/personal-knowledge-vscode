import { startSharedManagedRelay } from "./shared-managed-relay.js";
import type { RelayScope } from "./shared-relay-rendezvous.js";

const { PKM_SHARED_ORIGIN: origin, PKM_SHARED_SERVICE_ID: serviceId, PKM_SHARED_TOKEN: token } = process.env;
delete process.env.PKM_SHARED_TOKEN;
if (!origin || !serviceId || !token) throw new Error(
  "Verified host relay launch required. PKM was started without its verified VS Code connection. " +
  "Recovery: In the VS Code window for this workspace, run \"PKM: Start PKM MCP\" from the Command Palette. " +
  "If PKM was just updated, run \"Developer: Reload Window\" first. After PKM starts successfully, reconnect this MCP server; " +
  "if the agent still uses the old connection definition, start a new agent session. " +
  "For a separately configured Copilot CLI, use \"PKM: Register Copilot CLI MCP (User)\" instead of launching this internal relay directly. " +
  "Then call check_version to verify the connection. If startup still fails, report the PKM diagnostic log and stop retrying. " +
  "Do not invent or copy private tokens, edit lock/owner files, or bypass verification.");
const filename = process.env.PKM_RELAY_RENDEZVOUS;
const scopeJson = process.env.PKM_RELAY_SCOPE;
delete process.env.PKM_RELAY_SCOPE;
if (Boolean(filename) !== Boolean(scopeJson)) throw new Error("Complete authorized MCP reconnect scope required.");
const scope: RelayScope | undefined = scopeJson ? JSON.parse(scopeJson) : undefined;
await startSharedManagedRelay({ origin, serviceId, token }, "pkm", filename && scope ? { filename, scope } : undefined);
