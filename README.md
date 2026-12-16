# yacr-ai-agent

AI agent UI plugin for [yacr](https://github.com/zenglanmu/yacr), the Rust CAD
system. It is developed and versioned independently (a git submodule at
`plugins/ai-agent` in yacr), mirroring the Tianzheng vendor plugin
(`plugins/tch` ↔ [`tangent-ts`](https://github.com/zenglanmu/tangent-ts)).

The plugin runs **inside the WebView** as a module script loaded by the host.
It never imports the desktop shell's React copy (the bundle aliases `react` to
the host shims), never touches `cad-db`, and never writes files directly: model
configuration and chat history are read/written through the host's generic
`cad_plugin_config_read` / `cad_plugin_config_write` commands into
`<config-dir>/plugins/ai-agent/config.json`.

## Contract (UI plugin ABI v1)

The module registers itself on
`globalThis.__YACR_UI_PLUGIN_AI_AGENT__`:

```ts
export interface UiPluginModule {
  abiVersion: 1;
  id: 'ai-agent';
  name: string;
  version: string;
  activate(host: { registerSidebar(contribution: unknown): void }): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
```

The sidebar contribution carries `{ id, labelKey, icon, order, component }`;
the host passes a `host` prop (`invoke`, `t`, `Icon`, `sql`, `config.read/write`,
`closeSidebar`) to the component. `activate(host)` also receives optional
`invoke` and `sql` services, so the plugin can serve MCP requests before the
sidebar is opened. A malformed module or contribution is refused with
`plugin.contract_invalid` / `plugin.abi_mismatch: <n>`.

## MCP (external agents)

The same seven tools (`select_domain`, `get_camera`, `set_camera`,
`standard_view`, `capture_view`, `sql_query`, `run_js_script`) are exposed over
MCP Streamable HTTP by the host's loopback listener. The plugin long-polls
`cad_mcp_poll`, handles JSON-RPC (`initialize`, `tools/list`, `tools/call`,
`ping`) in `src/mcp-server.ts`, and answers with `cad_mcp_respond`. It only
starts when `cad_mcp_status` reports `supported: true`; the endpoint is a
tokenless loopback URL (`http://127.0.0.1:47653/mcp` by default) shown with
copyable Codex/OpenCode config snippets in the setup guide.

## Build

```bash
npm ci
npm run check   # tsc --noEmit + single-file rolldown bundle (dist/index.js)
```

Inside yacr, `scripts/build-ai-agent-plugin.sh` calls this package's
`build.mjs`, copies `dist/index.js` to `apps/desktop-ui/public/plugins/ai-agent.js`
and `src/agent.css` to `ai-agent.css`. The host contract, engine/tool details
and test map live in yacr's [`docs/ai-agent-plugin.md`](https://github.com/zenglanmu/yacr/blob/main/docs/ai-agent-plugin.md).
