interface OverviewChat {
  id: string;
  workspaceNamespace: string;
  title: string;
  status: string;
  trashedAt?: string;
}

/** Snapshot only: no history loads, execution transitions, or approval details. */
export function chatTaskOverview(
  chats: readonly OverviewChat[],
  namespace: string,
  approvals: Iterable<{ chat: { id: string } }>,
  decisions: Iterable<{ chat: { id: string } }>,
  localDecisions: Iterable<{ chatId: string }>,
) {
  const approvalCounts = new Map<string, number>();
  const decisionCounts = new Map<string, number>();
  const count = (counts: Map<string, number>, id: string) => counts.set(id, (counts.get(id) || 0) + 1);
  for (const item of approvals) count(approvalCounts, item.chat.id);
  for (const item of decisions) count(decisionCounts, item.chat.id);
  for (const item of localDecisions) count(decisionCounts, item.chatId);
  return {
    namespace,
    entries: chats.filter(chat => !chat.trashedAt && chat.workspaceNamespace === namespace).map(chat => ({
      id: chat.id, title: chat.title, status: chat.status,
      approvalCount: approvalCounts.get(chat.id) || 0,
      decisionCount: decisionCounts.get(chat.id) || 0,
    })),
  };
}
