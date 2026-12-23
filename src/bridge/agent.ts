export interface AgentHandle {
  prompt(text: string): Promise<string | undefined>;
  dispose(): void | Promise<void>;
}
