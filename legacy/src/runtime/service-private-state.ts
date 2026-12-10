import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

export function serviceProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

export function ownedServicePath(file: string, directory = false): fs.Stats {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || directory && !stat.isDirectory()
    || process.getuid && stat.uid !== process.getuid())
    throw new Error("PKM service path is not owned by the current account or is a symbolic link.");
  return stat;
}

export function privateServiceDirectory(directory: string): void {
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  ownedServicePath(directory, true);
  if (process.platform !== "win32") fs.chmodSync(directory, 0o700);
}

export function privateServiceFile(file: string): void {
  const stat = ownedServicePath(file);
  if (!stat.isFile() || process.platform !== "win32" && (stat.mode & 0o077) !== 0)
    throw new Error("PKM service metadata/result is not a private regular file.");
}

export async function withServiceLifecycleLock<T>(directory: string, action: () => Promise<T>,
  lockName = "lifecycle.lock"): Promise<T> {
  const lock = path.join(directory, lockName), recordPath = path.join(lock, "owner.json");
  const staging = path.join(directory, `${lockName}.${randomUUID()}.tmp`);
  const nonce = randomUUID(), deadline = Date.now() + 15 * 60_000 + 30_000;
  while (true) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      fs.writeFileSync(staging, JSON.stringify({ pid: process.pid, nonce }), { mode: 0o600, flag: "wx" });
      fs.renameSync(staging, recordPath);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let stat: fs.Stats;
      try { stat = ownedServicePath(lock, true); }
      catch (failure) { if ((failure as NodeJS.ErrnoException).code === "ENOENT") continue; throw failure; }
      let owner: { pid: number; nonce: string } | undefined;
      try { privateServiceFile(recordPath); owner = JSON.parse(fs.readFileSync(recordPath, "utf8")); }
      catch (failure) { if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure; }
      if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0 && !serviceProcessAlive(owner.pid)) {
        fs.unlinkSync(recordPath);
        fs.rmdirSync(lock);
      } else if (!owner && Date.now() - stat.mtimeMs > 30_000) {
        fs.rmdirSync(lock);
      } else if (Date.now() >= deadline) throw new Error("PKM service lifecycle lock timed out.");
      else await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try { return await action(); }
  finally {
    const owner = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    if (owner.nonce !== nonce) throw new Error("PKM service lifecycle lock identity changed.");
    fs.unlinkSync(recordPath);
    fs.rmdirSync(lock);
  }
}
