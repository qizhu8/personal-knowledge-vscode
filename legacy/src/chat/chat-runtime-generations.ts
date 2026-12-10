import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { verifyChatRuntimePlugin } from "./chat-runtime-plugin-loader";
import { withCrossProcessLockSync } from "../runtime/cross-process-lock";
import { PluginLifecycleJournal } from "../runtime/plugin-lifecycle";

interface Selection { schema: "pkm.chat.runtime-selection/v1"; root: string; digest: string; revision: number }

/** Separately reviewed private generations; the bundled payload is never modified or excluded. */
export class ChatRuntimeGenerations {
  readonly directory: string;
  readonly publication: PluginLifecycleJournal;
  private readonly identity: fs.Stats;
  constructor(private readonly storage: string, private readonly root: string, private readonly authorize: () => void) {
    this.authorize();
    this.directory = path.join(storage, "chat-runtime-generations");
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.identity = fs.lstatSync(this.directory);
    this.assertCurrent();
    this.sync(this.storage);
    this.publication = new PluginLifecycleJournal(this.directory);
  }
  private assertCurrent(): void {
    this.authorize();
    const stat = fs.lstatSync(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(this.directory) !== this.directory
      || stat.dev !== this.identity.dev || stat.ino !== this.identity.ino
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o077))
      throw new Error("The independently reviewed generation owner changed.");
  }
  private locked<T>(work: () => T): T {
    this.assertCurrent();
    return withCrossProcessLockSync(path.join(this.directory, "selection.lock"), "Chat runtime publication", () => {
      this.assertCurrent(); return work();
    }, { rejectAbandoned: true });
  }
  private write(filename: string, value: unknown): void {
    const entry = `${filename}.${randomUUID()}.entry`, descriptor = fs.openSync(entry, "wx", 0o600);
    try { fs.writeFileSync(descriptor, JSON.stringify(value)); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
    try { fs.renameSync(entry, filename); this.sync(); }
    finally { fs.rmSync(entry, { force: true }); }
  }
  private sync(directory = this.directory): void {
    if (process.platform === "win32") return;
    const descriptor = fs.openSync(directory, "r");
    try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  }
  selection(): Selection | undefined {
    this.assertCurrent();
    if (this.publication.hasUncertainty()) throw new Error("Chat runtime publication is uncertain; explicit reconciliation is required.");
    return this.readPublishedSelection();
  }
  private readPublishedSelection(): Selection | undefined {
    this.assertCurrent();
    const filename = path.join(this.directory, "current.json");
    let stat: fs.Stats;
    try { stat = fs.lstatSync(filename); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o077))
      throw new Error("Unsafe Chat runtime publication record.");
    const selected = JSON.parse(fs.readFileSync(filename, "utf8")) as Selection;
    if (!selected || Object.keys(selected).sort().join() !== "digest,revision,root,schema"
      || selected.schema !== "pkm.chat.runtime-selection/v1" || selected.root !== this.root
      || !/^[a-f0-9]{64}$/.test(selected.digest) || !Number.isSafeInteger(selected.revision) || selected.revision < 1)
      throw new Error("Invalid owner-bound Chat runtime publication record.");
    return selected;
  }
  resolve(digest: string) {
    this.assertCurrent();
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("An exact independently approved manifest digest is required.");
    const approvalPath = path.join(this.directory, `${digest}.approved.json`);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(approvalPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new Error("Generation has not been separately staged and approved for this owner.");
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o077))
      throw new Error("Unsafe independently approved generation record.");
    const approval = JSON.parse(fs.readFileSync(approvalPath, "utf8"));
    if (!approval || typeof approval !== "object" || Object.keys(approval).sort().join() !== "digest,root,schema"
      || approval.schema !== "pkm.chat.runtime-approval/v1" || approval.root !== this.root || approval.digest !== digest)
      throw new Error("This generation was not separately approved for the current authority owner.");
    const directory = path.join(this.directory, digest), verified = verifyChatRuntimePlugin(directory);
    if (verified.identity.digest !== digest) throw new Error("The independently approved generation changed.");
    return { directory, ...verified };
  }
  stage(source: string, digest: string) {
    return this.locked(() => {
      if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Approve an exact manifest digest before staging executable code.");
      const reviewed = verifyChatRuntimePlugin(source);
      if (reviewed.identity.digest !== digest) throw new Error("The requested bytes do not match the independently approved digest.");
      this.assertCurrent(); reviewed.assertCurrent();
      const target = path.join(this.directory, digest);
      if (!fs.existsSync(target)) {
        const entry = path.join(this.directory, `staging-${randomUUID()}`);
        fs.mkdirSync(entry, { mode: 0o700 }); fs.mkdirSync(path.join(entry, "ui"), { mode: 0o700 });
        try {
          for (const [name, bytes] of reviewed.bytes) {
            const descriptor = fs.openSync(path.join(entry, name), "wx", 0o600);
            try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); }
            finally { fs.closeSync(descriptor); }
          }
          this.sync(path.join(entry, "ui")); this.sync(entry);
          this.assertCurrent(); fs.renameSync(entry, target); this.sync();
        } finally { fs.rmSync(entry, { recursive: true, force: true }); }
      }
      const verified = verifyChatRuntimePlugin(target);
      if (verified.identity.digest !== digest) throw new Error("Staged generation bytes changed before approval.");
      this.write(path.join(this.directory, `${digest}.approved.json`), {
        schema: "pkm.chat.runtime-approval/v1", root: this.root, digest,
      });
      return this.resolve(digest).identity;
    });
  }
  /** Private owner capability: publication has happened, but readiness is not yet finalized. */
  publishPending(digest: string, revision: number, commit: () => void) {
    return this.locked(() => {
      if (this.publication.hasUncertainty()) throw new Error("An earlier publication remains uncertain; no retry is safe.");
      if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(revision + 1))
        throw new Error("An exact supported publication revision is required.");
      const current = this.selection();
      if ((current?.revision || 0) !== revision) throw new Error("The Chat runtime publication revision changed.");
      this.resolve(digest).assertCurrent();
      const receipt = this.publication.enroll("effect");
      const retainUnknown = () => {
        try { receipt.settle("unknown"); }
        catch { /* The original pending journal entry must still deny, even if its update failed. */ }
        let denied = false;
        try { denied = this.publication.hasUncertainty(); }
        catch { /* An unavailable probe still requires an attempt to retain durable denial. */ }
        if (!denied) this.publication.enroll("effect").settle("unknown");
      };
      try {
        this.write(path.join(this.directory, "current.json"), {
          schema: "pkm.chat.runtime-selection/v1", root: this.root, digest, revision: revision + 1,
        } satisfies Selection);
        const result: unknown = commit();
        if (result && (typeof result === "object" || typeof result === "function") && "then" in result)
          throw new Error("Controller publication must be synchronous; defer document acknowledgement to publication finalization.");
      } catch (error) { retainUnknown(); throw error; }
      let phase: "published-pending-finalization" | "finalized" | "unknown" = "published-pending-finalization";
      let settling = false;
      const assertPending = () => {
        if (settling || phase !== "published-pending-finalization")
          throw new Error("Publication finalization is one-use and no longer pending.");
      };
      return Object.freeze({
        schema: "pkm.chat.runtime-publication/v1" as const, digest, revision: revision + 1,
        get phase() { return phase; },
        finalize: () => {
          assertPending(); settling = true;
          try {
            this.locked(() => {
              const selected = this.readPublishedSelection();
              if (!selected || selected.digest !== digest || selected.revision !== revision + 1)
                throw new Error("Published runtime selection changed before finalization.");
              this.resolve(digest).assertCurrent();
              receipt.settle("known");
              if (this.publication.hasUncertainty())
                throw new Error("Runtime publication finalization found unresolved owner receipts.");
              phase = "finalized";
            });
          } catch (error) {
            phase = "unknown";
            retainUnknown();
            throw error;
          }
        },
        fail: () => {
          assertPending(); settling = true; phase = "unknown";
          retainUnknown();
        },
      });
    });
  }
  publish(digest: string, revision: number, commit: () => void): void {
    this.publishPending(digest, revision, commit).finalize();
  }
}
