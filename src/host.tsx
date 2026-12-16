// The host contract the AI agent plugin receives from the desktop shell.
//
// The plugin is a separately built ES module (`plugins/ai-agent.js`), so it
// cannot import the host's React contexts or Tauri transport. The host wrapper
// renders the plugin sidebar component with one `host` prop carrying the
// translator, the current application domain, the routed `invoke`, the shared
// icon component and the plugin's own config read/write commands.

import React, { createContext, useContext } from 'react';
import type { AgentInvoke, AgentSqlRunner, Translate } from './types.ts';

export interface AgentHostIconProps {
  readonly name: string;
  readonly size?: number;
  readonly className?: string;
  readonly title?: string;
}

export interface AgentConfigReadAnswer {
  readonly content: string | null;
}

export interface AgentConfigWriteAnswer {
  readonly bytes: number;
}

/** The one runtime object the shell hands the plugin root component. */
export interface AgentPluginHost {
  readonly invoke: AgentInvoke;
  readonly t: Translate;
  readonly domain: string;
  readonly domainLabel: string;
  readonly Icon: React.ComponentType<AgentHostIconProps>;
  readonly sql: AgentSqlRunner;
  readonly closeSidebar: () => void;
  readonly config: {
    readonly read: () => Promise<AgentConfigReadAnswer>;
    readonly write: (content: string) => Promise<AgentConfigWriteAnswer>;
  };
}

const AgentHostContext = createContext<AgentPluginHost | null>(null);

export function AgentHostProvider({
  value,
  children,
}: {
  readonly value: AgentPluginHost;
  readonly children: React.ReactNode;
}) {
  return <AgentHostContext.Provider value={value}>{children}</AgentHostContext.Provider>;
}

export function useAgentHost(): AgentPluginHost {
  const value = useContext(AgentHostContext);
  if (value === null) throw new Error('agent.host_unavailable');
  return value;
}
