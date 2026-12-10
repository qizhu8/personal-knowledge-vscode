"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { createRequire } = require("node:module");
const ts = require("typescript");

const source = path.resolve(__dirname, "../src/runtime/account-secret-store.ts");
function load(overrides = {}, fakeProcess = process) {
  const module = { exports: {} }, native = createRequire(source);
  const compile = (filename, target) => {
    const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    new Function("require", "module", "exports", "process", code)(name => {
      assert.notEqual(name, "vscode", "standalone secrets cannot evaluate a VSCode owner");
      if (overrides[name]) return overrides[name];
      if (name.startsWith(".")) {
        const dependency = { exports: {} };
        compile(path.resolve(path.dirname(filename), `${name}.ts`), dependency);
        return dependency.exports;
      }
      return native(name);
    }, target, target.exports, fakeProcess);
  };
  compile(source, module);
  return module.exports;
}

function fixture(platform = "linux") {
  const directory = path.resolve(`.test-account-secrets-${randomUUID()}`);
  const root = path.join(directory, "root"), state = path.join(directory, "state");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(state, { mode: 0o700 });
  const vault = new Map(), calls = [];
  let allowed = true, available = true, behavior;
  const fakeProcess = Object.create(process);
  Object.defineProperties(fakeProcess, {
    platform: { value: platform }, getuid: { value: platform === "linux" ? () => process.getuid() : undefined },
  });
  const helperFile = filename => filename === "/usr/bin/secret-tool" || filename === "/bin/secret-tool"
    || /WindowsPowerShell.*powershell\.exe$/.test(filename);
  const fakeFs = new Proxy(fs, { get(target, key) {
    if (key === "statSync") return (filename, ...args) => {
      if (helperFile(filename)) {
        if (!available) { const error = new Error("Missing fixture helper"); error.code = "ENOENT"; throw error; }
        return { isFile: () => true, uid: 0, mode: 0o100755 };
      }
      return target.statSync(filename, ...args);
    };
    if (key === "existsSync") return filename => helperFile(filename) ? available : target.existsSync(filename);
    return target[key];
  } });
  const childProcess = {
    execFileSync(command, args) { return args.at(-1).includes(".GetAccessRules") ? "ok" : "S-1-5-21-999-888-777-1001"; },
    spawn(command, args, options) {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => { setImmediate(() => child.emit("close", null)); return true; };
      let input = "";
      child.stdin = new Writable({
        write(bytes, encoding, done) { input += bytes.toString(); done(); },
        final(done) {
          done();
          setImmediate(() => {
            const call = { command, args, options, input };
            calls.push(call);
            if (behavior?.(call, child)) return;
            if (platform === "linux") {
              const slot = args.slice(args.indexOf("application")).join(":");
              if (args[0] === "lookup") {
                if (!vault.has(slot)) { child.emit("close", 1); return; }
                child.stdout.write(`${vault.get(slot)}\n`);
              } else if (args[0] === "store") vault.set(slot, input.trimEnd());
              else if (args[0] === "clear") vault.delete(slot);
              else throw new Error("Unexpected fake helper operation");
            } else {
              const packet = JSON.parse(input);
              const plaintext = Buffer.from(packet.value, "base64");
              if (packet.operation === "protect") {
                const ciphertext = Buffer.from(`SYNTHETIC_PROTECTED_${randomUUID()}`).toString("base64");
                vault.set(ciphertext, packet.value);
                child.stdout.write(ciphertext);
              } else {
                assert(vault.has(packet.value), "only synthetic fixture ciphertext can be decrypted");
                child.stdout.write(vault.get(packet.value));
              }
              assert(plaintext.length);
            }
            child.emit("close", 0);
          });
        },
      });
      return child;
    },
  };
  const api = load({ "node:fs": fakeFs, "node:child_process": childProcess }, fakeProcess);
  const binding = { root, sessionId: randomUUID(), accountId: api.accountSecretAccountId(),
    provider: platform === "linux" ? "linux-secret-service" : "windows-dpapi" };
  const guard = () => { if (!allowed) throw new Error("Fixture review revoked"); };
  return { api, root, state, binding, calls, vault, guard,
    setAvailable(value) { available = value; }, setAllowed(value) { allowed = value; }, setBehavior(value) { behavior = value; },
    async configure() { return api.createReviewedAccountSecretConfiguration(state, binding, guard); },
    async open(overrides = {}) { return api.openAccountSecretStorage({ directory: state, binding, assertCurrent: guard, ...overrides }); },
    close() { fs.rmSync(directory, { recursive: true, force: true }); },
  };
}
const key = "personalKnowledge.aiApiKey";
const secondKey = "personalKnowledge.apiChatMcp.synthetic";
const synthetic = "SYNTHETIC_ONLY_value\n\u0000☃";

test("Linux reviewed OS vault survives owner cold open, isolates bindings and never puts values in command/public files", async () => {
  const f = fixture();
  try {
    assert.equal(await f.open(), undefined);
    await f.configure();
    const store = await f.open();
    assert.equal(await store.get(key), undefined);
    await store.store(key, synthetic);
    const cold = await f.open();
    assert.equal(await cold.get(key), synthetic);
    await cold.store(secondKey, "");
    assert.equal(await cold.get(secondKey), "");
    assert.equal(store.status().provider, "linux-secret-service");
    for (const call of f.calls) {
      assert(!JSON.stringify(call.args).includes(synthetic));
      assert.equal(call.options.env, undefined, "secret values must not be added to the environment");
      assert.equal(call.options.stdio.join(), "pipe,pipe,pipe");
    }
    const files = fs.readdirSync(f.state);
    assert.deepEqual(files, ["account-secret-provider.json"], "Linux credentials belong only to the OS vault");
    assert(!fs.readFileSync(path.join(f.state, files[0]), "utf8").includes("SYNTHETIC_ONLY"));
    await cold.delete(key);
    assert.equal(await store.get(key), undefined);
    await cold.delete(key);
    await assert.rejects(store.store(secondKey, undefined), /must be a string/);
    assert.equal(await store.get(secondKey), "", "invalid store calls must never become deletions");
    await assert.rejects(store.store("unsupported", "SYNTHETIC"), /Unsupported/);
    const config = JSON.parse(fs.readFileSync(path.join(f.state, files[0]), "utf8"));
    await f.api.revokeReviewedAccountSecretConfiguration(f.state, f.binding, f.guard);
    f.binding.sessionId = randomUUID();
    await f.configure();
    assert.notEqual(config.binding.sessionId, f.binding.sessionId);
    assert.equal(await (await f.open()).get(secondKey), undefined, "new sessions never adopt an old vault namespace");
  } finally { f.close(); }
});

test("Root/session/account/provider changes and unavailable protection fail closed before credential access", async () => {
  const f = fixture();
  try {
    f.setAvailable(false);
    await assert.rejects(f.configure(), /unavailable/);
    assert.equal(fs.readdirSync(f.state).length, 0);
    f.setAvailable(true); await f.configure();
    const store = await f.open();
    for (const changed of [{ sessionId: randomUUID() }, { accountId: "uid:synthetic-other" }, { provider: "windows-dpapi" }]) {
      await assert.rejects(f.open({ binding: { ...f.binding, ...changed } }), /review changed|does not match/);
      await assert.rejects(f.api.createReviewedAccountSecretConfiguration(f.state, { ...f.binding, ...changed }, f.guard),
        /retargeted|does not match/);
    }
    assert.equal(f.calls.length, 0);
    f.setAvailable(false);
    await assert.rejects(f.open(), /unavailable/);
    f.setAvailable(true);
    f.setAllowed(false);
    await assert.rejects(store.get(key), /revoked/);
    assert.equal(f.calls.length, 0);
    f.setAllowed(true);
    fs.renameSync(f.root, `${f.root}.old`);
    fs.mkdirSync(f.root, { mode: 0o700 });
    await assert.rejects(store.get(key), /review changed/);
    assert.equal(f.calls.length, 0);
  } finally { f.close(); }
});

test("an unacknowledged OS mutation fences this owner and cold owners, with explicit recovery but no replay", async () => {
  const f = fixture();
  try {
    await f.configure();
    const store = await f.open();
    f.setBehavior((call, child) => {
      if (call.args[0] !== "store") return false;
      const slot = call.args.slice(call.args.indexOf("application")).join(":");
      f.vault.set(slot, call.input.trimEnd());
      child.stderr.write("SYNTHETIC_ONLY_DIAGNOSTIC_DO_NOT_REPORT");
      child.emit("close", 2);
      return true;
    });
    await assert.rejects(store.store(key, synthetic), error => /unconfirmed/.test(error.message) && !error.message.includes("SYNTHETIC"));
    assert.equal(store.status().phase, "uncertain");
    assert(fs.existsSync(path.join(f.state, "account-secret-intent.json")));
    const calls = f.calls.length;
    await assert.rejects(store.store(key, synthetic), /unconfirmed/);
    await assert.rejects(f.open(), /unconfirmed/, "a cold owner must not bypass a persisted uncertainty fence");
    await assert.rejects(f.api.revokeReviewedAccountSecretConfiguration(f.state, f.binding, f.guard), /unconfirmed/);
    assert.equal(f.calls.length, calls, "unknown mutations must never be automatically replayed");
    await assert.rejects(f.api.acknowledgeReviewedAccountSecretUncertainty(f.state, { ...f.binding, sessionId: randomUUID() }, f.guard),
      /exact account secret review/);
    f.setBehavior(undefined);
    await f.api.acknowledgeReviewedAccountSecretUncertainty(f.state, f.binding, f.guard);
    assert.equal(await (await f.open()).get(key), synthetic, "review recovery preserves the actual OS outcome");
    assert.equal(f.calls.filter(call => call.args[0] === "store").length, 1);
    await assert.rejects(store.get(key), /unconfirmed/, "old fenced owners cannot resume");
  } finally { f.close(); }
});

test("persistence is acknowledged only after readback and custody is rechecked after the helper", async () => {
  const f = fixture();
  try {
    await f.configure();
    let writing;
    f.setBehavior((call, child) => {
      if (call.args[0] === "store") {
        writing = call;
        child.emit("close", 0); return true;
      }
      return false;
    });
    const store = await f.open();
    await assert.rejects(store.store(key, synthetic), /unconfirmed/);
    assert(writing);
    assert.equal(store.status().phase, "uncertain", "exit zero without durable readback is not success");
    f.setBehavior(undefined);
    await f.api.acknowledgeReviewedAccountSecretUncertainty(f.state, f.binding, f.guard);
    const fresh = await f.open();
    f.setBehavior((call, child) => {
      if (call.args[0] !== "store") return false;
      f.setAllowed(false);
      child.emit("close", 0); return true;
    });
    await assert.rejects(fresh.store(key, synthetic), /unconfirmed/);
    assert.equal(fresh.status().phase, "uncertain");
  } finally { f.close(); }
});

test("Windows fixture exercises CurrentUser DPAPI with ciphertext-only persistence, not Windows qualification", async () => {
  const f = fixture("win32");
  try {
    await f.configure();
    const store = await f.open();
    await store.store(key, synthetic);
    const files = fs.readdirSync(f.state);
    assert.equal(files.filter(name => name.endsWith(".dpapi")).length, 1);
    for (const filename of files) assert(!fs.readFileSync(path.join(f.state, filename), "utf8").includes("SYNTHETIC_ONLY_value"));
    assert.equal(await (await f.open()).get(key), synthetic);
    for (const call of f.calls) {
      assert(!JSON.stringify(call.args).includes(synthetic));
      assert(call.args.at(-1).includes("DataProtectionScope]::CurrentUser"));
      assert.equal(call.options.env, undefined);
    }
    await store.delete(key);
    assert.equal(await store.get(key), undefined);
    assert.equal(fs.readdirSync(f.state).filter(name => name.endsWith(".dpapi")).length, 0);
  } finally { f.close(); }
});

test("private metadata refuses symlink substitution and malformed review without exposing its contents", async () => {
  const f = fixture();
  try {
    await f.configure();
    const config = path.join(f.state, "account-secret-provider.json"), original = `${config}.original`;
    fs.renameSync(config, original);
    fs.symlinkSync(original, config);
    await assert.rejects(f.open(), /unreadable, invalid or not private/);
    fs.unlinkSync(config);
    fs.writeFileSync(config, "SYNTHETIC_ONLY_MALFORMED_SECRET", { mode: 0o600 });
    await assert.rejects(f.open(), error => /unreadable, invalid or not private/.test(error.message) && !error.message.includes("SYNTHETIC"));
    assert.equal(f.calls.length, 0);
  } finally { f.close(); }
});

test("queued writes never replay after an earlier unconfirmed mutation", async () => {
  const f = fixture();
  try {
    await f.configure();
    const store = await f.open();
    f.setBehavior((call, child) => {
      if (call.args[0] !== "store") return false;
      child.emit("close", 2);
      return true;
    });
    const writes = [store.store(key, "SYNTHETIC_FIRST"), store.store(secondKey, "SYNTHETIC_SECOND")];
    const outcomes = await Promise.allSettled(writes);
    assert(outcomes.every(item => item.status === "rejected" && /unconfirmed/.test(item.reason.message)));
    assert.equal(f.calls.filter(call => call.args[0] === "store").length, 1);
    assert(!JSON.stringify(fs.readFileSync(path.join(f.state, "account-secret-intent.json"), "utf8")).includes("SYNTHETIC"));
  } finally { f.close(); }
});

test("reviewed transfer is memory-only, exact-bound, non-overwriting and preserves the source", async () => {
  const f = fixture();
  try {
    await f.configure();
    const account = await f.open(), externalValues = new Map([[key, synthetic], [secondKey, "SYNTHETIC_MCP_ONLY"]]);
    const external = { get: async name => externalValues.get(name),
      store: async (name, value) => { externalValues.set(name, value); }, delete: async name => { externalValues.delete(name); } };
    const options = { account, external, binding: f.binding, direction: "import-from-secret-storage", keys: [key, secondKey], assertCurrent: f.guard };
    await assert.rejects(f.api.transferReviewedAccountSecrets({ ...options, binding: { ...f.binding, sessionId: randomUUID() } }), /exact ready/);
    assert.deepEqual(await f.api.transferReviewedAccountSecrets(options), { transferred: 2, automaticReplay: false });
    assert.equal(externalValues.get(key), synthetic);
    await assert.rejects(f.api.transferReviewedAccountSecrets(options), /occupied/);
    const exported = new Map();
    const destination = { ...external, get: async name => exported.get(name), store: async (name, value) => { exported.set(name, value); } };
    assert.deepEqual(await f.api.transferReviewedAccountSecrets({ ...options, external: destination, direction: "export-to-secret-storage" }),
      { transferred: 2, automaticReplay: false });
    assert.equal(exported.get(key), synthetic);
    assert.equal(await account.get(key), synthetic);
    assert.deepEqual(fs.readdirSync(f.state), ["account-secret-provider.json"]);
  } finally { f.close(); }
});

test("external SecretStorage read failures are sanitized and never cause a destination mutation", async () => {
  const f = fixture();
  try {
    await f.configure();
    const account = await f.open();
    const external = { get: async () => { throw new Error("SYNTHETIC_ONLY_PRIVATE_DIAGNOSTIC"); },
      store: async () => { throw new Error("Unexpected destination write"); }, delete: async () => {} };
    await assert.rejects(f.api.transferReviewedAccountSecrets({
      account, external, binding: f.binding, direction: "import-from-secret-storage", keys: [key], assertCurrent: f.guard,
    }), error => /unconfirmed/.test(error.message) && !error.message.includes("SYNTHETIC"));
    assert(!f.calls.some(call => call.args[0] === "store"));
    assert(!fs.existsSync(path.join(f.state, "account-secret-intent.json")));
  } finally { f.close(); }
});

test("actual provider prerequisite inspection never starts a helper or initializes the user's keyring", () => {
  const api = load({ "node:child_process": {
    spawn() { throw new Error("Availability must never launch a secret helper"); },
    execFileSync() { throw new Error("Availability must not read account credentials"); },
  } });
  const availability = api.accountSecretProviderAvailability();
  assert.equal(availability.qualified, false);
  assert.equal(typeof availability.prerequisiteAvailable, "boolean");
  assert.equal(typeof availability.requirement, "string");
  assert(!JSON.stringify(availability).includes("SYNTHETIC_ONLY"));
});
