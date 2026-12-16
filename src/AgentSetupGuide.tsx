// In-panel setup instructions: how to configure the built-in assistant's model
// provider and how to connect third-party MCP agents (Codex, OpenCode, ...).
//
// The MCP endpoint/token/discovery path come from the host's `cad_mcp_status`
// command; when the endpoint is unsupported (Web viewer / unwired carrier) the
// guide says so explicitly instead of showing a fake endpoint.

import React, { useEffect, useState } from 'react';
import { useAgentHost } from './host.tsx';
import { buildMcpSetupGuide, parseMcpSetupStatus, type AgentMcpStatus } from './mcp-setup.ts';

export interface AgentSetupGuideProps {
  readonly defaultOpen: boolean;
}

export function AgentSetupGuide({ defaultOpen }: AgentSetupGuideProps): React.ReactElement {
  const { t, invoke } = useAgentHost();
  const [status, setStatus] = useState<AgentMcpStatus | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const raw = await invoke<unknown>('cad_mcp_status');
        if (!cancelled) setStatus(parseMcpSetupStatus(raw));
      } catch {
        if (!cancelled) setStatus(null);
      }
    })();
    return () => { cancelled = true; };
  }, [invoke]);

  const guide = status !== null && status !== undefined && status.supported
    ? buildMcpSetupGuide(status)
    : null;

  return (
    <details className="agent-settings__guide" open={defaultOpen}>
      <summary>{t('agent.settings.guide.title')}</summary>

      <section className="agent-setup__section">
        <h4>{t('agent.settings.guide.builtin_title')}</h4>
        <p>{t('agent.settings.guide.builtin_body')}</p>
      </section>

      <section className="agent-setup__section">
        <h4>{t('agent.settings.guide.mcp_title')}</h4>
        <p>{t('agent.settings.guide.mcp_body')}</p>
        {status === undefined ? (
          <p className="agent-settings__hint">{t('agent.settings.guide.mcp_loading')}</p>
        ) : status === null || !status.supported ? (
          <p className="agent-settings__hint">{t('agent.settings.guide.mcp_unsupported')}</p>
        ) : (
          <div className="agent-setup__mcp">
            <div className="agent-setup__row">
              <span>{t('agent.settings.guide.mcp_endpoint')}</span>
              <code>{status.url}</code>
            </div>
            <div className="agent-setup__row">
              <span>{t('agent.settings.guide.mcp_discovery')}</span>
              <code>{status.discoveryPath}</code>
            </div>

            <h5>{t('agent.settings.guide.mcp_export_title')}</h5>
            <p>{t('agent.settings.guide.mcp_export_body')}</p>
            <pre>{guide?.exportCommand}</pre>

            <h5>{t('agent.settings.guide.mcp_codex_title')}</h5>
            <pre>{guide?.codexConfig}</pre>

            <h5>{t('agent.settings.guide.mcp_opencode_title')}</h5>
            <p>{t('agent.settings.guide.mcp_opencode_body')}</p>
            <pre>{guide?.opencodeConfig}</pre>
          </div>
        )}
      </section>
    </details>
  );
}
