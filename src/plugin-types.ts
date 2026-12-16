// Public plugin contract between `plugins/ai-agent.js` and the desktop shell.
//
// The module registers on `globalThis.__YACR_UI_PLUGIN_AI_AGENT__` with ABI
// version 1. The host validates the shape, then calls `activate(host)` once.

import type { ComponentType } from 'react';
import type { AgentPluginHost } from './host.tsx';
import type { AgentInvoke, AgentSqlRunner } from './types.ts';

export const AI_AGENT_PLUGIN_ABI = 1;
export const AI_AGENT_PLUGIN_ID = 'ai-agent';
export const AI_AGENT_PLUGIN_NAME = 'AI Agent';
export const AI_AGENT_PLUGIN_VERSION = '0.1.0';

export interface AgentSidebarContribution {
  readonly id: string;
  readonly labelKey: string;
  readonly icon: string;
  readonly order?: number;
  readonly component: ComponentType<{ readonly host: AgentPluginHost }>;
}

export interface AgentPluginActivationHost {
  registerSidebar(contribution: AgentSidebarContribution): void;
  /** Routed host invoke, supplied at activation so MCP works without the sidebar. */
  readonly invoke?: AgentInvoke;
  /** Shared SQL lane (same submit/poll lane as the SQL console and sidebar). */
  readonly sql?: AgentSqlRunner;
}

export interface AgentPluginModule {
  readonly abiVersion: number;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  activate(host: AgentPluginActivationHost): void;
  deactivate?(): void;
}

declare global {
  // eslint-disable-next-line no-var
  var __YACR_UI_PLUGIN_AI_AGENT__: AgentPluginModule | undefined;
}
