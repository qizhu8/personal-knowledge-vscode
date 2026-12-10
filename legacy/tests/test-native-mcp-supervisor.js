const { test } = require("node:test");
const assert = require("node:assert/strict");
const { NativeMcpSupervisor } = require("../dist/mcp/native-mcp-supervisor");
const flush = () => new Promise(resolve => setImmediate(resolve));

test("native MCP retries failed startup with backoff and restarts a dropped verified relay without inference", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let healthy = false, fail = true, starts = 0, recovered = 0;
  const errors = [];
  const supervisor = new NativeMcpSupervisor({
    observe: async () => healthy,
    start: async () => { starts++; if (fail) throw new Error("owner not ready"); healthy = true; },
    report: error => errors.push(error.message), recovered: () => { recovered++; },
  });
  t.after(() => supervisor.dispose());
  await supervisor.check();
  assert.equal(starts, 1);
  t.mock.timers.tick(999);
  await flush();
  assert.equal(starts, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(starts, 2);
  assert.deepEqual(errors, ["owner not ready"], "identical failures must not produce repeated prompts");
  fail = false;
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(starts, 2);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(starts, 3);
  assert.equal(recovered, 1);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(starts, 3, "healthy services are observed, not restarted");
  healthy = false;
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(starts, 4);
});

test("uncertain owner observations never trigger startup or replay", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let starts = 0;
  const errors = [];
  const supervisor = new NativeMcpSupervisor({
    observe: async () => { throw new Error("unresolved operation; recovery required"); },
    start: async () => { starts++; },
    report: error => errors.push(error.message), recovered() {},
  });
  t.after(() => supervisor.dispose());
  await supervisor.check();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(starts, 0);
  assert.equal(errors.length, 1);
});

test("concurrent recovery checks coalesce and disposal prevents another background attempt", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish, starts = 0;
  const supervisor = new NativeMcpSupervisor({
    observe: async () => false,
    start: () => { starts++; return new Promise(resolve => { finish = resolve; }); },
    report: error => { throw error; }, recovered() {},
  });
  const first = supervisor.check();
  assert.equal(supervisor.check(), first);
  await flush();
  assert.equal(starts, 1);
  supervisor.dispose();
  finish();
  await first;
  t.mock.timers.tick(120000);
  await flush();
  assert.equal(starts, 1);
});

test("disposing during health observation cannot start a server after the Host closes", async () => {
  let observed, starts = 0;
  const supervisor = new NativeMcpSupervisor({
    observe: () => new Promise(resolve => { observed = resolve; }),
    start: async () => { starts++; },
    report: error => { throw error; }, recovered() {},
  });
  const checking = supervisor.check();
  supervisor.dispose();
  observed(false);
  await checking;
  assert.equal(starts, 0);
});
