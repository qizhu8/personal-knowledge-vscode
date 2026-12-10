import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { withCrossProcessLockSync } from "./cross-process-lock";

export type PluginLifecycleKind = "work" | "request" | "resource" | "effect";
export interface PluginLifecycleSnapshot {
  readonly counts: Readonly<Record<PluginLifecycleKind, number>>;
  readonly activating: boolean;
  readonly unknownEffects?: string;
  readonly coverage: "enrolled-local-work-only";
}
export class PluginLifecycleBlockedError extends Error {
  constructor(readonly reason: "busy" | "activating" | "unknown-effects" | "authority", readonly snapshot: PluginLifecycleSnapshot) {
    super(`Plugin lifecycle ${reason}: activation requires authorized, settled enrolled work with known effects.`);
    this.name = "PluginLifecycleBlockedError";
  }
}
export interface PluginLifecycleLease {
  settle(outcome: "known" | "unknown"): void;
}
export interface PluginLifecyclePersistence {
  enroll(kind: PluginLifecycleKind): PluginLifecycleLease;
  hasUncertainty(): boolean;
  withActivation(publication: () => void): void;
}
export interface PluginActivationPermit {
  /** The selection publication must be synchronous; preparation belongs before commit. */
  commit(publication: () => void): void;
  release(): void;
}

/** A local admission fence, not proof of global quiescence or durable task migration. */
export class PluginLifecycleGate {
  private readonly counts: Record<PluginLifecycleKind, number> = { work: 0, request: 0, resource: 0, effect: 0 };
  private activating = false;
  private unknownEffects?: string;

  constructor(private readonly isAuthorized: () => boolean, private readonly persistence?: PluginLifecyclePersistence) {}

  snapshot(): PluginLifecycleSnapshot {
    return Object.freeze({ counts: Object.freeze({ ...this.counts }), activating: this.activating,
      ...(this.unknownEffects ? { unknownEffects: this.unknownEffects } : {}), coverage: "enrolled-local-work-only" });
  }

  private reject(reason: PluginLifecycleBlockedError["reason"]): never {
    throw new PluginLifecycleBlockedError(reason, this.snapshot());
  }

  private assertAuthority(): void {
    if (!this.isAuthorized()) this.reject("authority");
  }

  admit(kind: PluginLifecycleKind): PluginLifecycleLease {
    this.assertAuthority();
    if (this.activating) this.reject("activating");
    if (!Object.prototype.hasOwnProperty.call(this.counts, kind)) throw new Error("Unknown plugin lifecycle enrollment kind.");
    let receipt: PluginLifecycleLease | undefined;
    try { receipt = this.persistence?.enroll(kind); }
    catch (error) {
      this.unknownEffects ||= "Owner lifecycle persistence failed; explicit reconciliation is required.";
      throw error;
    }
    this.counts[kind]++;
    let settled = false;
    return Object.freeze({ settle: (outcome: "known" | "unknown") => {
      if (outcome !== "known" && outcome !== "unknown") throw new Error("Invalid plugin lifecycle settlement.");
      if (settled) return;
      settled = true;
      if (outcome === "unknown") this.unknownEffects ||= `An enrolled ${kind} settled without a known effect outcome; explicit reconciliation is required.`;
      try { receipt?.settle(outcome); }
      catch (error) {
        this.unknownEffects ||= "Owner lifecycle persistence failed; explicit reconciliation is required.";
        throw error;
      } finally { this.counts[kind]--; }
    } });
  }

  private assertSettled(): void {
    this.assertAuthority();
    if (this.unknownEffects) this.reject("unknown-effects");
    if (Object.values(this.counts).some(count => count !== 0)) this.reject("busy");
    try {
      if (this.persistence?.hasUncertainty())
        this.unknownEffects = "Owner lifecycle journal contains an unresolved receipt; explicit reconciliation is required.";
    } catch (error) {
      this.unknownEffects ||= "Owner lifecycle journal is unavailable or invalid; explicit reconciliation is required.";
      throw error;
    }
    if (this.unknownEffects) this.reject("unknown-effects");
  }

  beginActivation(): PluginActivationPermit {
    this.assertAuthority();
    if (this.activating) this.reject("activating");
    this.assertSettled();
    this.activating = true;
    let released = false, committed = false;
    return Object.freeze({
      commit: (publication: () => void) => {
        if (released || committed) throw new Error("Plugin activation permit is no longer usable.");
        const publish = () => {
          this.assertSettled();
          committed = true;
          const result: unknown = publication();
          if (result && (typeof result === "object" || typeof result === "function") && "then" in result) {
            this.unknownEffects ||= "Asynchronous plugin publication has an unknown outcome; explicit reconciliation is required.";
            throw new Error("Plugin activation publication must be synchronous.");
          }
        };
        if (this.persistence) {
          try { this.persistence.withActivation(publish); }
          catch (error) {
            if (!(error instanceof PluginLifecycleBlockedError))
              this.unknownEffects ||= "Owner lifecycle publication failed; explicit reconciliation is required.";
            throw error;
          }
        } else publish();
      },
      release: () => {
        if (released) return;
        released = true;
        this.activating = false;
      },
    });
  }
}

interface LifecycleReceipt {
  schema: "pkm.plugin.lifecycle-receipt/v1";
  scope: string;
  receipt: string;
  kind: PluginLifecycleKind;
  outcome: "pending" | "unknown";
}
interface LifecycleJournalOwner {
  schema: "pkm.plugin.lifecycle-owner/v1";
  scope: string;
  directoryDev: number;
  directoryIno: number;
}

/** Pending admission receipts survive failures to publish an unknown outcome.
 * Only the live lease may remove its own successfully settled receipt. Existing
 * receipts never gain a new lease on restart and cannot be automatically cleared. */
export class PluginLifecycleJournal implements PluginLifecyclePersistence {
  private readonly identity: fs.Stats;
  private readonly scope: string;
  private readonly directory: string;
  private readonly ownerFile: string;
  private locking = false;

  constructor(private readonly root: string) {
    this.identity = fs.lstatSync(root);
    this.assertRoot();
    this.scope = createHash("sha256").update(JSON.stringify([root, this.identity.dev, this.identity.ino])).digest("hex");
    this.directory = path.join(root, "lifecycle-receipts");
    this.ownerFile = path.join(root, "lifecycle-journal.json");
  }

  private assertRoot(): void {
    const stat = fs.lstatSync(this.root);
    if (fs.realpathSync(this.root) !== this.root || !stat.isDirectory() || stat.isSymbolicLink()
      || stat.dev !== this.identity.dev || stat.ino !== this.identity.ino
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o022))
      throw new Error("Plugin lifecycle journal owner scope changed or is unsafe.");
  }

  private assertDirectory(): void {
    const stat = fs.lstatSync(this.directory);
    if (fs.realpathSync(this.directory) !== this.directory || !stat.isDirectory() || stat.isSymbolicLink()
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o077))
      throw new Error("Plugin lifecycle receipt directory is unsafe.");
  }

  private locked<T>(operation: () => T): T {
    this.assertRoot();
    if (this.locking) return operation();
    return withCrossProcessLockSync(path.join(this.root, "lifecycle-receipts.lock"), "PKM plugin lifecycle receipts", () => {
      this.assertRoot();
      this.locking = true;
      try { return operation(); }
      finally { this.locking = false; }
    }, { rejectAbandoned: true });
  }

  private read(filename: string): LifecycleReceipt {
    const stat = fs.lstatSync(filename);
    if (fs.realpathSync(filename) !== filename || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
      || stat.size > 1024 || process.getuid && stat.uid !== process.getuid()
      || process.platform !== "win32" && (stat.mode & 0o077)) throw new Error("Unsafe plugin lifecycle receipt.");
    let value: LifecycleReceipt;
    try { value = JSON.parse(fs.readFileSync(filename, "utf8")); }
    catch { throw new Error("Corrupt plugin lifecycle receipt; preserve it for reconciliation."); }
    if (!value || Object.keys(value).sort().join() !== "kind,outcome,receipt,schema,scope"
      || value.schema !== "pkm.plugin.lifecycle-receipt/v1" || value.scope !== this.scope
      || !/^[a-f0-9-]{36}$/.test(value.receipt) || !["work", "request", "resource", "effect"].includes(value.kind)
      || !["pending", "unknown"].includes(value.outcome)
      || path.basename(filename) !== `${value.receipt}.json`)
      throw new Error("Invalid plugin lifecycle receipt owner binding; preserve it for reconciliation.");
    return value;
  }

  private entries(): string[] {
    let owner: LifecycleJournalOwner;
    try { fs.lstatSync(this.ownerFile); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        try { fs.lstatSync(this.directory); }
        catch (directoryError) {
          if ((directoryError as NodeJS.ErrnoException).code === "ENOENT") return [];
          throw directoryError;
        }
        throw new Error("Plugin lifecycle journal owner record is missing; preserve receipts for reconciliation.");
      }
      throw error;
    }
    const ownerStat = fs.lstatSync(this.ownerFile);
    if (fs.realpathSync(this.ownerFile) !== this.ownerFile || !ownerStat.isFile() || ownerStat.isSymbolicLink()
      || ownerStat.nlink !== 1 || ownerStat.size > 1024 || process.getuid && ownerStat.uid !== process.getuid()
      || process.platform !== "win32" && (ownerStat.mode & 0o077)) throw new Error("Unsafe plugin lifecycle journal owner record.");
    try { owner = JSON.parse(fs.readFileSync(this.ownerFile, "utf8")); }
    catch { throw new Error("Corrupt plugin lifecycle journal owner record; preserve it for reconciliation."); }
    if (!owner || Object.keys(owner).sort().join() !== "directoryDev,directoryIno,schema,scope"
      || owner.schema !== "pkm.plugin.lifecycle-owner/v1" || owner.scope !== this.scope)
      throw new Error("Invalid plugin lifecycle journal owner binding.");
    this.assertDirectory();
    const directoryStat = fs.lstatSync(this.directory);
    if (owner.directoryDev !== directoryStat.dev || owner.directoryIno !== directoryStat.ino)
      throw new Error("Plugin lifecycle receipt directory identity changed; explicit reconciliation is required.");
    const entries = fs.readdirSync(this.directory);
    if (entries.length > 1024) throw new Error("Plugin lifecycle receipt journal exceeds its bound.");
    for (const entry of entries) {
      if (!/^[a-f0-9-]{36}\.json$/.test(entry)) throw new Error("Plugin lifecycle journal has an incomplete or invalid receipt.");
      this.read(path.join(this.directory, entry));
    }
    return entries;
  }

  private write(filename: string, value: LifecycleReceipt | LifecycleJournalOwner): void {
    const descriptor = fs.openSync(filename, "wx", 0o600);
    try { fs.writeFileSync(descriptor, JSON.stringify(value)); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
  }

  hasUncertainty(): boolean { return this.locked(() => this.entries().length !== 0); }
  withActivation(publication: () => void): void { this.locked(publication); }

  private syncDirectory(directory: string): void {
    if (process.platform === "win32") return;
    const descriptor = fs.openSync(directory, "r");
    try { fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
  }

  enroll(kind: PluginLifecycleKind): PluginLifecycleLease {
    const receipt = randomUUID();
    const filename = path.join(this.directory, `${receipt}.json`);
    const value: LifecycleReceipt = { schema: "pkm.plugin.lifecycle-receipt/v1", scope: this.scope, receipt, kind, outcome: "pending" };
    this.locked(() => {
      if (this.entries().length >= 1024) throw new Error("Plugin lifecycle receipt journal is full.");
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.assertDirectory();
      if (!fs.existsSync(this.ownerFile)) {
        const directoryStat = fs.lstatSync(this.directory);
        this.write(this.ownerFile, { schema: "pkm.plugin.lifecycle-owner/v1", scope: this.scope,
          directoryDev: directoryStat.dev, directoryIno: directoryStat.ino });
        this.syncDirectory(this.root);
      }
      this.write(filename, value);
      this.syncDirectory(this.directory);
      this.syncDirectory(this.root);
    });
    let settled = false;
    return Object.freeze({ settle: (outcome: "known" | "unknown") => {
      if (settled) return;
      if (outcome !== "known" && outcome !== "unknown") throw new Error("Invalid plugin lifecycle receipt settlement.");
      this.locked(() => {
        this.assertDirectory();
        this.entries();
        const current = this.read(filename);
        if (current.outcome !== "pending" || current.kind !== kind)
          throw new Error("Plugin lifecycle receipt changed; explicit reconciliation is required.");
        if (outcome === "known") fs.unlinkSync(filename);
        else {
          const pending = path.join(this.directory, `${receipt}.pending`);
          // On any failure preserve both the original pending receipt and an incomplete update.
          this.write(pending, { ...value, outcome: "unknown" });
          this.assertRoot();
          fs.renameSync(pending, filename);
          this.syncDirectory(this.directory);
        }
        settled = true;
      });
    } });
  }
}


