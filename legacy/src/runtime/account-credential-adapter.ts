import { randomUUID } from "node:crypto";
import type { SecretStorage } from "vscode";
import type { AccountBackendChild } from "./account-backend";
import { accountApplicationRequest } from "./account-application-client";
import { accountApplicationSecretKey, type AccountCredentialRequest } from "./account-application-protocol";

/** Call only after explicit adapter review, including a persisted native-client review. */
export async function attachReviewedAccountCredentials(child: AccountBackendChild, secrets: SecretStorage,
  assertCurrent: () => void): Promise<{ dispose(): Promise<void> }> {
  assertCurrent();
  const bridgeId = randomUUID();
  const initial: Record<string, string> = {};
  const key = await secrets.get("personalKnowledge.aiApiKey");
  assertCurrent();
  if (key) initial["personalKnowledge.aiApiKey"] = key;
  const receive = (message: AccountCredentialRequest) => {
    if (message?.type !== "account-credential" || message.bridgeId !== bridgeId) return;
    void (async () => {
      let ok = false;
      try {
        assertCurrent();
        if (!accountApplicationSecretKey(message.key)) throw new Error("Unsupported account credential key.");
        if (message.operation === "store" && typeof message.value === "string" && message.value.length <= 65536)
          await secrets.store(message.key, message.value);
        else if (message.operation === "delete") await secrets.delete(message.key);
        else throw new Error("Unsupported account credential operation.");
        ok = true;
      } catch {
        console.error("PKM_ACCOUNT_CREDENTIAL_PERSISTENCE_UNCONFIRMED");
      }
      try { await accountApplicationRequest(child, "credential-result", { bridgeId, id: message.id, ok, requestId: message.id }); }
      catch { console.error("PKM_ACCOUNT_CREDENTIAL_ACKNOWLEDGEMENT_UNCONFIRMED"); }
    })();
  };
  child.on("message", receive);
  try { await accountApplicationRequest(child, "credential-attach", { bridgeId, initial }); }
  catch (error) { child.off("message", receive); throw error; }
  return {
    async dispose() {
      child.off("message", receive);
      if (child.connected) await accountApplicationRequest(child, "credential-detach", { bridgeId });
    },
  };
}
