import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PluginLifecycleGate, PluginLifecycleJournal, type PluginLifecycleLease } from "./plugin-lifecycle";

export interface PresentationLifecycle {
  assertCurrent(): void;
  assertSettled(): void;
  enroll(): PluginLifecycleLease;
  status(): { pending: boolean; unknown: boolean; resources: number; deny: boolean };
  retirement(transaction: string, assertTransaction: () => void): PresentationRetirementAuthority;
  cutover(transaction: string, binding: Record<string, unknown>, assertTransaction: () => void): PluginLifecycleLease;
}
export interface PresentationRetirementAuthority {
  readonly transaction: string;
  assertCurrent(): void;
  enroll(): PluginLifecycleLease;
}
const owners = new WeakMap<object, { storage: string; root: string }>();
const retirements = new WeakMap<object, PresentationLifecycle>();

export function assertPresentationRetirement(value: PresentationRetirementAuthority, lifecycle?: PresentationLifecycle): void {
  if (!lifecycle || retirements.get(value) !== lifecycle)
    throw new Error("Retirement authority belongs to another stable presentation owner.");
  value.assertCurrent();
}

export function assertPresentationLifecycle(value: PresentationLifecycle, storage: string, root: string): void {
  const owner = owners.get(value);
  if (!owner || owner.storage !== fs.realpathSync(storage) || owner.root !== fs.realpathSync(root))
    throw new Error("Presentation lifecycle requires the original stable owner and Root.");
  value.assertCurrent();
}

/** UI lifetimes belong to the stable account, not to a replaceable business generation. */
export function createPresentationLifecycle(storage: string, root: string, authority: () => void): PresentationLifecycle {
  storage = fs.realpathSync(storage); root = fs.realpathSync(root);
  const storageStat = fs.lstatSync(storage), rootStat = fs.lstatSync(root);
  const directory = path.join(storage, "presentation-custody");
  const marker = path.join(storage, "presentation-custody.json");
  const scope = createHash("sha256").update(JSON.stringify([root, rootStat.dev, rootStat.ino])).digest("hex");
  const assertDirectory = (filename: string, expected?: fs.Stats) => {
    const stat = fs.lstatSync(filename);
    const privateOwner = filename !== root || filename === storage;
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(filename) !== filename
      || expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)
      || privateOwner && process.getuid && stat.uid !== process.getuid()
      || privateOwner && process.platform !== "win32" && (stat.mode & (filename === directory ? 0o077 : 0o022)))
      throw new Error("Stable presentation custody directory identity or ownership changed.");
    return stat;
  };
  const assertRoot = () => {
    authority(); assertDirectory(storage, storageStat); assertDirectory(root, rootStat);
  };
  const sync = (filename: string) => {
    if (process.platform === "win32") return;
    const fd = fs.openSync(filename, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  };
  assertRoot();
  if (!fs.existsSync(marker)) {
    if (fs.existsSync(directory)) throw new Error("Stable presentation custody initialization is incomplete; preserve it for reconciliation.");
    fs.mkdirSync(directory, { mode: 0o700 });
    const stat = assertDirectory(directory);
    const record = { schema: "pkm.presentation.lifecycle-owner/v1", scope,
      storageDev: storageStat.dev, storageIno: storageStat.ino, directoryDev: stat.dev, directoryIno: stat.ino };
    const fd = fs.openSync(marker, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    sync(storage);
  }
  const directoryStat = assertDirectory(directory);
  const expected = { schema: "pkm.presentation.lifecycle-owner/v1", scope,
    storageDev: storageStat.dev, storageIno: storageStat.ino, directoryDev: directoryStat.dev, directoryIno: directoryStat.ino };
  const assertCurrent = () => {
    assertRoot(); assertDirectory(directory, directoryStat);
    const stat = fs.lstatSync(marker);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024
      || process.getuid && stat.uid !== process.getuid()
      || process.platform !== "win32" && (stat.mode & 0o077))
      throw new Error("Stable presentation custody owner record is unsafe.");
    const record = JSON.parse(fs.readFileSync(marker, "utf8"));
    if (Object.keys(record).sort().join() !== Object.keys(expected).sort().join()
      || Object.entries(expected).some(([key, value]) => record[key] !== value))
      throw new Error("Stable presentation custody owner or Root changed.");
  };
  assertCurrent();
  const journal = new PluginLifecycleJournal(directory);
  const pendingTransactions = () => fs.readdirSync(directory).some(name => /^(retirement|cutover)-/.test(name));
  if (journal.hasUncertainty() || pendingTransactions())
    throw new Error("Stable presentation custody has unresolved receipts; restart cannot adopt or clear them.");
  const persistence = {
    enroll(kind: Parameters<PluginLifecycleJournal["enroll"]>[0]) {
      assertCurrent();
      const lease = journal.enroll(kind);
      return { settle(outcome: "known" | "unknown") { assertCurrent(); lease.settle(outcome); } };
    },
    hasUncertainty() { assertCurrent(); return journal.hasUncertainty() || pendingTransactions(); },
    withActivation(publication: () => void) { assertCurrent(); journal.withActivation(publication); },
  };
  const gate = new PluginLifecycleGate(() => { assertCurrent(); return true; }, persistence);
  const result: PresentationLifecycle = Object.freeze({
    assertCurrent,
    enroll: () => gate.admit("resource"),
    assertSettled() {
      const permit = gate.beginActivation();
      permit.release();
    },
    status() {
      assertCurrent();
      const snapshot = gate.snapshot();
      const pending = persistence.hasUncertainty(), unknown = !!snapshot.unknownEffects, resources = snapshot.counts.resource;
      return { pending, unknown, resources, deny: pending || unknown || resources > 0 };
    },
    cutover(transaction: string, binding: Record<string, unknown>, assertTransaction: () => void) {
      assertCurrent(); assertTransaction();
      if (!/^[a-f0-9-]{36}$/.test(transaction)) throw new Error("Cutover requires its original stable transaction.");
      const filename = path.join(directory, `cutover-${transaction}.json`);
      const record = JSON.stringify({ schema: "pkm.presentation.cutover/v1", scope, transaction, binding });
      if (Buffer.byteLength(record) > 8192) throw new Error("Cutover binding exceeds its private bound.");
      const descriptor = fs.openSync(filename, "wx", 0o600);
      try { fs.writeFileSync(descriptor, record); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
      sync(directory);
      const identity = fs.lstatSync(filename), lease = result.enroll();
      let settled = false;
      return Object.freeze({ settle(outcome: "known" | "unknown") {
        assertCurrent(); assertTransaction();
        const stat = fs.lstatSync(filename);
        if (settled || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 8192
          || process.getuid && stat.uid !== process.getuid()
          || process.platform !== "win32" && (stat.mode & 0o077)
          || stat.dev !== identity.dev || stat.ino !== identity.ino || fs.readFileSync(filename, "utf8") !== record)
          throw new Error("Cutover binding changed or was already consumed.");
        settled = true; lease.settle(outcome);
        if (outcome === "known") { fs.unlinkSync(filename); sync(directory); }
      } });
    },
    retirement(transaction: string, assertTransaction: () => void) {
      if (!/^[a-f0-9-]{36}$/.test(transaction)) throw new Error("Retirement requires an exact owner transaction.");
      const filename = path.join(directory, `retirement-${transaction}.json`);
      const record = JSON.stringify({ schema: "pkm.presentation.retirement-transaction/v1", scope, transaction });
      let enrolled = false, identity: fs.Stats | undefined;
      const current = () => {
        assertCurrent(); assertTransaction();
        if (gate.snapshot().unknownEffects) throw new Error("Stable presentation custody has unknown effects.");
        if (enrolled) {
          const stat = fs.lstatSync(filename);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024
            || stat.dev !== identity!.dev || stat.ino !== identity!.ino
            || process.getuid && stat.uid !== process.getuid()
            || process.platform !== "win32" && (stat.mode & 0o077)
            || fs.readFileSync(filename, "utf8") !== record)
            throw new Error("Stable retirement transaction identity changed.");
        }
      };
      current();
      const authority = Object.freeze({ transaction, assertCurrent: current,
        enroll() {
          current();
          if (enrolled) throw new Error("Stable retirement transaction enrollment is one-use.");
          const fd = fs.openSync(filename, "wx", 0o600);
          try { fs.writeFileSync(fd, record); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
          identity = fs.lstatSync(filename); enrolled = true; sync(directory);
          const lease = result.enroll();
          return Object.freeze({ settle(outcome: "known" | "unknown") {
            current(); lease.settle(outcome);
            if (outcome === "known") { fs.unlinkSync(filename); sync(directory); }
          } });
        } });
      retirements.set(authority, result);
      return authority;
    },
  });
  owners.set(result, { storage, root });
  return result;
}
