const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const { downloadAndUnzipVSCode } = require("@vscode/test-electron");
const { vscodeTestCache } = require("../tests/dev-paths");
const { stopFixtureServices } = require("./stop-fixture-services");
const root = path.resolve(__dirname, "..");
const core = path.dirname(root);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const running = child => child && child.exitCode === null && child.signalCode === null;

function changeKind(filename) {
  const name = filename.split(path.sep).join("/");
  if (!name.startsWith("src/webview/")) return "backend";
  return /^src\/webview\/api-chat(?:[.-]|$)/.test(name) ? "chat-ui" : "ui";
}

function isolatedEnvironment(directory, nonce, display, open) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:PATH|LANG|LANGUAGE|LC_[A-Z_]+|TERM|COLORTERM|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|XAUTHORITY)$/i.test(name)));
  return { ...env, HOME: path.join(directory, "home"), USERPROFILE: path.join(directory, "home"),
    XDG_CONFIG_HOME: path.join(directory, "home/.config"), XDG_DATA_HOME: path.join(directory, "home/.local/share"),
    XDG_CACHE_HOME: path.join(directory, "home/.cache"), DISPLAY: display || process.env.DISPLAY,
    GIT_CONFIG_GLOBAL: path.join(directory, "home/.gitconfig"), GIT_CONFIG_SYSTEM: os.devNull,
    GIT_AUTHOR_NAME: "PKM Browser Development", GIT_AUTHOR_EMAIL: "pkm-dev@example.invalid",
    GIT_COMMITTER_NAME: "PKM Browser Development", GIT_COMMITTER_EMAIL: "pkm-dev@example.invalid",
    PKM_BROWSER_DEVELOPMENT_DIRECTORY: directory, PKM_BROWSER_DEVELOPMENT_NONCE: nonce,
    PKM_BROWSER_DEVELOPMENT_OPEN: open ? "1" : "0" };
}

async function waitFor(check, label, timeout = 60_000) {
  const until = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(50);
  } while (Date.now() < until);
  throw new Error(`Timed out: ${label}`);
}

async function runCommand(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", ...options });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} failed (${signal || code}).`)));
  });
}

async function virtualDisplay() {
  if (process.platform !== "linux" || process.env.DISPLAY) return undefined;
  const bundled = path.join(vscodeTestCache, "tools/xvfb/usr/bin/Xvfb");
  const system = spawnSync("which", ["Xvfb"], { encoding: "utf8" }).stdout?.trim();
  const executable = fs.existsSync(bundled) ? bundled : system;
  if (!executable) throw new Error("Install Xvfb or provide DISPLAY to run the source Extension Host.");
  const child = spawn(executable, ["-displayfd", "3", "-screen", "0", "1280x900x24", "-nolisten", "tcp"],
    { stdio: ["ignore", "ignore", "pipe", "pipe"] });
  let number = "", errors = "", failure;
  child.once("error", error => { failure = error; });
  child.stderr.on("data", chunk => { errors = (errors + chunk).slice(-4096); });
  child.stdio[3].on("data", chunk => { number += chunk; });
  try {
    await waitFor(() => {
      if (failure) throw failure;
      if (!running(child)) throw new Error(`Xvfb failed: ${errors}`);
      return /^\d+\n$/.test(number);
    }, "virtual display", 5000);
    return { child, display: `:${number.trim()}` };
  } catch (error) { child.kill("SIGTERM"); throw error; }
}

class BrowserDevelopment {
  constructor(options = {}) {
    this.options = options;
    this.directory = path.resolve(options.directory || path.join(os.homedir(), ".local/state/pkm/browser-development",
      createHash("sha256").update(root).digest("hex").slice(0, 16)));
    this.nonce = randomBytes(32).toString("hex");
    this.extensionPath = path.join(this.directory, "source-host");
    this.pending = new Set();
    this.watchers = [];
    this.onEvent = options.onEvent || (event => console.log(`[browser-dev] ${event}`));
  }

  async start() {
    const forbidden = [root, path.dirname(root), os.homedir(), path.parse(this.directory).root];
    if (forbidden.some(value => value === this.directory || value.startsWith(this.directory + path.sep)))
      throw new Error("Choose a dedicated browser development state directory, not an existing workspace or home.");
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(this.directory);
    if (fs.realpathSync(this.directory) !== this.directory || !stat.isDirectory()
      || process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))
      throw new Error("Browser development state must be a canonical, owner-only directory.");
    if (process.platform !== "win32") {
      for (let parent = this.directory;; parent = path.dirname(parent)) {
        if (fs.lstatSync(parent).mode & 0o002)
          throw new Error("Use a private state directory beneath your home, not a world-writable ancestor such as /tmp; runtime pinning remains enforced.");
        if (path.dirname(parent) === parent) break;
      }
    }
    const marker = path.join(this.directory, "development.json");
    if (fs.existsSync(marker)) {
      const saved = JSON.parse(fs.readFileSync(marker, "utf8"));
      if (saved.schema !== "pkm.browser-development/v1" || saved.source !== root)
        throw new Error("This state directory belongs to another application or source checkout.");
    } else {
      if (fs.readdirSync(this.directory).length) throw new Error("Choose an empty development state directory.");
      fs.writeFileSync(marker, JSON.stringify({ schema: "pkm.browser-development/v1", source: root }), { flag: "wx", mode: 0o600 });
    }
    this.lock = fs.openSync(path.join(this.directory, "development.lock"), "wx", 0o600);
    fs.writeFileSync(this.lock, JSON.stringify({ pid: process.pid }));
    try {
      this.sourceLock = fs.openSync(path.join(root, ".browser-development.lock"), "wx", 0o600);
      fs.writeFileSync(this.sourceLock, JSON.stringify({ pid: process.pid, state: this.directory }));
      for (const name of ["home", "workspace", "knowledge", "extensions", "user-data/User"])
        fs.mkdirSync(path.join(this.directory, name), { recursive: true, mode: 0o700 });
      const settingsFile = path.join(this.directory, "user-data/User/settings.json");
      const saved = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, "utf8")) : {};
      const settings = {
        "personalKnowledge.storePath": path.join(this.directory, "knowledge"),
        "personalKnowledge.environmentsPath": path.join(this.directory, "environments"),
        "personalKnowledge.openOnStartup": false,
        "personalKnowledge.uiLanguage": "en",
        "personalKnowledge.enabledApplications": [],
        "security.workspace.trust.enabled": false,
        "update.mode": "none",
        "extensions.autoUpdate": false,
        "telemetry.telemetryLevel": "off",
        ...saved, ...this.options.settings,
      };
      if (settings["personalKnowledge.storePath"] !== path.join(this.directory, "knowledge"))
        throw new Error("Browser development cannot use a production knowledge root.");
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
      if (this.options.build !== false) await this.build();
      else await this.prepareRuntime();
      this.syncHost();
      this.display = await virtualDisplay();
      this.executable = this.options.executable || await downloadAndUnzipVSCode({
        version: this.options.version || "1.143.0", cachePath: vscodeTestCache,
      });
      await this.startHost();
      if (this.options.watch !== false) this.watch();
      return this;
    } catch (error) { await this.close(); throw error; }
  }

  async build() {
    this.onEvent("Building canonical extension sources (no VSIX).");
    await runCommand(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"]);
    await this.prepareRuntime();
  }

  async prepareRuntime() {
    this.removeRuntime();
    const output = path.join(root, "next-runtime");
    if (fs.existsSync(output))
      throw new Error("next-runtime already exists. Stop the other source/package host before developing this checkout.");
    await runCommand(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: core });
    require("../../scripts/stage-runtime.cjs").stage(output, { production: true });
    this.runtimeIdentity = fs.lstatSync(output);
  }

  removeRuntime() {
    if (!this.runtimeIdentity) return;
    const output = path.join(root, "next-runtime"), stat = fs.lstatSync(output);
    if (stat.dev !== this.runtimeIdentity.dev || stat.ino !== this.runtimeIdentity.ino || !stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Development runtime identity changed; refusing to remove it.");
    fs.rmSync(output, { recursive: true });
    this.runtimeIdentity = undefined;
  }

  syncHost(uiOnly = false) {
    fs.mkdirSync(this.extensionPath, { recursive: true, mode: 0o700 });
    const directories = uiOnly ? ["dist/webview", "dist/chat-plugin"] : ["dist", "resources", "modules", "next-runtime"];
    for (const name of directories) {
      if (!uiOnly) fs.rmSync(path.join(this.extensionPath, name), { recursive: true, force: true });
      fs.cpSync(path.join(root, name), path.join(this.extensionPath, name), { recursive: true });
    }
    for (const name of ["dist/chat-plugin", "dist/chat-plugin/ui"])
      fs.chmodSync(path.join(this.extensionPath, name), 0o700);
    if (uiOnly) fs.copyFileSync(path.join(root, "dist/build-info.json"), path.join(this.extensionPath, "dist/build-info.json"));
    if (!uiOnly) {
      fs.copyFileSync(path.join(root, "package.json"), path.join(this.extensionPath, "package.json"));
      const modules = path.join(this.extensionPath, "node_modules");
      if (!fs.existsSync(modules)) fs.symlinkSync(path.join(root, "node_modules"), modules, process.platform === "win32" ? "junction" : "dir");
    }
  }

  async startHost() {
    for (const name of ["connection.json", "request.json", "response.json"])
      fs.rmSync(path.join(this.directory, name), { force: true });
    this.log = fs.openSync(path.join(this.directory, "host.log"), "a", 0o600);
    this.host = spawn(this.executable, [
      path.join(this.directory, "workspace"),
      `--extensionDevelopmentPath=${this.extensionPath}`,
      `--extensionTestsPath=${path.join(root, "scripts/browser-development-host.cjs")}`,
      `--user-data-dir=${path.join(this.directory, "user-data")}`,
      `--extensions-dir=${path.join(this.directory, "extensions")}`,
      "--disable-extensions", "--disable-workspace-trust", "--disable-updates", "--disable-gpu",
      "--skip-welcome", "--skip-release-notes", "--no-cached-data", "--password-store=basic",
    ], { env: isolatedEnvironment(this.directory, this.nonce, this.display?.display, this.options.open),
      stdio: ["ignore", this.log, this.log] });
    let failure;
    this.host.once("error", error => { failure = error; });
    this.exited = new Promise(resolve => this.host.once("exit", (code, signal) => {
      if (!this.stopping) {
        this.onEvent(`Host exited (${signal || code}); inspect ${path.join(this.directory, "host.log")}.`);
        this.options.onExit?.();
      }
      resolve({ code, signal });
    }));
    this.connection = await waitFor(async () => {
      if (failure) throw failure;
      if (!running(this.host)) throw new Error(`Source host exited. Inspect ${path.join(this.directory, "host.log")}.`);
      const file = path.join(this.directory, "connection.json");
      if (!fs.existsSync(file)) return undefined;
      const connection = JSON.parse(fs.readFileSync(file, "utf8"));
      const url = new URL(connection.origin);
      if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !/^[A-Za-z0-9_-]{43}$/.test(connection.token))
        throw new Error("Development host returned an invalid loopback connection.");
      const response = await fetch(connection.origin + "/pkm/", { signal: AbortSignal.timeout(2000) });
      return response.ok ? connection : undefined;
    }, "source browser host readiness");
    await this.request("refresh", { chat: true });
    this.onEvent(`Ready: ${this.connection.origin}/pkm/`);
    this.onEvent(`Private access token: ${path.join(this.directory, "connection.json")} (or launch with --open to copy and open).`);
  }

  async request(action, extra = {}) {
    if (this.requestPending) throw new Error("A development control request is already pending.");
    this.requestPending = true;
    try {
      const id = randomUUID(), file = path.join(this.directory, "request.json");
      fs.writeFileSync(file + ".tmp", JSON.stringify({ ...extra, id, action, nonce: this.nonce }), { mode: 0o600 });
      fs.renameSync(file + ".tmp", file);
      return await waitFor(() => {
        const response = path.join(this.directory, "response.json");
        if (!fs.existsSync(response)) {
          if (!running(this.host)) throw new Error("Development host exited before acknowledging the request.");
          return undefined;
        }
        const value = JSON.parse(fs.readFileSync(response, "utf8"));
        if (value.id !== id) {
          if (!running(this.host)) throw new Error("Development host exited before acknowledging the request.");
          return undefined;
        }
        if (value.error) throw new Error(value.error);
        return value.result;
      }, `development ${action}`, 30_000);
    } finally { this.requestPending = false; }
  }

  async stopHost() {
    if (!this.host) return;
    if (running(this.host)) {
      this.stopping = true;
      try {
        let waiting = false;
        for (;;) {
          const result = await this.request("stop");
          if (!result.busy) break;
          if (!waiting) this.onEvent("Waiting for active Chat/plugin/background work before restarting; no request will be replayed.");
          waiting = true;
          await delay(500);
        }
        await waitFor(() => !running(this.host), "development host exit after draining", 20_000);
        await this.exited;
      } finally { this.stopping = false; }
    }
    fs.closeSync(this.log); this.log = undefined;
    this.host = undefined;
    await stopFixtureServices({
      fixtureRoot: this.directory, extensionRoot: this.extensionPath,
      storage: path.join(this.directory, "user-data/User/globalStorage/uone.personal-knowledge"),
      knowledge: path.join(this.directory, "knowledge"), home: path.join(this.directory, "home"),
    });
  }

  async applyChanges(files) {
    const backend = files.some(file => changeKind(file) === "backend");
    if (backend || !running(this.host)) {
      await this.stopHost();
      await this.build();
      this.syncHost();
      await this.startHost();
      this.onEvent("Backend restarted with saved development data. Sign in at the new URL; requests were not replayed.");
    } else {
      await runCommand(process.execPath, ["scripts/build-browser-ui.js"]);
      this.syncHost(true);
      await this.request("refresh", { chat: files.some(file => changeKind(file) === "chat-ui") });
      this.onEvent("Shared UI rebuilt and browser views refreshed.");
    }
  }

  watch() {
    const { createBoundedFileWatcher } = require("../dist/runtime/bounded-file-watcher");
    const changed = filename => {
      this.pending.add(filename);
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => { this.flush(); }, 250);
    };
    const roots = [
      ...["src", "resources", "scripts", "modules"].map(name => path.join(root, name)),
      ...["src", "browser", "compat", "compute", "domain", "experimental", "scripts"].map(name => path.join(core, name)),
      ...[root, core].flatMap(directory => ["package.json", "package-lock.json", "tsconfig.json"].map(name => path.join(directory, name))),
    ];
    const watcher = createBoundedFileWatcher(roots, {
      toEvent: filename => path.relative(root, filename), intervalMs: 1000,
      onError: error => this.onEvent(`Source watcher: ${error.message}`),
    });
    watcher.onDidCreate(changed); watcher.onDidChange(changed); watcher.onDidDelete(changed);
    this.watchers.push({ close: () => watcher.dispose() });
  }

  async flush() {
    if (this.rebuilding || this.closed) return;
    this.rebuilding = true;
    try {
      while (this.pending.size && !this.closed) {
        const files = [...this.pending]; this.pending.clear();
        try { await this.applyChanges(files); }
        catch (error) { this.onEvent(`ERROR: rebuild failed; save again after fixing it. ${error.message}`); }
      }
    } finally { this.rebuilding = false; }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.debounce);
    for (const watcher of this.watchers) watcher.close();
    await waitFor(() => !this.rebuilding, "pending rebuild", 120_000);
    try { await this.stopHost(); }
    finally {
      if (running(this.host)) this.host.kill("SIGTERM");
      if (this.log !== undefined) fs.closeSync(this.log);
      this.display?.child.kill("SIGTERM");
      this.removeRuntime();
      if (this.sourceLock !== undefined) {
        fs.closeSync(this.sourceLock); this.sourceLock = undefined;
        fs.unlinkSync(path.join(root, ".browser-development.lock"));
      }
      if (this.lock !== undefined) {
        fs.closeSync(this.lock); this.lock = undefined;
        fs.unlinkSync(path.join(this.directory, "development.lock"));
      }
      fs.rmSync(path.join(this.directory, "connection.json"), { force: true });
    }
  }
}

async function main(args = process.argv.slice(2)) {
  if (args.includes("--help")) {
    console.log("Usage: npm run dev:browser -- [--state DIRECTORY] [--open] [--no-watch] [--version VERSION]\n" +
      "Runs the real extension from source with isolated data and loopback browser access; no VSIX is installed.");
    return;
  }
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === "--open") options.open = true;
    else if (argument === "--no-watch") options.watch = false;
    else if (["--state", "--version"].includes(argument) && args[index + 1])
      options[argument === "--state" ? "directory" : "version"] = args[++index];
    else throw new Error(`Unknown or incomplete browser development option: ${argument}`);
  }
  const development = new BrowserDevelopment(options);
  let stopping = false;
  let finished;
  const done = new Promise(resolve => { finished = resolve; });
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await development.close(); }
    catch (error) { console.error(error); process.exitCode = 1; }
    finally { finished(); }
  };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  try {
    await development.start();
    development.options.onExit = () => { process.exitCode = 1; void stop(); };
    await done;
  }
  finally {
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
    await development.close();
  }
}

module.exports = { BrowserDevelopment, changeKind, isolatedEnvironment, main };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
