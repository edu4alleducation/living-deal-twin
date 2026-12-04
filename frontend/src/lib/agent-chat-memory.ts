type Position = { draft: string; task: string; scroll: number };

export const activeAgentChat = new Map<string, string>();
export const agentChatPositions = new Map<string, Position>();

export function agentChatScope(session: { user: { id: string }; workspace: { id: string } }) {
  return `${session.workspace.id}:${session.user.id}`;
}
