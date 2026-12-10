import type { ApiChatView } from "./api-chat-view";
import type { ChatControllerContext, ChatControllerRuntime } from "./chat-controller-runtime";
import type { ChatKnowledgeRetriever } from "./chat-retrieval";

export interface ChatRuntimePluginIdentity {
  readonly id: "pkm.first-party.chat-runtime";
  readonly abi: "pkm.chat.controller/v1";
  readonly version: string;
  readonly digest: string;
  readonly uiRoot: string;
  readonly presentationApplications?: readonly ("state" | "delta")[];
  readonly stateReplacementSupported?: boolean;
  readonly textCoverageSupported?: boolean;
  readonly terminalTextSupported?: boolean;
  readonly hostDialogsSupported?: boolean;
  readonly uiStateSupported?: boolean;
  readonly uiInputRecoverySupported?: boolean;
  readonly uiTransferSupported?: boolean;
  readonly uiStagingSupported?: boolean;
  readonly uiRetirementSupported?: boolean;
  readonly productionAdoptionSupported?: boolean;
  candidateReadonlySupported?: boolean;
  readonly presentationOnlySupported?: boolean;
  readonly candidateDomSupported?: boolean;
  readonly candidateUiCustodySupported?: boolean;
  readonly retirementSupported?: boolean;
}

/** Owner-installed UI boot port; not a controller, persistence or business capability. */
export interface ChatPresentationOnlyPort {
  readonly protocol: "pkm.presentation.render-only/v1";
  readonly initialState?: { readonly screen: "chat"; readonly selectedChatId?: string };
  initialize(): void | Promise<void>;
  reportError(message: string): void;
  bindUiCustody?(receive: (snapshot: import("../runtime/presentation-ui-state").UiStateSnapshot) => Promise<void>): void;
}

export interface ChatPresentationOnlyCapabilities {
  readonly protocol: ChatPresentationOnlyPort["protocol"];
  readonly mode: "presentation-only";
  initialize(): void | Promise<void>;
  bindUiCustody?: ChatPresentationOnlyPort["bindUiCustody"];
  refuse(capability: "business" | "persistence" | "navigation" | "dialog" | "source", operation?: string): never;
}

/** In-process first-party ABI. Authority and credentials remain with the admitted owner. */
export interface ChatRuntimePluginPorts {
  readonly context: ChatControllerContext;
  readonly runtime: ChatControllerRuntime;
  readonly retrieval: ChatKnowledgeRetriever;
}

/** ABI v1 legacy owner adapters. Setters, adoption and authority configuration are deliberately absent. */
export interface ChatRuntimeOwnerCapabilities {
  "knowledge-store": Pick<typeof import("../knowledge/filestore"), "getStorePath" | "noteList" | "noteGet" |
    "skillList" | "skillGet" | "paperList" | "paperGet" | "noteWorkItemCommand" | "noteWorkItemNotes" |
    "noteWorkItemsRead" | "todoBoardCreate">;
  "knowledge-storage": Pick<typeof import("../knowledge/storage"), "scriptList" | "scriptGet">;
  transactions: Pick<typeof import("../runtime/cross-process-lock"), "withCrossProcessLock" | "withCrossProcessLockSync">;
  "build-identity": Pick<typeof import("../runtime/extension-host-runtime"), "loadedExtensionBuild">;
  "application-policy": Pick<typeof import("../runtime/application-policy"), "applicationEnabled">;
  "harness-authority": Pick<typeof import("../runtime/native-harness-actions"), "recordedActionReferences" | "readHarnessActions">;
  "baseline-events": Pick<typeof import("../runtime/pkm-baseline"), "recordBaselineEvent">;
  "portal-authority": Pick<typeof import("../chatroom/portal-runtime"), "onPortalChanged" | "portalChatRemoved" |
    "portalState" | "portalToolAllowed" | "validPortalReview" | "validPortalSource">;
}

export type PortableChatController = Pick<ApiChatView, "isBusy" | "attachBrowserView" | "agentControl" |
  "setHostWriterObserver" | "runHostWriter" | "createCanonicalQueueController" | "drainManagedWriter" | "dispose" | "prepareRetirement"> & {
  readonly runtimePlugin: ChatRuntimePluginIdentity;
  readonly enrollPresentationReceipt?: ApiChatView["enrollPresentationReceipt"];
  readonly hasPresentationReceipts?: ApiChatView["hasPresentationReceipts"];
  readonly prepareBrowserAdoption?: ApiChatView["prepareBrowserAdoption"];
  readonly prepareBrowserQueueAdoption?: ApiChatView["prepareBrowserQueueAdoption"];
};

export interface ChatRuntimePluginExports {
  readonly id: "pkm.first-party.chat-runtime";
  readonly abi: "pkm.chat.controller/v1";
  readonly developmentTaskProtocol?: "pkm.development-task-execution/v1";
  readonly managerRoleProtocol?: "pkm.chat-manager-role/v1";
  create(ports: ChatRuntimePluginPorts): Omit<PortableChatController, "runtimePlugin">;
}
