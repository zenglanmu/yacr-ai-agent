// AI agent plugin entry.
//
// `scripts/build-ai-agent-plugin.sh` bundles this module (with the agent's
// domain tools, pi-ai engine and React UI) into `plugins/ai-agent.js` and copies
// it to `apps/desktop-ui/public/plugins/ai-agent.js`, next to the stylesheet.
// The desktop shell injects that module and calls `activate(host)`; this file
// never imports host source. Model configuration lives in the plugin's config
// file (`<config-dir>/plugins/ai-agent/config.json`), never in this bundle.

import { AgentSidebar } from './AgentSidebar.tsx';
import { startMcpLoop, type McpLoopHandle } from './mcp-loop.ts';
import {
  AI_AGENT_PLUGIN_ABI,
  AI_AGENT_PLUGIN_ID,
  AI_AGENT_PLUGIN_NAME,
  AI_AGENT_PLUGIN_VERSION,
  type AgentPluginActivationHost,
  type AgentPluginModule,
} from './plugin-types.ts';

export {
  AI_AGENT_PLUGIN_ABI,
  AI_AGENT_PLUGIN_ID,
  AI_AGENT_PLUGIN_NAME,
  AI_AGENT_PLUGIN_VERSION,
};

let mcpLoop: McpLoopHandle | null = null;

export function activate(host: AgentPluginActivationHost): void {
  host.registerSidebar({
    id: AI_AGENT_PLUGIN_ID,
    labelKey: 'agent.title',
    icon: 'sparkles',
    order: 100,
    component: AgentSidebar,
  });
  if (mcpLoop === null && host.invoke !== undefined) {
    mcpLoop = startMcpLoop({ invoke: host.invoke, sql: host.sql });
  }
}

export function deactivate(): void {
  mcpLoop?.stop();
  mcpLoop = null;
}

export const plugin: AgentPluginModule = {
  abiVersion: AI_AGENT_PLUGIN_ABI,
  id: AI_AGENT_PLUGIN_ID,
  name: AI_AGENT_PLUGIN_NAME,
  version: AI_AGENT_PLUGIN_VERSION,
  activate,
  deactivate,
};

globalThis.__YACR_UI_PLUGIN_AI_AGENT__ = plugin;
