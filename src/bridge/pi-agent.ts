import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ResourceLoader,
} from '@earendil-works/pi-coding-agent';
import type { AgentHandle } from './agent.ts';

export interface PiAgentOptions {
  cwd: string;
  modelsPath?: string;
  authPath?: string;
  model?: { provider: string; id: string };
  minimalResources?: boolean;
}

function minimalResourceLoader(): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => 'You are a minimal assistant.',
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

function assistantText(message: { role?: string; content?: unknown }): string | undefined {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return undefined;
  const text = message.content
    .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text as string)
    .join('');
  return text.length > 0 ? text : undefined;
}

export async function createPiAgent(options: PiAgentOptions): Promise<AgentHandle> {
  const modelRuntime = await ModelRuntime.create({
    modelsPath: options.modelsPath,
    authPath: options.authPath,
    refreshOnCreate: false,
  });

  let model = options.model ? modelRuntime.getModel(options.model.provider, options.model.id) : undefined;
  if (!options.model) {
    const available = await modelRuntime.getAvailable();
    model = available[0];
  }
  if (!model) throw new Error('没有可用的 Pi 模型，请检查 Pi 配置');

  const { session } = await createAgentSession({
    cwd: options.cwd,
    modelRuntime,
    model,
    sessionManager: SessionManager.inMemory(options.cwd),
    settingsManager: options.minimalResources
      ? SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } })
      : undefined,
    resourceLoader: options.minimalResources ? minimalResourceLoader() : undefined,
  });

  return {
    async prompt(text: string): Promise<string | undefined> {
      const before = session.messages.length;
      await session.prompt(text);
      const fresh = session.messages.slice(before);
      for (let index = fresh.length - 1; index >= 0; index -= 1) {
        const message = fresh[index] as { role?: string; content?: unknown };
        if (message.role !== 'assistant') continue;
        return assistantText(message);
      }
      return undefined;
    },
    dispose(): void {
      session.dispose();
    },
  };
}
