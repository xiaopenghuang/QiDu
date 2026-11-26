/** Unified Research Agent ("栖研") tool registry aggregating all 5 domain modules. */

import { KNOWLEDGE_TOOL_DEFINITIONS, prepareKnowledgeToolCall } from './knowledge-tools';
import { LIBRARY_TOOL_DEFINITIONS, prepareLibraryToolCall } from './library-tools';
import { ONLINE_TOOL_DEFINITIONS, prepareOnlineToolCall } from './online-tools';
import { TRANSLATE_TOOL_DEFINITIONS, prepareTranslateToolCall } from './translate-tools';
import {
  asRecord,
  type AgentToolContext,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';
import { prepareWorkspaceToolCall, WORKSPACE_TOOL_DEFINITIONS } from './workspace-tools';

export {
  adaptLibraryForAgent,
  type AgentDocTranslatorPort,
  type AgentLibraryPort,
  type AgentMatrixPort,
  type AgentMemoryPort,
  type AgentOnlineSearchPort,
  type AgentToolContext,
  type AgentUndoPayload,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';

export const AGENT_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  ...LIBRARY_TOOL_DEFINITIONS,
  ...KNOWLEDGE_TOOL_DEFINITIONS,
  ...ONLINE_TOOL_DEFINITIONS,
  ...TRANSLATE_TOOL_DEFINITIONS,
  ...WORKSPACE_TOOL_DEFINITIONS,
];

const TOOL_PREPARERS = [
  prepareLibraryToolCall,
  prepareKnowledgeToolCall,
  prepareOnlineToolCall,
  prepareTranslateToolCall,
  prepareWorkspaceToolCall,
] as const;

export function prepareAgentToolCall(
  toolName: string,
  rawArgs: unknown,
  ctx: AgentToolContext,
): PreparedToolCall {
  const args = asRecord(rawArgs);
  for (const prepare of TOOL_PREPARERS) {
    const prepared = prepare(toolName, args, ctx);
    if (prepared) return prepared;
  }
  return {
    name: toolName,
    label: '未知工具',
    permission: 'read',
    argsSummary: toolName,
    async execute() {
      return { output: `未知工具名称：${toolName}，请仅调用已声明的工具。`, summary: '工具不存在' };
    },
  };
}
