import { runAccountBackend } from "./account-backend";

if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== "--account-backend") throw new Error("Private account Backend bootstrap required.");
  void runAccountBackend(process.argv[3]).catch(error => {
    console.error("PKM_ACCOUNT_BACKEND_START_FAILED", error instanceof Error ? error.message : "Unknown failure.");
    process.exitCode = 1;
  });
}
