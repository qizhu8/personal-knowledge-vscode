export const accountApplicationConfigurationKeys = [
  "aiModel", "aiEndpoint", "apiChatProvider", "apiChatCapabilityProfile", "apiChatActivityCreditLimit",
  "apiChatModelProfiles", "apiChatModels", "apiChatMaxToolRounds", "apiChatTimeoutSeconds",
  "apiChatLoopReviewMinutes", "apiChatActivityReviewMinutes", "uiLanguage", "chatMemoryModel", "chatMemoryThinkingBudget",
  "chatMemoryCapacityMB", "aiAzureApiVersion", "enabledApplications",
] as const;

export const accountApplicationSecretKey = (key: string) => key === "personalKnowledge.aiApiKey"
  || /^personalKnowledge\.apiChatMcp\.[a-zA-Z0-9_-]{1,128}$/.test(key);

export interface AccountCredentialRequest {
  type: "account-credential";
  bridgeId: string;
  id: string;
  operation: "store" | "delete";
  key: string;
  value?: string;
}
export const accountNativeCapabilities = ["models", "editor-context", "debug-inspection"] as const;

export type AccountPublicMcpDefinition = { enabled: false; reason: "disabled" | "review-required" } | {
  enabled: true; command: string; args: string[]; env: Record<string, string>; version: string;
};
