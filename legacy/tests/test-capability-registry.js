const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { CapabilityRegistry, todoCapabilities, validateCapabilityInput } = require("../dist/capabilities/registry");
const { capabilityTools, nativeToolCapabilities, projectNativeCapabilityEvent } = require("../dist/chat/capability-tools");
const { callCapabilityService } = require("../dist/capabilities/service");
const { capabilityObservations } = require("../dist/capabilities/observations");
const { todoApiDefinitions } = require("../dist/knowledge/todo-api-contract");
const store = require("../dist/knowledge/filestore");

test("all Todo operations have unique stable identities, original schemas and explicit leaf policies", () => {
  const registry = new CapabilityRegistry(todoCapabilities);
  assert.equal(todoCapabilities.length, todoApiDefinitions.length);
  for (const api of todoApiDefinitions) {
    const operation = todoCapabilities.find(item => item.transportName === api.name);
    assert.deepEqual(operation.inputSchema, api.parameters);
    assert.equal(operation.readOnly, api.readOnly);
    assert.equal(registry.describe(operation.id).version, 1);
    assert(operation.authorization.includes("reviewer"));
  }
  assert.equal(registry.describe("todo.workitem.create").transportName, "add_workitem");
  assert.throws(() => registry.describe("todo.workitem.exec"), { code: "NOT_AVAILABLE" });
});

test("discovery is bounded, paginated, version pinned and search returns actual schemas", () => {
  const registry = new CapabilityRegistry(todoCapabilities);
  const first = registry.discover({ path: "todo.workitem", limit: 2 });
  assert.equal(first.operations.length, 2);
  assert(first.nextOffset);
  assert(!first.operations[0].inputSchema);
  const next = registry.discover({ path: "todo.workitem", offset: first.nextOffset, limit: 2, revision: first.revision });
  assert.notEqual(next.operations[0].id, first.operations[0].id);
  const result = registry.discover({ query: "add_workitem", limit: 1 }, true);
  assert.equal(result.operations[0].id, "todo.workitem.create");
  assert(result.operations[0].inputSchema.properties.item);
  assert.throws(() => registry.discover({ limit: 11 }), { code: "INVALID_ARGUMENT" });
  assert.throws(() => registry.discover({ path: "todo/" }), { code: "INVALID_ARGUMENT" });
  assert.throws(() => registry.discover({ revision: "0".repeat(64) }), { code: "CONFLICT" });
  assert.throws(() => registry.discover({ role: "user" }), { code: "INVALID_ARGUMENT" });
});

test("compact native tools reduce schemas, preserve selected leaves and retain exact leaf approval", async () => {
  let invoked = 0;
  const leaves = todoApiDefinitions.map(api => ({ name: api.name, description: api.description, parameters: api.parameters,
    execute: async () => { invoked++; throw new Error("Leaf approval declined"); } }));
  const compact = capabilityTools(leaves, todoCapabilities, true);
  assert.equal(compact.length, 5);
  const measure = tools => Buffer.byteLength(JSON.stringify(tools.map(({ execute, ...tool }) => tool)));
  assert(measure(compact) < measure(leaves) * 0.4, "compact tool definitions must be less than 40% of pilot legacy bytes");
  const write = compact.find(tool => tool.name === "capability_call"), read = compact.find(tool => tool.name === "capability_read");
  const args = { operation: "todo.workitem.claim", version: 1,
    arguments: { board_slug: "Board", id: "task", expected_digest: "0".repeat(64) } };
  await assert.rejects(read.execute(args, new AbortController().signal), error => {
    assert.equal(error.code, "ACCESS_DENIED");
    assert.match(error.message, /todo\.workitem\.claim is mutating; use capability_call/);
    assert.match(error.message, /No operation was executed/);
    return true;
  });
  assert.equal(invoked, 0);
  const readOperation = todoCapabilities.find(item => item.readOnly);
  await assert.rejects(write.execute({ operation:readOperation.id, version:1, arguments:{} },
    new AbortController().signal), error => {
    assert.equal(error.code, "ACCESS_DENIED");
    assert.match(error.message, /is read-only; use capability_read/);
    return true;
  });
  assert.equal(invoked, 0, "wrong dispatch never reaches validation or the original leaf");
  await assert.rejects(write.execute(args, new AbortController().signal), /Leaf approval declined/);
  assert.equal(invoked, 1);
  const selected = capabilityTools([leaves[0]], todoCapabilities, true);
  assert(!selected.some(tool => tool.name === "capability_call"));
  const describe = selected.find(tool => tool.name === "capabilities_describe");
  await assert.rejects(describe.execute({ operation: "todo.workitem.claim" }), { code: "NOT_AVAILABLE" });
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(write.execute(args, cancelled.signal), { code: "CANCELLED" });
  assert.equal(invoked, 1);
  console.log(JSON.stringify({ pilotLegacySchemaBytes: measure(leaves), compactSchemaBytes: measure(compact), legacyTools: leaves.length, compactTools: compact.length }));
});

test("empty multi-tool searches suggest separate enabled queries without broadening matches or scope", () => {
  const leaves = ["list_chats", "assign_workers", "read_chat_result"].map(name => ({
    name, description: name, parameters: { type: "object" }, execute: async () => "unused",
  }));
  const registry = new CapabilityRegistry(nativeToolCapabilities(leaves, []));
  const result = registry.discover({ query: "list_chats assign_workers spawn_workers read_chat_result" }, true);
  assert.equal(result.total, 0, "Whitespace still means all terms, not alternative operations");
  assert.deepEqual(result.operations, []);
  assert.deepEqual(result.suggestedQueries, ["list_chats", "assign_workers", "read_chat_result"]);
  for (const query of result.suggestedQueries) {
    assert.equal(registry.discover({ query }, true).operations[0].transportName, query);
  }
  assert.equal(registry.discover({ path: "todo", query: "list_chats assign_workers" }, true).suggestedQueries, undefined,
    "Suggestions cannot disclose operations outside the requested scope");
  assert.equal(registry.discover({ query: "spawn_workers" }, true).suggestedQueries, undefined,
    "Disabled or absent operations are never suggested");
});

test("shared capability dispatch preserves real Todo CAS, task ownership and acceptance authority", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-capability-test-"));
  store.setStorePath(directory);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  store.todoBoardCreate("Board", "Board", "");
  const call = (operation, args, mutation = false, actor = "mcp:external") =>
    callCapabilityService(mutation ? "call" : "read", { operation, version: 1, arguments: args }, actor);
  const board = (await call("todo.board.get", { board_slug: "Board" })).result;
  const created = (await call("todo.workitem.create", { board_slug: "Board", expected_digest: board.digest,
    item: { id: "task", title: "Task", goal: "Pilot", scope: "Test", acceptance: ["Pass"] } }, true)).result;
  await assert.rejects(call("todo.workitem.claim", { board_slug: "Board", id: "task", expected_digest: board.digest }, true), /changed|digest|conflict/i);
  const claimed = (await call("todo.workitem.claim", { board_slug: "Board", id: "task", expected_digest: created.digest }, true)).result;
  assert.equal(claimed.item.ownerId, "mcp:external");
  await assert.rejects(call("todo.workitem.accept", { board_slug: "Board", id: "task", expected_digest: claimed.digest, reason: "Self approve" }, true), /review|accept|Done/i);
  await assert.rejects(call("todo.workitem.claim", { board_slug: "Board", id: "task", expected_digest: claimed.digest }), { code: "ACCESS_DENIED" });
  await assert.rejects(callCapabilityService("read", { operation: "todo.board.get", version: 2, arguments: { board_slug: "Board" } }, "mcp:external"), { code: "INVALID_ARGUMENT" });
  assert.throws(() => validateCapabilityInput({ actorId: "user" }, { type: "object", properties: {}, additionalProperties: false }), { code: "INVALID_ARGUMENT" });
});

test("all non-core native leaves are deferred without changing raw results, permissions or evidence", async () => {
  const invoked = [];
  const result = 'raw "receipt"\n'.repeat(1000);
  const leaves = ["read_file", "read_chat_result", "portal", "future_operation"].map(name => ({
    name, description:name, parameters:{ type:"object", properties:{ id:{ type:"string" } }, required:["id"], additionalProperties:false },
    execute:async args => { invoked.push([name, args]); if (name === "portal") throw new Error("Original approval declined"); return result; },
  }));
  const definitions = nativeToolCapabilities(leaves, []);
  const compact = capabilityTools(leaves, definitions, true);
  assert(compact.includes(leaves[0]), "core file tools retain their original contracts");
  assert.equal(definitions.length, 3);
  const read = compact.find(tool => tool.name === "capability_read"), write = compact.find(tool => tool.name === "capability_call");
  const args = { operation:"native.tool.read_chat_result", version:1, arguments:{ id:"worker" } };
  assert.equal(await read.execute(args, new AbortController().signal), result, "raw evidence must not be JSON-escaped or wrapped");
  const event = { id:"call-1", name:"capability_read", status:"complete", arguments:JSON.stringify(args), result, round:2 };
  const projected = projectNativeCapabilityEvent(event, definitions);
  assert.deepEqual(projected, { ...event, name:"read_chat_result", arguments:'{"id":"worker"}',
    dispatch:{ name:"capability_read", operation:"native.tool.read_chat_result", version:1 } });
  assert.equal(capabilityObservations({ toolCalls:[projected] })[0].operation, "native.tool.read_chat_result");
  assert.equal(capabilityObservations({ toolCalls:[projected] })[0].version, 1);
  assert.equal(projectNativeCapabilityEvent({ ...event, arguments:'{"operation":"native.tool.disabled","version":1,"arguments":{}}' }, definitions).name, "capability_read");
  await assert.rejects(read.execute({ ...args, operation:"native.tool.future_operation" }, new AbortController().signal), { code:"ACCESS_DENIED" });
  await assert.rejects(write.execute({ ...args, operation:"native.tool.portal" }, new AbortController().signal), /Original approval declined/);
  await assert.rejects(write.execute({ ...args, operation:"native.tool.disabled" }, new AbortController().signal), { code:"NOT_AVAILABLE" });
  await assert.rejects(read.execute({ ...args, arguments:{ id:4 } }, new AbortController().signal), { code:"INVALID_ARGUMENT" });
  assert.deepEqual(invoked.map(call => call[0]), ["read_chat_result", "portal"]);
  const external = [{ ...leaves[2], name:"external.Custom-Tool.v2" }];
  const foreign = nativeToolCapabilities(external, []);
  assert.equal(new CapabilityRegistry(foreign).describe(foreign[0].id).transportName, external[0].name);
  assert(foreign[0].id.length <= 100, "foreign MCP names cannot break catalog identity validation");
});

test("Harness records bounded canonical invocation versions, not arbitrary supplied metadata", () => {
  const result = capabilityObservations({ toolCalls: [
    { id: "call", name: "capability_read", status: "complete", arguments: '{"operation":"todo.board.get","version":1}',
      result: JSON.stringify({ catalogRevision: "a".repeat(64), result: { privateContent: "not duplicated" } }) },
    { id: "bad", name: "capability_call", status: "failed", arguments: '{"operation":"../private","version":{"secret":"no"}}', result: '{"catalogRevision":"private"}' },
  ] });
  assert.equal(result[0].operation, "todo.board.get");
  assert.equal(result[0].catalogRevision, "a".repeat(64));
  assert.equal(result[1].operation, undefined);
  assert.equal(result[1].version, undefined);
  assert.equal(result[1].catalogRevision, undefined);
  assert(!JSON.stringify(result).includes("not duplicated"));
});
