import * as fs from "node:fs";
import * as path from "node:path";
import { AutomaticActionTrustAuthority, type ActionInvocationConsent } from "./action-trust-authority";
import { canonicalJson } from "../workflows/workflow-contracts";

/** An exact reviewed invocation, not workspace trust or a JSON-supplied approval flag. */
export async function withAccountActionInvocation<T>(options: {
  root: string; actionId: string; contentHash: string; invocation: ActionInvocationConsent;
  assertCurrent(): void; execute(): Promise<T>;
}): Promise<T> {
  options.assertCurrent();
  const filename = path.join(options.root, ".pkm/state/actions/host-authority.json");
  if (fs.existsSync(filename)) throw new Error("Another canonical Action authority already owns this Root; no endpoint was replaced.");
  let live = true, consumed = false;
  const authority = new AutomaticActionTrustAuthority({
    storePath: () => options.root,
    isTrusted: () => { try { options.assertCurrent(); return live; } catch { return false; } },
    enabled: () => live,
    prepare: async () => { throw new Error("An invocation consent cannot admit or automatically trust an Action revision."); },
    authorizeEffects: async (actionId, contentHash, _context, invocation) => {
      options.assertCurrent();
      if (!live || consumed || actionId !== options.actionId || contentHash !== options.contentHash
        || !invocation || canonicalJson(invocation) !== canonicalJson(options.invocation)) return false;
      consumed = true;
      return true;
    },
  });
  try {
    await authority.start();
    options.assertCurrent();
    return await options.execute();
  } finally { live = false; await authority.dispose(); }
}
