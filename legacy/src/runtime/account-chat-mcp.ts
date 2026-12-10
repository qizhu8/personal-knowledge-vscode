import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { validateCapabilityInput } from "../capabilities/registry";
import type { ManagedChatMcp } from "../chat/api-chat-mcp";

type Api = (operation: string, args: Record<string, unknown>) => Promise<any>;
const text = (maxLength: number) => ({ type: "string", maxLength });
const schema = (properties: Record<string, unknown> = {}, required: string[] = []) =>
  ({ type: "object" as const, properties, required, additionalProperties: false });

/** A private MCP transport terminating in this owner, not a second business service or native relay. */
export function createAccountChatMcp(options: {
  assertCurrent(): void;
  knowledge: Api;
  system: Api;
  observe<T>(work: () => Promise<T>): Promise<T>;
}) {
  const generation = randomUUID();
  let closing = false, inFlight = 0;
  const sessions = new Set<{ close(): Promise<void> }>();
  const assertCurrent = () => {
    options.assertCurrent();
    if (closing) throw new Error("Account MCP gateway is draining; no call was sent.");
  };
  const definitions = [
    { name: "list_skills", description: "List current canonical Skills.", inputSchema: schema(), readOnly: true,
      run: () => options.knowledge("skill-list", { offset: 0, limit: 1000 }) },
    { name: "get_skill", description: "Read a canonical Skill and its edit digest.",
      inputSchema: schema({ key: text(512) }, ["key"]), readOnly: true,
      run: (args: Record<string, unknown>) => options.knowledge("skill-get", args) },
    { name: "list_notes", description: "List canonical Notes with explicit pagination.",
      inputSchema: schema({ offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 1000 } }),
      readOnly: true, run: (args: Record<string, unknown>) => options.knowledge("note-list", args) },
    { name: "get_note", description: "Read a canonical Note and its edit digest.",
      inputSchema: schema({ key: text(512) }, ["key"]), readOnly: true,
      run: (args: Record<string, unknown>) => options.knowledge("note-get", args) },
    ...(["note", "skill"] as const).map(kind => ({
      name: `save_${kind}`, description: `Save reviewed canonical ${kind} content using its exact previous digest; never an unconditional overwrite.`,
      inputSchema: schema({ key: text(512), content: text(512 * 1024), expectedDigest: text(64),
        title: text(512), description: text(4096), type: text(64),
        tags: { type: "array", maxItems: 100, items: text(128) },
        priority: { type: "string", enum: ["normal", "high", "highest"] } }, ["key", "content", "expectedDigest"]),
      readOnly: false, run: (args: Record<string, unknown>) => options.knowledge(`${kind}-upsert`, args),
    })),
    { name: "list_scripts", description: "List canonical Script metadata.", inputSchema: schema(), readOnly: true,
      run: () => options.system("script-list", {}) },
    { name: "get_script", description: "Read a canonical Script without running it.",
      inputSchema: schema({ path: text(1024) }, ["path"]), readOnly: true,
      run: (args: Record<string, unknown>) => options.system("script-get", args) },
    { name: "list_recipes", description: "List canonical Recipes without execution.", inputSchema: schema(), readOnly: true,
      run: () => options.system("recipe-list", {}) },
    { name: "list_pyenvs", description: "List account-owned environment registry; does not execute programs.",
      inputSchema: schema(), readOnly: true, run: () => options.system("environment-list", {}) },
  ];
  return {
    status: () => ({ generation, phase: closing ? inFlight ? "draining" : "drained" : "accepting",
      inFlight, connections: sessions.size, transport: "private-in-memory-mcp", operations: definitions.length }),
    async connect(signal: AbortSignal): Promise<ManagedChatMcp> {
      assertCurrent();
      if (signal.aborted) throw new Error("Account MCP connection cancelled.");
      const server = new Server({ name: "pkm-account-canonical", version: "1.0.0" }, { capabilities: { tools: {} } });
      const client = new Client({ name: "pkm-account-chat", version: "1.0.0" });
      const active = new Set<Promise<unknown>>();
      const responses = new Set<Promise<unknown>>();
      let disposed = false, closeWork: Promise<void> | undefined;
      const assertSession = () => {
        assertCurrent();
        if (disposed || signal.aborted) throw new Error("Account MCP connection detached; no call was sent.");
      };
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        assertSession();
        return { tools: definitions.map(({ name, description, inputSchema, readOnly }) =>
          ({ name, description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false } })) };
      });
      server.setRequestHandler(CallToolRequestSchema, async request => {
        assertSession();
        const definition = definitions.find(item => item.name === request.params.name);
        if (!definition) throw new Error("This capability is not in the account owner's reviewed catalog.");
        const args = request.params.arguments || {};
        validateCapabilityInput(args, definition.inputSchema);
        inFlight++;
        const work = options.observe(async () => {
          assertSession();
          const value = await definition.run(args);
          const result = JSON.stringify(value ?? null);
          if (Buffer.byteLength(result) > 2 * 1024 * 1024)
            throw new Error("Account MCP result exceeds its bounded response. Narrow the request; do not replay writes.");
          return { content: [{ type: "text" as const, text: result }] };
        });
        active.add(work);
        try { return await work; }
        finally { active.delete(work); inFlight--; }
      });
      const session = {
        close(): Promise<void> {
          disposed = true;
          return closeWork ??= (async () => {
            await Promise.allSettled([...active, ...responses]);
            await client.close();
            await server.close();
            signal.removeEventListener("abort", onAbort);
            sessions.delete(session);
          })().catch(error => { closeWork = undefined; throw error; });
        },
      };
      const onAbort = () => { void session.close().catch(() => undefined); };
      sessions.add(session);
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        assertSession();
        const { tools } = await client.listTools();
        return { generation, close: session.close,
          catalog: tools.map(tool => ({ name: `mcp_pkm_${tool.name}`, description: tool.description || "",
            inputSchema: tool.inputSchema, managed: true, hints: { readOnlyHint: tool.annotations?.readOnlyHint === true } })),
          async invoke(name, input, requestSignal) {
            assertSession();
            if (requestSignal.aborted) throw new Error("Account MCP request cancelled before dispatch.");
            const definition = definitions.find(item => `mcp_pkm_${item.name}` === name);
            if (!definition) throw new Error("Account MCP capability is not available.");
            const response = client.callTool({ name: definition.name, arguments: input }, undefined,
              { signal: requestSignal, timeout: 60_000 });
            responses.add(response);
            try {
              const result = await response;
              if (result.isError) throw new Error("Canonical account operation was rejected.");
              return JSON.stringify(result);
            } catch {
              throw new Error("Account MCP operation failed or was cancelled; effects may have occurred. Inspect current state before any explicit retry. No automatic replay was attempted.");
            } finally { responses.delete(response); }
          } };
      } catch (error) { await session.close(); throw error; }
    },
    async close() {
      closing = true;
      await Promise.all([...sessions].map(session => session.close()));
      if (inFlight) throw new Error("Account MCP has unconfirmed work; owner drain was not established.");
    },
  };
}
