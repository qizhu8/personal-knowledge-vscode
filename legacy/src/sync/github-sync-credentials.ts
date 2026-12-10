import type { GitHubSyncCredentials, GitHubSyncTarget } from "./github-sync";

export class GitHubSyncCredentialError extends Error {
  readonly phase = "authenticating";

  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "GitHubSyncCredentialError";
  }
}

export class GitHubSyncCredentialCache {
  private readonly entries = new Map<string, { account: string; credentials: Promise<GitHubSyncCredentials | undefined> }>();
  private disposed = false;

  constructor(private readonly readSecret: (targetId: string) => PromiseLike<string | undefined>, private readonly timeoutMs = 10_000) {}

  read(target: GitHubSyncTarget): Promise<GitHubSyncCredentials | undefined> {
    if (this.disposed) return Promise.reject(new GitHubSyncCredentialError("CREDENTIAL_READ_CANCELED", "Credential access stopped with the extension host. GitHub was not contacted."));
    if (target.authentication?.method !== "vscode") {
      this.invalidate(target.id);
      return Promise.resolve(undefined);
    }
    const account = JSON.stringify([target.authentication.expectedLogin.toLowerCase(), target.authentication.accountId || ""]);
    const cached = this.entries.get(target.id);
    if (cached?.account === account) return cached.credentials;
    const entry = { account, credentials: Promise.resolve<GitHubSyncCredentials | undefined>(undefined) };
    entry.credentials = readStoredGitHubSyncCredentials(() => this.readSecret(target.id), target, this.timeoutMs)
      .then(credentials => {
        if (this.entries.get(target.id) !== entry) throw new GitHubSyncCredentialError("CREDENTIAL_READ_CANCELED",
          "GitHub credentials changed during access. Retry Sync with the current account. GitHub was not contacted.");
        return credentials;
      }).catch(error => {
        if (this.entries.get(target.id) === entry) this.entries.delete(target.id);
        throw error;
      });
    this.entries.set(target.id, entry);
    return entry.credentials;
  }

  invalidate(targetId?: string): void {
    if (targetId === undefined) this.entries.clear();
    else this.entries.delete(targetId);
  }

  dispose(): void { this.disposed = true; this.invalidate(); }
}

export async function readStoredGitHubSyncCredentials(
  readSecret: () => PromiseLike<string | undefined>,
  target: GitHubSyncTarget,
  timeoutMs = 10_000,
): Promise<GitHubSyncCredentials | undefined> {
  if (target.authentication?.method !== "vscode") return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let raw: string | undefined;
  try {
    raw = await new Promise<string | undefined>((resolve, reject) => {
      timer = setTimeout(() => reject(new GitHubSyncCredentialError("CREDENTIAL_READ_TIMEOUT",
        "The executing VS Code host's credential channel did not respond in time. GitHub was not contacted. See Sync status to check whether an automatic retry is scheduled.")), timeoutMs);
      // A late RPC result must not resume a timed-out synchronization.
      Promise.resolve().then(readSecret).then(resolve, reject);
    });
  } catch (error) {
    if (error instanceof GitHubSyncCredentialError) throw error;
    const canceled = error instanceof Error && /^(Canceled|Cancelled|CancellationError)$/i.test(error.name)
      || error instanceof Error && /^(Canceled|Cancelled)$/i.test(error.message);
    throw new GitHubSyncCredentialError(canceled ? "CREDENTIAL_READ_CANCELED" : "CREDENTIAL_READ_FAILED",
      canceled
        ? "The executing VS Code host canceled credential access. Reopen that VS Code window and retry Sync. GitHub was not contacted."
        : "Could not read the executing VS Code host's credential storage. Reopen that VS Code window and retry Sync. GitHub was not contacted.");
  } finally { clearTimeout(timer); }
  if (!raw) throw new GitHubSyncCredentialError("CREDENTIAL_MISSING",
    `No saved GitHub credential. Use Test Account to reconnect ${target.authentication.expectedLogin}.`);
  let stored: unknown;
  try { stored = JSON.parse(raw); }
  catch { throw new GitHubSyncCredentialError("CREDENTIAL_INVALID", "The saved GitHub credential is invalid. Reconnect using Test Account."); }
  if (!stored || typeof stored !== "object" || !("accessToken" in stored) || typeof stored.accessToken !== "string" || !stored.accessToken
    || !("accountLabel" in stored) || typeof stored.accountLabel !== "string") {
    throw new GitHubSyncCredentialError("CREDENTIAL_INVALID", "The saved GitHub credential is invalid. Reconnect using Test Account.");
  }
  if (stored.accountLabel.toLowerCase() !== target.authentication.expectedLogin.toLowerCase()) {
    throw new GitHubSyncCredentialError("CREDENTIAL_ACCOUNT_MISMATCH",
      `The saved GitHub account does not match ${target.authentication.expectedLogin}. Reconnect using Test Account.`);
  }
  return { accessToken: stored.accessToken };
}
