import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as tls from "node:tls";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { inspectAccountBackend } from "./account-backend";
import { readAccountApplicationJson, writeAccountApplicationJson } from "./account-application-state";
import { privateServiceFile } from "./service-private-state";
import { createPortalNodeTools, portalNodeToolNames } from "./portal-node-tools";
import type { ChatControllerRuntime, ChatDevelopmentTaskToolObserver } from "../chat/chat-controller-runtime";
import type { ApiChatTool } from "../chat/api-chat-client";
import type { DevelopmentTaskBinding, DevelopmentTaskExecutionGate } from "../chat/development-task-contract";
import type { DevelopmentTaskSettlement } from "../chat/development-task-harness";

type Json = Record<string, any>;
interface Peer {
  id: string; label: string; host: string; port: number;
  backendId: string; accountId: string; certificateSha256: string;
}
interface Authority {
  id: string; revision: number; backendId: string; accountId: string;
  cwd: string; cwdIdentity: string; tools: string[]; programs: string[]; programIdentities: Record<string, string>;
  peers: string[]; local: boolean; expiresAt: number;
}
interface State {
  schema: "pkm.account-portal/v1";
  tls?: { key: string; cert: string; host: string; port: number; certificateSha256: string };
  authority?: Authority;
  peers: Peer[];
  selections: Record<string, { targetId: string; context?: Json; tools: string[] }>;
}
type PortalTaskAttribution = DevelopmentTaskBinding & { sourceRoot: string; executionContextDigest: string };
interface PortalTaskClaim {
  schema: "pkm.portal.task-claim/v1";
  requestId: string;
  peer: Pick<Peer, "backendId" | "accountId">;
  developmentTask: PortalTaskAttribution;
  inputDigest: string;
  state: "admitted" | DevelopmentTaskSettlement["outcome"];
  receiptDigest?: string;
}
interface ActualPortalReceipt {
  requestId: string;
  context: Record<string, unknown>;
  owner: { actor: string; turnId: string };
  name: string;
  argumentsDigest: string;
  developmentTask: PortalTaskAttribution;
  settlement: DevelopmentTaskSettlement;
  content?: string;
}
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const fileIdentity = (file: string) => {
  const stat = fs.lstatSync(file, { bigint: true });
  return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
};
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const realDirectory = (value: unknown) => {
  if (typeof value !== "string" || !path.isAbsolute(value) || fs.realpathSync(value) !== value
    || !fs.statSync(value).isDirectory()) throw new Error("An existing canonical directory is required.");
  return value;
};
const safeTools = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.length || value.some(name => !(portalNodeToolNames as readonly string[]).includes(name))
    || new Set(value).size !== value.length) throw new Error("Review an explicit supported file/process tool allowlist. Debugging is not supported by this backend.");
  return value;
};
const readOr = <T>(filename: string, fallback: T): T => {
  try { return readAccountApplicationJson<T>(filename); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return fallback; }
};

/** Account-owned service. Nothing is enabled by Root custody, pairing, restart or a model argument. */
export async function createAccountPortalExecution(options: {
  directory: string; extensionPath: string; root: string; workspacePaths: readonly string[]; sessionId: string;
  assertCurrent(): void;
  observeWriter<T>(work: () => Promise<T>): Promise<T>;
  taskTree?(): DevelopmentTaskExecutionGate | undefined;
}) {
  const filename = path.join(options.directory, "portal-execution.json");
  let state = readOr<State>(filename, { schema: "pkm.account-portal/v1", peers: [], selections: {} });
  if (state.schema !== "pkm.account-portal/v1" || !Array.isArray(state.peers) || state.peers.length > 64
    || !state.selections || typeof state.selections !== "object") throw new Error("Invalid private Portal configuration.");
  const runtimePath = path.join(options.extensionPath, "dist", "portal-execution-runtime.cjs");
  let runtime: any;
  const load = () => runtime ??= require(runtimePath);
  const environment = Object.freeze(Object.fromEntries(["PATH", "Path", "HOME", "USERPROFILE", "SystemRoot", "LANG", "LC_ALL"]
    .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])));
  const environmentId = hash(JSON.stringify(environment));
  const accountId = hash(JSON.stringify({ uid: process.getuid?.(), username: os.userInfo().username, home: os.homedir() }));
  let backendId: string | undefined, server: tls.Server | undefined, closed = false, receiving = 0;
  const sockets = new Set<any>(), selections = new Map<string, any>();
  const pending = new Map<string, { transport: any; context: Json; targetId: string }>();
  const claimsPath = path.join(options.directory, "portal-execution-claims.json");
  let claims = readOr<Record<string, string | PortalTaskClaim>>(claimsPath, {});
  const validClaim = (key: string, value: unknown): boolean => {
    if (typeof value === "string") return /^[a-f0-9]{64}$/.test(value);
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const claim = value as Partial<PortalTaskClaim>;
    const fields = ["schema", "requestId", "peer", "developmentTask", "inputDigest", "state", "receiptDigest"];
    const peer = claim.peer;
    return Object.keys(claim).every(field => fields.includes(field))
      && claim.schema === "pkm.portal.task-claim/v1"
      && typeof claim.requestId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(claim.requestId)
      && !!peer && typeof peer === "object" && !Array.isArray(peer)
      && Object.keys(peer).length === 2 && Object.keys(peer).every(field => ["backendId", "accountId"].includes(field))
      && [peer.backendId, peer.accountId].every(value => typeof value === "string" && value.length > 0 && value.length <= 4096)
      && key === hash(JSON.stringify([peer.backendId, peer.accountId, claim.requestId]))
      && load().portalDevelopmentTask.safeParse(claim.developmentTask).success
      && typeof claim.inputDigest === "string" && /^[a-f0-9]{64}$/.test(claim.inputDigest)
      && typeof claim.state === "string" && ["admitted", "complete", "failed", "cancelled", "unknown"].includes(claim.state)
      && (claim.state === "admitted" ? claim.receiptDigest === undefined
        : typeof claim.receiptDigest === "string" && /^[a-f0-9]{64}$/.test(claim.receiptDigest));
  };
  if (!claims || typeof claims !== "object" || Array.isArray(claims)
    || Object.entries(claims).some(([key, claim]) => !/^[a-f0-9]{64}$/.test(key)
      || !validClaim(key, claim)))
    throw new Error("Invalid private Portal execution claim journal; no execution was recovered.");
  const unsettledClaims = () => Object.values(claims).filter(claim =>
    typeof claim !== "string" && ["admitted", "unknown"].includes(claim.state)).length;
  const saveClaims = (next: typeof claims) => {
    options.assertCurrent();
    if (Buffer.byteLength(JSON.stringify(next)) > 1024 * 1024)
      throw new Error("Portal execution claim journal capacity reached; no request was admitted.");
    writeAccountApplicationJson(claimsPath, next);
    claims = next;
  };
  const toolCustody = new AsyncLocalStorage<{ chatId: string; observer: ChatDevelopmentTaskToolObserver } | undefined>();
  const initialBuiltinTools = ["session_info", ...(state.authority?.tools || [])];
  const check = () => {
    if (closed) throw new Error("Portal execution service is closed.");
    options.assertCurrent();
    const disk = readOr<State>(filename, { schema: "pkm.account-portal/v1", peers: [], selections: {} });
    if (!equal(disk.authority, state.authority) || !equal(disk.tls, state.tls))
      throw new Error("Portal authority changed outside its reviewed owner; no operation was retargeted.");
  };
  const save = () => { options.assertCurrent(); writeAccountApplicationJson(filename, state); };
  const identity = async () => {
    check();
    const backend = await inspectAccountBackend();
    if (!backend || !backend.roots.some(record => record.root === options.root && record.subsystem === "application-host"
      && record.state === "running" && record.pid === process.pid))
      throw new Error("The live account coordinator has not attested this application Host/Root/process.");
    if (backendId && backendId !== backend.id) throw new Error("Account backend identity changed; review Portal authority again.");
    backendId = backend.id;
    return { backendId: backend.id, accountId };
  };
  const authority = () => {
    check();
    const grant = state.authority;
    if (!grant || grant.backendId !== backendId || grant.accountId !== accountId || grant.expiresAt <= Date.now())
      throw new Error("A current independently reviewed Portal authority is required.");
    realDirectory(grant.cwd);
    if (fileIdentity(grant.cwd) !== grant.cwdIdentity
      || grant.programs.some(program => fileIdentity(program) !== grant.programIdentities[program]))
      throw new Error("The reviewed execution directory/program identity changed.");
    return grant;
  };
  const credentials = () => {
    const configured = state.tls;
    if (!configured) throw new Error("Review local TLS credentials before using Portal execution.");
    privateServiceFile(configured.key);
    const cert = fs.readFileSync(configured.cert), key = fs.readFileSync(configured.key);
    if (hash(new X509Certificate(cert).raw) !== configured.certificateSha256)
      throw new Error("The reviewed Portal certificate changed.");
    return { cert, key };
  };
  const selection = (chatId: string) => {
    if (!/^[a-f0-9-]{36}$/.test(chatId)) throw new Error("An exact existing Chat identity is required.");
    let value = selections.get(chatId);
    if (!value) {
      value = new (load().PortalExecutionSelection)({
        authorizeDisclosure: async (request: Json, signal: AbortSignal) => {
          check(); await identity();
          const saved = state.selections[chatId];
          return !signal.aborted && !!saved?.context && saved.targetId !== "local" && saved.tools.includes(request.name)
            && equal(saved.context, request.context);
        },
      });
      if (state.selections[chatId]?.targetId && state.selections[chatId].targetId !== "local") value.beginRemoteSelection();
      selections.set(chatId, value);
    }
    return value;
  };
  const nodeTools = (authorize: (name: string, args: Json, signal: AbortSignal) => Promise<boolean>) => createPortalNodeTools({
    assertCurrent: () => { check(); if (!state.authority) throw new Error("Portal execution authority is absent."); if (backendId) authority(); },
    scope: () => ({ cwd: authority().cwd, programs: authority().programs, environment }),
    authorize: async (name, args, signal) => { await identity(); authority(); return authorize(name, args, signal); },
  });
  const stopTransports = () => {
    for (const transport of sockets) transport.close();
    sockets.clear();
    pending.clear();
  };
  const start = async () => {
    await identity(); authority();
    if (server) return;
    const configured = state.tls!;
    const next = tls.createServer({ ...credentials(), requestCert: true, rejectUnauthorized: false, minVersion: "TLSv1.2" }, socket => {
      try {
        const peerCertificate = socket.getPeerCertificate();
        const fingerprint = peerCertificate.raw && hash(peerCertificate.raw);
        const peer = state.peers.find(item => item.certificateSha256 === fingerprint);
        const grant = authority();
        if (!peer || !grant.peers.includes(peer.id)) throw new Error("Peer is not explicitly authorized.");
        const transport = load().createPortalExecutionTlsTransport(socket, peer);
        sockets.add(transport);
        const tools = nodeTools(async name => authority().tools.includes(name)).filter(tool => grant.tools.includes(tool.name))
          .map(tool => ({ ...tool, execute: (args: Json, signal: AbortSignal) => {
            authority(); receiving++;
            return options.observeWriter(async () => { authority(); return tool.execute(args, signal); })
              .finally(() => { receiving--; });
          }, executeObserved: (args: Json, signal: AbortSignal) => {
            authority(); receiving++;
            let resolveResult!: (value: string) => void, rejectResult!: (error: unknown) => void;
            let resolveSettlement!: (value: DevelopmentTaskSettlement) => void;
            const result = new Promise<string>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
            const settled = new Promise<DevelopmentTaskSettlement>(resolve => { resolveSettlement = resolve; });
            let started = false, actual: DevelopmentTaskSettlement | undefined;
            void options.observeWriter(async () => {
              authority();
              started = true;
              const execution = tool.executeObserved(args, signal);
              const observedResult = execution.result.then(resolveResult, rejectResult);
              actual = await execution.settled;
              if (actual.outcome === "unknown") throw new Error(actual.reason || "Actual Portal effects are unconfirmed.");
              await observedResult;
              authority();
            }).then(() => {
              if (!actual) throw new Error("The Portal producer did not publish actual settlement.");
              receiving--; resolveSettlement(actual);
            }).catch(error => {
              rejectResult(error);
              if (!started) receiving--;
              resolveSettlement({ outcome: started ? "unknown" : "failed", evidence: [],
                reason: error instanceof Error ? error.message : String(error) });
            });
            return { result, settled };
          } }));
        const revision = grant.revision;
        new (load().PortalExecutionHost)({
          transport, context: { backendId, accountId, machineId: os.hostname(), root: options.root, cwd: grant.cwd,
            environmentId, sessionId: options.sessionId, authorityId: grant.id, authorityRevision: revision },
          tools,
          assertCurrent: () => {
            if (authority().revision !== revision || authority().id !== grant.id) throw new Error("Portal receiver authority revoked.");
          },
          authorize: async (request: {
            action: string; name?: string; requestId?: string; context: unknown; owner: unknown;
            arguments?: Record<string, unknown>; developmentTask?: PortalTaskAttribution;
          }, signal: AbortSignal) => {
            await identity();
            const current = authority();
            if (signal.aborted || current.revision !== revision || !current.peers.includes(peer.id)) return false;
            if (request.action === "select") return true;
            if (typeof request.name !== "string" || !current.tools.includes(request.name)
              || typeof request.requestId !== "string" || options.taskTree?.() && !request.developmentTask) return false;
            const key = hash(JSON.stringify([peer.backendId, peer.accountId, request.requestId]));
            if (claims[key] || Object.keys(claims).length >= 10000) return false;
            const claim: string | PortalTaskClaim = request.developmentTask ? {
              schema: "pkm.portal.task-claim/v1", requestId: request.requestId,
              peer: { backendId: peer.backendId, accountId: peer.accountId }, developmentTask: request.developmentTask,
              inputDigest: hash(JSON.stringify([request.context, request.owner, request.name,
                hash(JSON.stringify(request.arguments)), request.developmentTask])),
              state: "admitted",
            } : hash(JSON.stringify(request.context));
            saveClaims({ ...claims, [key]: claim });
            return true;
          },
          recordActualSettlement: (receipt: ActualPortalReceipt) => {
            const key = hash(JSON.stringify([peer.backendId, peer.accountId, receipt.requestId])), claim = claims[key];
            if (!claim || typeof claim === "string" || claim.state !== "admitted"
              || !equal(claim.developmentTask, receipt.developmentTask)
              || claim.inputDigest !== hash(JSON.stringify([receipt.context, receipt.owner, receipt.name,
                receipt.argumentsDigest, receipt.developmentTask])))
              throw new Error("The Portal actual receipt has no exact private admitted claim.");
            saveClaims({ ...claims, [key]: { ...claim, state: receipt.settlement.outcome,
              receiptDigest: hash(JSON.stringify(receipt)) } });
          },
        });
      } catch { socket.destroy(); }
    });
    await new Promise<void>((resolve, reject) => {
      next.once("error", reject);
      next.listen(configured.port, configured.host, () => { next.off("error", reject); resolve(); });
    });
    next.on("error", () => { stopTransports(); });
    server = next;
  };
  const connectTarget = async (peer: Peer) => {
    check(); await identity();
    const socket = tls.connect({ ...credentials(), host: peer.host, port: peer.port, rejectUnauthorized: false, minVersion: "TLSv1.2" });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.destroy(); reject(new Error("Portal connection timed out; no local fallback.")); }, 5000);
      socket.once("error", error => { clearTimeout(timer); reject(error); });
      socket.once("secureConnect", () => { clearTimeout(timer); resolve(); });
    });
    const transport = load().createPortalExecutionTlsTransport(socket, peer);
    sockets.add(transport);
    return transport;
  };
  const builtinTools: ChatControllerRuntime["builtinTools"] = (enabled, _host, _approval, _edit, requestApproval,
    _roots, _evidence, _question, chatId) => {
    check();
    if (!state.authority && !Object.values(state.selections).some(item => item.targetId !== "local")) return [];
    const remote = !!chatId && selection(chatId).remote;
    const targetTools = remote && chatId ? state.selections[chatId]?.tools || [] : [];
    const nodes = nodeTools(async (name, args, signal) => {
      await identity();
      const grant = authority();
      if (!grant.local || !grant.tools.includes(name)) return false;
      if (["read_file", "list_directory"].includes(name)) return true;
      return requestApproval ? await requestApproval(name, `Allow ${name} on this account backend?`,
        JSON.stringify(args), signal, name === "run_process" ? "outside-workspace" : "workspace") : false;
    }).filter(tool => remote ? targetTools.includes(tool.name) : enabled.includes(tool.name));
    let tools: ApiChatTool[] = nodes.map(tool => {
      const { executeObserved, ...leaf } = tool;
      const selected = chatId ? selection(chatId) : undefined;
      const bound: ApiChatTool = selected ? load().bindPortalExecutionTools([leaf], selected)[0] : leaf;
      return { ...bound, execute: async (args, signal) => {
        const custody = toolCustody.getStore(), gate = options.taskTree?.();
        if (gate) {
          if (!chatId || custody?.chatId !== chatId)
            throw new Error("Development task Portal execution requires its private guarded-tool custody observer.");
          gate.assertChatExecution(chatId);
        }
        if (!custody) return bound.execute(args, signal);
        if (custody.chatId !== chatId) throw new Error("Portal tool custody belongs to a different Chat.");
        return custody.observer.observe(tool.name, args, scope => {
          scope.assertCurrent();
          if (!selected?.remote) return executeObserved(args, signal);
          const execution = selected.executeToolObserved(tool.name, args, signal, {
            sourceRoot: options.root, ...scope.binding, executionContextDigest: scope.identity.executionContextDigest,
          });
          return {
            result: execution.result.then((receipt: ActualPortalReceipt) => {
              if (receipt.settlement.outcome !== "complete" || typeof receipt.content !== "string")
                throw new Error(receipt.settlement.reason || `Remote ${tool.name} ${receipt.settlement.outcome}.`);
              return JSON.stringify(receipt);
            }),
            settled: execution.settled.then((value:
              { status: "complete"; receipt: ActualPortalReceipt } | { status: "failed" | "unknown"; reason: string }
            ): DevelopmentTaskSettlement => value.status === "complete" ? {
                ...value.receipt.settlement,
                evidence: [`Authenticated Portal actual receipt sha256:${hash(JSON.stringify(value.receipt))}`],
              } : { outcome: value.status, evidence: [], reason: value.reason }),
          };
        });
      } };
    });
    if (chatId) {
      for (const tool of tools) if (selection(chatId).remote && !["read_file", "list_directory"].includes(tool.name)) {
        const execute = tool.execute;
        tool.execute = async (args, signal) => {
          if (!requestApproval || !await requestApproval(tool.name, `Allow ${tool.name} on this Chat's selected backend?`,
            JSON.stringify(args), signal, tool.name === "run_process" ? "outside-workspace" : "workspace"))
            throw new Error("Chat permission denied; receiver permission cannot override it.");
          return execute(args, signal);
        };
      }
    }
    return tools;
  };
  const status = () => ({ configured: !!state.tls, listening: !!server, isBusy: receiving > 0 || unsettledClaims() > 0,
    unresolvedTaskClaims: unsettledClaims(),
    debugger: "unsupported-no-native-debug-adapter", peers: state.peers, selections: state.selections,
    authority: state.authority ? { ...state.authority, environmentId } : null,
    initialBuiltinTools: state.authority ? state.authority.tools : ["session_info"] });
  return {
    initialBuiltinTools,
    get isBusy() { return receiving > 0 || unsettledClaims() > 0 || [...selections.values()].some(value => value.activity() > 0); },
    builtinTools,
    remoteExecutionSelected(chatId: string) { check(); return selection(chatId).remote; },
    executionTargetIdentity(chatId: string) {
      check();
      return hash(JSON.stringify({ remote: selection(chatId).remote, selection: state.selections[chatId] || { targetId: "local" } }));
    },
    bindExecutionTools(chatId: string, tools: ApiChatTool[], observer?: ChatDevelopmentTaskToolObserver) {
      check();
      if (!state.authority && !state.selections[chatId]) return tools;
      const selected = selection(chatId);
      const sessionInfo = tools.find(tool => tool.name === "session_info");
      // Ordinary leaves were routed in builtinTools, before the controller added
      // Plan/activity/permission guards. Never replace those guard envelopes here.
      const checkSelection = selected.fence();
      const localControls = new Set(["ask_user", "report_work", "record_harness", "finish_debug", "get_plan", "submit_plan"]);
      const remoteTools = new Set(state.selections[chatId]?.tools || []);
      const bound = tools.filter(tool => tool.name !== "session_info" && (!selected.remote
        || localControls.has(tool.name)
        || remoteTools.has(tool.name) && (portalNodeToolNames as readonly string[]).includes(tool.name)))
        .map(tool => ({
          ...tool, execute: async (args: Json, signal: AbortSignal) => {
            checkSelection();
            return toolCustody.run(observer ? { chatId, observer } : undefined, () => tool.execute(args, signal));
          },
        }));
      if (selected.remote) for (const tool of bound) {
        tool.description += `\nSelected execution context (overrides controller-local execution metadata): ${
          JSON.stringify(state.selections[chatId]?.context || { state: "unavailable", targetId: state.selections[chatId]?.targetId })}.`
          + " Use session_info for the bound backend/account/Root/cwd/environment/session/authority receipt; never substitute this controller's local host.";
      }
      return [...bound, { name: "session_info", description: "Exact selected execution target identity. This is not local-host identity when a Portal target is selected.",
        parameters: sessionInfo?.parameters || { type: "object", properties: {}, additionalProperties: false }, execution: "parallel-read" as const,
        execute: async (args: Json, signal: AbortSignal) => {
          check(); checkSelection();
          const taskInfo = sessionInfo ? JSON.parse(await sessionInfo.execute(args, signal)) : {};
          const saved = state.selections[chatId];
          if (selected.remote) {
            if (!saved?.context) throw new Error("Selected Portal target is unavailable; local context is not substituted.");
            await selected.contextReceipt();
            const { extensionHost, ...task } = taskInfo;
            return JSON.stringify({ ...task, schema: "pkm.portal.session-info/v1", executionContext: saved.context,
              controllerHost: extensionHost, debugger: "unsupported-no-native-debug-adapter" });
          }
          return JSON.stringify({ ...taskInfo, schema: "pkm.portal.session-info/v1", executionContext: { backendId, accountId,
            machineId: os.hostname(), root: options.root, cwd: state.authority?.cwd || null,
            environmentId, sessionId: options.sessionId, authorityId: state.authority?.id || null,
            authorityRevision: state.authority?.revision || null }, debugger: "unsupported-no-native-debug-adapter" });
        } }];
    },
    status,
    async control(operation: string, args: Json = {}): Promise<any> {
      check();
      if (operation === "status") return status();
      if (operation === "inspect-target") {
        const chatId = String(args.chatId || ""), peer = state.peers.find(item => item.id === args.targetId);
        if (!peer) throw new Error("Choose an explicitly paired backend identity.");
        const selected = selection(chatId);
        selected.beginRemoteSelection();
        state.selections[chatId] = { targetId: peer.id, tools: [] }; save();
        pending.get(chatId)?.transport.close(); pending.delete(chatId);
        const transport = await connectTarget(peer);
        const context = await selected.describe(transport, new AbortController().signal);
        pending.set(chatId, { transport, context, targetId: peer.id });
        return { context, debugger: "unsupported-no-native-debug-adapter" };
      }
      if (args.reviewed !== true) throw new Error("Explicit native review is required; models cannot grant Portal authority.");
      if (operation === "configure") {
        const local = await identity(), cwd = realDirectory(args.cwd), tools = safeTools(args.tools);
        if (![options.root, ...options.workspacePaths].includes(cwd)) throw new Error("Review one of this Host's explicit existing Root/workspace directories.");
        privateServiceFile(args.key);
        const certificate = new X509Certificate(fs.readFileSync(args.cert));
        if (typeof args.host !== "string" || !args.host || /[\s/?#@]/.test(args.host) || !Number.isSafeInteger(args.port)
          || args.port < 1 || args.port > 65535) throw new Error("An explicit TLS listen address and port are required.");
        if (!Array.isArray(args.programs) || args.programs.length > 16 || args.programs.some((program: unknown) =>
          typeof program !== "string" || !path.isAbsolute(program) || fs.realpathSync(program) !== program || !fs.statSync(program).isFile()))
          throw new Error("Review exact existing absolute native executable paths.");
        if (!Array.isArray(args.peers) || args.peers.some((id: unknown) => !state.peers.some(peer => peer.id === id)))
          throw new Error("Review exact paired peer identities independently of local permission.");
        if (receiving || unsettledClaims()) throw new Error("Drain active or uncertain incoming execution before replacing authority.");
        stopTransports(); if (server) { await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; }
        state.tls = { key: fs.realpathSync(args.key), cert: fs.realpathSync(args.cert), host: args.host, port: args.port,
          certificateSha256: hash(certificate.raw) };
        state.authority = { ...local, id: randomUUID(), revision: (state.authority?.revision || 0) + 1,
          cwd, cwdIdentity: fileIdentity(cwd), tools, programs: args.programs,
          programIdentities: Object.fromEntries(args.programs.map((program: string) => [program, fileIdentity(program)])),
          peers: args.peers, local: args.local === true, expiresAt: Date.now() + 8 * 3600000 };
        initialBuiltinTools.splice(0, initialBuiltinTools.length, "session_info", ...tools);
        save(); await start();
        return { schema: "pkm.portal.endpoint/v1", ...local, certificateSha256: state.tls.certificateSha256,
          host: args.advertisedHost || args.host, port: args.port, label: `${os.hostname()} / ${os.userInfo().username}` };
      }
      if (operation === "pair") {
        const peer = args.endpoint;
        if (peer?.schema !== "pkm.portal.endpoint/v1" || Object.keys(peer).some(key =>
          !["schema", "backendId", "accountId", "host", "label", "port", "certificateSha256"].includes(key))
          || !["backendId", "accountId", "host", "label"].every(key =>
          typeof peer[key] === "string" && peer[key].length > 0 && peer[key].length <= 4096)
          || !/^[a-f0-9]{64}$/.test(peer.certificateSha256) || !Number.isSafeInteger(peer.port) || peer.port < 1 || peer.port > 65535
          || /[\s/?#@]/.test(peer.host)) throw new Error("Import a complete receiver-generated public identity, not guessed metadata or a credential.");
        const id = hash(JSON.stringify([peer.backendId, peer.accountId, peer.certificateSha256]));
        if (!state.peers.some(item => item.id === id)) {
          if (state.peers.length >= 64) throw new Error("Portal endpoint budget reached.");
          const { backendId: remoteBackend, accountId: remoteAccount, host, port, label, certificateSha256 } = peer;
          state.peers.push({ id, backendId: remoteBackend, accountId: remoteAccount, host, port, label, certificateSha256 }); save();
        }
        return { id };
      }
      if (operation === "select-target") {
        const chatId = String(args.chatId || ""), candidate = pending.get(chatId), tools = safeTools(args.tools);
        if (!candidate || !equal(candidate.context, args.context)) throw new Error("Inspect and review the exact current receiver context first.");
        await selection(chatId).select(candidate.transport, candidate.context, { actor: `account:${accountId}`, turnId: chatId },
          new AbortController().signal);
        const catalog = await selection(chatId).modelTools(`account:${accountId}`, chatId);
        if (tools.some(name => !catalog.some((tool: ApiChatTool) => tool.name === name)))
          throw new Error("The receiver did not advertise every reviewed tool; no local substitute is allowed.");
        state.selections[chatId] = { targetId: candidate.targetId, context: candidate.context, tools };
        save(); pending.delete(chatId);
        return { selected: candidate.context };
      }
      if (operation === "local") {
        selection(String(args.chatId)).useLocal();
        state.selections[String(args.chatId)] = { targetId: "local", tools: [] }; save();
        return { selected: "local" };
      }
      if (operation === "revoke" || operation === "disconnect") {
        stopTransports();
        if (operation === "revoke") { delete state.authority; save(); }
        if (server) { await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; }
        return { selectedTargets: "unavailable-no-local-fallback" };
      }
      if (operation === "listen") { await start(); return status(); }
      throw new Error("Unsupported Portal management operation; no debugger adapter is registered.");
    },
    async close() {
      if (receiving || unsettledClaims() || [...selections.values()].some(value => value.activity() > 0))
        throw new Error("Portal has active or uncertain work; the account owner must remain fenced.");
      closed = true; stopTransports();
      if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    },
  };
}
