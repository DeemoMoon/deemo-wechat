import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

export interface AgentHandle {
  prompt(text: string): Promise<string | undefined>;
  dispose(): void | Promise<void>;
}

export interface AgentCreationOptions {
  customTools?: ToolDefinition<any, any>[];
}

export type CreateAgent = (
  cwd: string,
  sessionDir: string,
  options?: AgentCreationOptions,
) => Promise<AgentHandle>;
