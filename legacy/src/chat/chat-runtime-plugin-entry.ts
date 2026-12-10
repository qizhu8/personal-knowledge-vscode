import { ApiChatView } from "./api-chat-view";
import type { ChatRuntimePluginPorts } from "./chat-runtime-plugin-contract";

export const id = "pkm.first-party.chat-runtime";
export const abi = "pkm.chat.controller/v1";
export const developmentTaskProtocol = "pkm.development-task-execution/v1";
export const managerRoleProtocol = "pkm.chat-manager-role/v1";
export function create(ports: ChatRuntimePluginPorts): ApiChatView {
  return new ApiChatView(ports.context, ports.retrieval, undefined, undefined, ports.runtime);
}
