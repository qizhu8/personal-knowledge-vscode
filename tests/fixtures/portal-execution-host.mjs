import { createServer, connect } from "node:tls";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { once } from "node:events";

const modulePath = process.env.PKM_PORTAL_EXECUTION_MODULE;
const { PortalExecutionHost, PortalExecutionSelection, bindPortalExecutionTools } =
  await import(modulePath || "../../dist/portal-execution.js");
const { createPortalExecutionTlsTransport } =
  await import(modulePath || "../../dist/portal-execution-transport.js");
const { createChatTurnToolPort } = await import(modulePath || "../../dist/chat-turn-adapters.js");
const require = createRequire(import.meta.url);
const { createBuiltinTools } = require(process.env.PKM_PORTAL_BUILTIN_MODULE || "../../legacy/dist/chat/api-chat-tools.js");

let server, config, outgoing, selected, port, context, denied = false, fenced = false, disclose = true;
let executions = 0, permissions = 0, localCalls = 0;
let releaseObserved, observed, observedAbort, observedPublic, observedSettled;
let authorizationGate, releaseAuthorization, authorizationSignal;
const transports = new Set();
const database = new DatabaseSync(":memory:");
const owner = { actor: "controller-actor", turnId: "controller-turn" };
const signal = () => new AbortController().signal;
const makeTools = root => {
  const documents = [];
  const host = {
    Uri: { file: fsPath => ({ scheme: "file", fsPath }) },
    Range: class { constructor(start, end) { this.start = start; this.end = end; } },
    WorkspaceEdit: class { replace(uri, range, text) { this.edit = { uri, range, text }; } },
    workspace: {
      isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: root } }], textDocuments: documents,
      getConfiguration: () => ({ get: (_name, fallback) => fallback }),
      async openTextDocument(uri) {
        let document = documents.find(item => item.uri.fsPath === uri.fsPath);
        if (document) return document;
        let text = await readFile(uri.fsPath, "utf8");
        document = { uri, version: 1, isClosed: false, getText: () => text, positionAt: offset => offset,
          change(next) { text = next; this.version++; },
          async save() { await writeFile(uri.fsPath, text); return true; } };
        documents.push(document);
        return document;
      },
      async applyEdit({ edit }) {
        const document = documents.find(item => item.uri.fsPath === edit.uri.fsPath);
        const text = document.getText();
        document.change(text.slice(0, edit.range.start) + edit.text + text.slice(edit.range.end));
        return true;
      },
    },
  };
  const tools = createBuiltinTools(["read_file", "list_directory", "replace_text", "save_file", "run_process"],
    host, undefined, undefined, async () => { permissions++; return !denied; }, undefined, undefined, undefined, `chat-${config.id}`)
    .map(tool => ({ ...tool, execute: async (...args) => { executions++; return tool.execute(...args); } }));
  return [...tools, {
    name: "held_write", description: "Fixture-owned finite filesystem operation with an explicit release barrier.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { throw new Error("This producer requires actual-settlement custody."); },
    executeObserved() {
      executions++;
      const release = new Promise(resolve => { releaseObserved = resolve; });
      const result = (async () => {
        await writeFile(path.join(root, "observed-started.txt"), "started");
        await release;
        await writeFile(path.join(root, "observed-result.txt"), "actually-finished");
        return "actually-finished";
      })();
      return { result, settled: result.then(() => ({ outcome: "complete", evidence: ["Actual fixture write completed."] }),
        error => ({ outcome: "failed", evidence: [], reason: error.message })) };
    },
  }];
};
const call = (name, args, requestId = randomUUID()) => port.tools.execute({
  ...owner, call: { id: randomUUID(), name, arguments: args }, operationId: requestId,
  signal: signal(), onApproval() { throw new Error("Local approval must not authorize remote work"); },
});
const commands = {
  async boot(input) {
    config = input;
    const tls = { key: await readFile(input.key), cert: await readFile(input.cert), requestCert: true, rejectUnauthorized: false };
    server = createServer(tls, socket => {
      try {
        const transport = createPortalExecutionTlsTransport(socket, input.peer);
        transports.add(transport);
        new PortalExecutionHost({ transport,
          context: { backendId: input.id, machineId: `machine-${input.id}`, accountId: `account-${input.id}`,
            root: input.root, cwd: input.root, environmentId: `environment-${input.id}`, sessionId: `session-${input.id}`,
            authorityId: `authority-${input.id}`, authorityRevision: 1 },
          tools: makeTools(input.root), assertCurrent() { if (fenced) throw new Error("Owner changed"); },
          authorize: async (request, requestSignal) => {
            if (request.action === "execute" && authorizationGate) {
              authorizationSignal = requestSignal;
              await authorizationGate;
            }
            return !denied && request.peer.backendId === input.peer.backendId;
          },
        });
      } catch { socket.destroy(); }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return { port: server.address().port, pid: process.pid };
  },
  async select(input) {
    selected ??= new PortalExecutionSelection({ authorizeDisclosure: async () => disclose });
    selected.beginRemoteSelection();
    const socket = connect({ host: "127.0.0.1", port: input.port,
      key: await readFile(config.key), cert: await readFile(config.cert), rejectUnauthorized: false });
    await once(socket, "secureConnect");
    outgoing = createPortalExecutionTlsTransport(socket, input.wrongPin
      ? { ...config.peer, certificateSha256: "0".repeat(64) } : config.peer, input.timeoutMs);
    transports.add(outgoing);
    context = await selected.describe(outgoing, signal());
    await selected.select(outgoing, input.patch ? { ...context, ...input.patch } : context, owner, signal());
    port = createChatTurnToolPort({
      workspaceId: "local-workspace", selectedExecution: selected,
      storage: { read: work => work(database), transaction(work) {
        database.exec("BEGIN"); try { const result = work(database); database.exec("COMMIT"); return result; }
        catch (error) { database.exec("ROLLBACK"); throw error; }
      } },
      gateway() { localCalls++; throw new Error("Local gateway must not be used"); },
      reviewer() { localCalls++; throw new Error("Local reviewer must not be used"); },
    });
    return context;
  },
  async catalog() { return port.modelTools(owner.actor, owner.turnId); },
  async execute({ name, arguments: args, requestId }) { return call(name, args, requestId); },
  async observedStart({ developmentTask, requestId, name = "held_write" }) {
    observedAbort = new AbortController(); observedSettled = false;
    observed = selected.executeToolObserved(name, {}, observedAbort.signal, developmentTask, requestId);
    observedPublic = observed.result.then(receipt => ({ receipt }),
      error => ({ code: error.code, effect: error.effect, message: error.message }));
    void observed.settled.then(() => { observedSettled = true; });
    return { started: true };
  },
  async observedCancel() { observedAbort.abort(); },
  async observedPublic() { return observedPublic; },
  async observedSettlement() { return observed.settled; },
  async observedRelease() { releaseObserved(); },
  async holdAuthorization() {
    authorizationGate = new Promise(resolve => { releaseAuthorization = resolve; });
  },
  async releaseAuthorization() { releaseAuthorization(); },
  async wrapped({ name, arguments: args }) {
    const tools = bindPortalExecutionTools([{ name, async readVersion() { localCalls++; return "local"; },
      async execute() { localCalls++; return "LOCAL"; } }], selected);
    await tools[0].readVersion(args, signal());
    return tools[0].execute(args, signal());
  },
  async wrongOwner() { return port.modelTools("wrong-owner", owner.turnId); },
  async disclosure({ allowed }) { disclose = allowed; },
  async deny({ value }) { denied = value; },
  async fence() { fenced = true; },
  async disconnect() { for (const transport of transports) transport.close(); },
  async local() { selected.useLocal(); },
  async counts() { return { executions, permissions, localCalls, activity: selected?.activity(), observedSettled,
    authorizationEntered: !!authorizationSignal, authorizationCancelled: authorizationSignal?.aborted }; },
  async close() {
    releaseObserved?.();
    releaseAuthorization?.();
    for (const transport of transports) transport.close();
    await new Promise(resolve => server.close(resolve)); database.close();
    setImmediate(() => process.disconnect());
  },
};
process.on("message", async ({ id, method, input }) => {
  try { process.send({ id, result: await commands[method](input || {}) }); }
  catch (error) { process.send({ id, error: { code: error.code || "FAILED", effect: error.effect, message: error.message } }); }
});
