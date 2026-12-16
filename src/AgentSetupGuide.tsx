// In-panel setup hint for the built-in assistant's model provider.
//
// MCP is a separate service panel in the sidebar header; this guide only
// describes the provider fields so model configuration stays one focused page.

import React from 'react';
import { useAgentHost } from './host.tsx';

export interface AgentSetupGuideProps {
  readonly defaultOpen: boolean;
}

export function AgentSetupGuide({ defaultOpen }: AgentSetupGuideProps): React.ReactElement {
  const { t } = useAgentHost();
  return (
    <details className="agent-settings__guide" open={defaultOpen}>
      <summary>{t('agent.settings.guide.title')}</summary>
      <section className="agent-setup__section">
        <h4>{t('agent.settings.guide.builtin_title')}</h4>
        <p>{t('agent.settings.guide.builtin_body')}</p>
      </section>
    </details>
  );
}
