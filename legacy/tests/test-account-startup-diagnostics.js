const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const filename = path.resolve(__dirname, "../src/runtime/account-application-entry.ts");
const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;

async function startup(error) {
  const record = { exports: {} }, output = [], messages = [];
  const process = { argv: ["node", filename, "--account-application", path.resolve(__dirname), path.resolve(__dirname, "..")],
    connected: true, send: message => messages.push(message), on() {}, disconnect() { this.connected = false; } };
  const require = name => {
    if (name === "node:fs") return { realpathSync: value => value };
    if (name === "node:path") return path;
    if (name === "./account-application-payload") return {
      readAccountApplicationPayload: () => ({}), installAccountApplicationPayloadGuard: value => value,
    };
    if (name === "./account-application-state") return { readAccountApplicationJson: () => ({}) };
    if (name === "./account-application-host") return { async startAccountApplicationHost(_directory, _extension, _send, _guard, options) {
      options.startupStage("task-registry");
      throw error;
    } };
    if (name === "./account-development-task-control") return {};
    throw new Error("Unrequested bootstrap dependency");
  };
  require.main = record;
  vm.runInNewContext(compiled, { exports: record.exports, module: record, require, process, Error,
    console: { error: (...args) => output.push(args) } }, { filename });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(process.exitCode, 1);
  assert.equal(process.connected, false);
  assert.equal(messages.some(message => message.type === "account-application-ready"), false);
  return output;
}

test("startup diagnostics retain the fixed failing phase but never copy arbitrary auth/provider diagnostics", async () => {
  const secret = "SYNTHETIC_AUTH_VALUE_MUST_NOT_BE_LOGGED", error = new Error(secret);
  error.code = secret;
  error.stack = secret;
  const output = await startup(error);
  assert.deepEqual(output, [["PKM_ACCOUNT_APPLICATION_START_FAILED", "task-registry", "INVARIANT"]]);
  assert.equal(JSON.stringify(output).includes(secret), false);
});

test("startup diagnostics distinguish allowlisted filesystem denial and unresolved business receipts", async () => {
  const denied = new Error("Arbitrary path/provider metadata must not be copied");
  denied.code = "EACCES";
  assert.deepEqual(await startup(denied), [["PKM_ACCOUNT_APPLICATION_START_FAILED", "task-registry", "EACCES"]]);
  assert.deepEqual(await startup(new Error("Historical business lifecycle receipts remain unresolved; no owner was adopted or cleared.")),
    [["PKM_ACCOUNT_APPLICATION_START_FAILED", "task-registry", "UNRESOLVED_BUSINESS_RECEIPTS"]]);
});

test("startup diagnostics identify fixed endpoint and runtime preflight failures without arbitrary error text", async () => {
  for (const [message, code] of [
    ["Chat runtime plugin must contain only owner-controlled regular artifacts.", "UNSAFE_CHAT_RUNTIME_ARTIFACT"],
    ["Account Browser endpoint does not match the reviewed Root and session. No endpoint was changed.", "STALE_BROWSER_ENDPOINT"],
    ["Chat runtime publication is uncertain; explicit reconciliation is required.", "UNRESOLVED_RUNTIME_PUBLICATION"],
  ]) assert.deepEqual(await startup(new Error(message)), [["PKM_ACCOUNT_APPLICATION_START_FAILED", "task-registry", code]]);
});
