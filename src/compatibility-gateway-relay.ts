import { startSharedManagedRelay } from "./shared-managed-relay.js";
import type { RelayScope } from "./shared-relay-rendezvous.js";

const { PKM_SHARED_ORIGIN: origin, PKM_SHARED_SERVICE_ID: serviceId, PKM_SHARED_TOKEN: token } = process.env;
delete process.env.PKM_SHARED_TOKEN;
if (!origin || !serviceId || !token) throw new Error("Verified host relay launch required.");
const filename = process.env.PKM_RELAY_RENDEZVOUS;
const scopeJson = process.env.PKM_RELAY_SCOPE;
delete process.env.PKM_RELAY_SCOPE;
if (Boolean(filename) !== Boolean(scopeJson)) throw new Error("Complete authorized MCP reconnect scope required.");
const scope: RelayScope | undefined = scopeJson ? JSON.parse(scopeJson) : undefined;
await startSharedManagedRelay({ origin, serviceId, token }, "pkm", filename && scope ? { filename, scope } : undefined);
