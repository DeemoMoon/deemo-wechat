export interface AgentHandle {
  prompt(text: string): Promise<string | undefined>;
  dispose(): void | Promise<void>;
}

export type CreateAgent = (cwd: string, sessionDir: string) => Promise<AgentHandle>;
