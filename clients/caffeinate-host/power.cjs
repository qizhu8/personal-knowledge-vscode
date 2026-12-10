const { spawn } = require("node:child_process");

const ready = "PKM_CAFFEINATE_READY";
const waitForPipe = `process.stdout.write("${ready}\\n");process.stdin.resume();process.stdin.on("end",()=>process.exit(0));`;
const windowsRequest = `
$ErrorActionPreference = "Stop";
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PKMPower {
  [StructLayout(LayoutKind.Sequential)]
  public struct Reason { public uint Version; public uint Flags; public IntPtr Text; }
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr PowerCreateRequest(ref Reason reason);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool PowerSetRequest(IntPtr handle, int type);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool PowerClearRequest(IntPtr handle, int type);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
}
'@
$text = [Runtime.InteropServices.Marshal]::StringToHGlobalUni("PKM Chat Caffeinate");
$handle = [IntPtr]::Zero;
try {
  $reason = New-Object PKMPower+Reason; $reason.Version = 0; $reason.Flags = 1; $reason.Text = $text;
  $handle = [PKMPower]::PowerCreateRequest([ref]$reason);
  if ($handle -eq [IntPtr]::Zero -or $handle -eq [IntPtr](-1)) { throw "PowerCreateRequest failed" }
  if (-not [PKMPower]::PowerSetRequest($handle, 1)) { throw "PowerSetRequest failed" }
  [Console]::Out.WriteLine("${ready}");
  while ($null -ne [Console]::In.ReadLine()) {}
} finally {
  if ($handle -ne [IntPtr]::Zero -and $handle -ne [IntPtr](-1)) {
    if (-not [PKMPower]::PowerClearRequest($handle, 1)) { [Console]::Error.WriteLine("PowerClearRequest failed"); }
    if (-not [PKMPower]::CloseHandle($handle)) { [Console]::Error.WriteLine("CloseHandle failed"); }
  }
  [Runtime.InteropServices.Marshal]::FreeHGlobal($text);
}
`;

/** @param {NodeJS.Platform} platform */
function powerCommand(platform, node = process.execPath) {
  if (platform === "darwin") return { file: "/usr/bin/caffeinate", args: ["-i", node, "-e", waitForPipe] };
  if (platform === "linux") return { file: "systemd-inhibit",
    args: ["--what=idle:sleep", "--mode=block", "--who=PKM Chat", "--why=PKM Caffeinate", node, "-e", waitForPipe] };
  if (platform === "win32") return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", windowsRequest] };
  throw new Error(`Local PKM Caffeinate is unsupported on ${platform}.`);
}

/** @typedef {{release():Promise<void>}} Holder */
/** @param {(error:Error)=>void} onLost @returns {Promise<Holder>} */
function startInhibitor(onLost, platform = process.platform, spawnProcess = spawn) {
  const command = powerCommand(platform);
  return new Promise((resolve, reject) => {
    const child = spawnProcess(command.file, command.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let confirmed = false, releasing = false, output = "", diagnostics = "";
    let finish = () => {};
    /** @type {Promise<void>} */
    const exited = new Promise(done => { finish = done; });
    const timer = setTimeout(() => {
      releasing = true;
      child.stdin.end();
      child.kill("SIGTERM");
      reject(new Error("Local Caffeinate did not confirm a sleep inhibitor within 5 seconds."));
    }, 5000);
    child.stderr.on("data", data => { diagnostics = (diagnostics + data.toString()).slice(-2000); });
    child.stdin.on("error", error => {
      clearTimeout(timer);
      if (confirmed) onLost(error); else reject(error);
      child.kill("SIGTERM");
    });
    child.once("error", error => { clearTimeout(timer); finish(); reject(error); });
    child.once("exit", (code, signal) => {
      clearTimeout(timer); finish();
      const error = new Error(`Local Caffeinate exited (${code ?? signal}). ${diagnostics}`);
      if (!confirmed) reject(error);
      else if (!releasing || code !== 0) onLost(error);
    });
    child.stdout.on("data", data => {
      output = (output + data.toString()).slice(-256);
      if (confirmed || releasing || !output.split(/\r?\n/).includes(ready)) return;
      confirmed = true; clearTimeout(timer);
      resolve({ async release() { releasing = true; child.stdin.end(); await exited; } });
    });
  });
}

class LocalCaffeinate {
  /** @param {(error:unknown)=>void} report @param {(holding:boolean)=>void} changed */
  constructor(report, changed, start = startInhibitor) {
    this.report = report; this.changed = changed; this.start = start;
    this.desired = false; this.failed = false;
    /** @type {Holder|undefined} */
    this.holder = undefined;
    /** @type {Promise<void>|undefined} */
    this.pumping = undefined;
  }
  /** @param {boolean} desired */
  request(desired, retry = false) {
    this.desired = desired;
    if (!desired || retry) this.failed = false;
    if (!this.pumping) this.pumping = Promise.resolve().then(() => this.pump()).finally(() => {
      this.pumping = undefined;
      if (this.desired !== !!this.holder && !(this.desired && this.failed)) void this.request(this.desired);
    });
    return this.pumping;
  }
  async pump() {
    while (this.desired !== !!this.holder && !(this.desired && this.failed)) {
      try {
        if (this.desired) {
          this.holder = await this.start(error => {
            this.holder = undefined; this.failed = true; this.report(error); this.changed(false);
          });
          this.changed(true);
        } else {
          const holder = this.holder;
          if (!holder) break;
          await holder.release(); this.holder = undefined; this.changed(false);
        }
      } catch (error) { this.failed = true; this.report(error); break; }
    }
  }
  dispose() { return this.request(false); }
}

module.exports = { LocalCaffeinate, powerCommand, startInhibitor };
