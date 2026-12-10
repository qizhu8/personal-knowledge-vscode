import * as filesystem from "node:fs/promises";
import * as paths from "node:path";

export interface LinuxProcessAccessPin { pid: number; uid: number; startTimeTicks: string; }
export type LinuxProcessRootAccess = "gone" | "clear" | "root-working-directory" | "writable-root-handle";

// Also executed by the fixed-source privileged observer; keep dependencies explicit.
export async function readLinuxProcessRootAccess(root: string, pin: LinuxProcessAccessPin,
  io = filesystem, path = paths): Promise<LinuxProcessRootAccess> {
  const changed = () => Object.assign(new Error("Process identity or descriptors changed during inspection."),
    { code: "PROCESS_CHANGED" });
  if (!Number.isSafeInteger(pin.pid) || pin.pid <= 0 || !Number.isSafeInteger(pin.uid)
    || pin.uid < 0 || !/^\d+$/.test(pin.startTimeTicks)) throw changed();
  const directory = `/proc/${pin.pid}`;
  const gone = (error: unknown) => !!error && typeof error === "object" && "code" in error
    && ["ENOENT", "ESRCH"].includes(String(error.code));
  const within = (value: string) => {
    const target = value.replace(/ \(deleted\)$/, "");
    if (!path.isAbsolute(target)) return false;
    const relative = path.relative(root, path.resolve(target));
    return relative === "" || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const assertPin = async () => {
    const owner = await io.stat(directory);
    if (owner.uid !== pin.uid) throw changed();
    const [status, value] = await Promise.all([
      io.readFile(`${directory}/status`, "utf8"), io.readFile(`${directory}/stat`, "utf8"),
    ]);
    const close = value.lastIndexOf(")");
    if (owner.uid !== pin.uid || Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]) !== pin.uid
      || close < 0 || value.slice(close + 1).trim().split(/\s+/)[19] !== pin.startTimeTicks) throw changed();
  };
  try {
    await assertPin();
    const cwd = await io.readlink(`${directory}/cwd`);
    let result: LinuxProcessRootAccess = within(cwd) ? "root-working-directory" : "clear";
    if (result === "clear") {
      const descriptors = await io.readdir(`${directory}/fd`);
      if (descriptors.length > 4096) throw Object.assign(new Error("Process descriptor inventory exceeds its bounded limit."),
        { code: "LEGACY_WRITER_INVENTORY_UNAVAILABLE" });
      for (const descriptor of descriptors) {
        try {
          const file = `${directory}/fd/${descriptor}`, target = await io.readlink(file);
          if (!within(target)) continue;
          const info = await io.readFile(`${directory}/fdinfo/${descriptor}`, "utf8");
          const flags = /^flags:\s+([0-7]+)/m.exec(info);
          if (!flags || await io.readlink(file) !== target) throw changed();
          if ((Number.parseInt(flags[1]!, 8) & 3) !== 0) { result = "writable-root-handle"; break; }
        } catch (error) {
          if (!gone(error)) throw error;
        }
      }
    }
    if (await io.readlink(`${directory}/cwd`) !== cwd) throw changed();
    await assertPin();
    return result;
  } catch (error) {
    if (!gone(error)) throw error;
    try { await io.stat(directory); }
    catch (confirmation) { if (gone(confirmation)) return "gone"; throw confirmation; }
    throw error;
  }
}
