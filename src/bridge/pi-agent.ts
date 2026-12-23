import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ResourceLoader,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';

export interface AgentHandle {
  prompt(text: string): Promise<string | undefined>;
  dispose(): void | Promise<void>;
}

export interface PiAgentOptions {
  cwd: string;
  agentDir?: string;
  modelsPath?: string;
  authPath?: string;
  model?: { provider: string; id: string };
  sessionManager?: SessionManager;
  customTools?: ToolDefinition[];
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
    agentDir: options.agentDir,
    modelRuntime,
    model,
    thinkingLevel: 'off',
    sessionManager: options.sessionManager ?? SessionManager.inMemory(options.cwd),
    settingsManager: options.minimalResources
      ? SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } })
      : undefined,
    resourceLoader: options.minimalResources ? minimalResourceLoader() : undefined,
    customTools: options.customTools,
  });

  return {
    async prompt(text: string): Promise<string | undefined> {
      await session.prompt(text);
      return session.getLastAssistantText();
    },
    dispose(): void {
      session.dispose();
    },
  };
}
