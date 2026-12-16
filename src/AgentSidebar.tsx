// The AI agent sidebar: header actions, history/settings panels and chat body.
//
// One conversation per session; sessions persist in the plugin config file.
// The application domain is not read from the host configuration: the model
// decides it from the conversation and can ask the user to choose via the
// `select_domain` tool. Model configuration lives in the plugin config file,
// read/written through `host.config`.

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AgentHostProvider, useAgentHost, type AgentPluginHost } from './host.tsx';
import { AgentChat } from './AgentChat.tsx';
import { AgentHistory } from './AgentHistory.tsx';
import { AgentSettings, type AgentSettingsResult } from './AgentSettings.tsx';
import { AgentMcpPanel } from './AgentMcpPanel.tsx';
import {
  emptyAgentPluginConfig,
  parseAgentPluginConfig,
  removeAgentSession,
  resolveActiveAgentSettings,
  serializeAgentPluginConfig,
  setActiveAgentModel,
  upsertAgentSession,
} from './config.ts';
import {
  createAgentConversation,
  discoverAgentCapabilities,
  type AgentConversation,
  type AgentConversationSnapshot,
  type AgentHostCapabilitiesInput,
} from './session.ts';
import type {
  AgentModelSettings,
  AgentPluginConfig,
  AgentStoredSession,
} from './types.ts';

const EMPTY_SNAPSHOT: AgentConversationSnapshot = Object.freeze({
  sessionId: '',
  title: '',
  domain: null,
  items: Object.freeze([]),
  running: false,
  loadedPacks: Object.freeze([]),
  loadedSkills: Object.freeze([]),
  modelLabel: null,
  updatedAt: 0,
});

function noopSubscribe(): () => void {
  return () => {};
}

function useConversationSnapshot(conversation: AgentConversation | null): AgentConversationSnapshot {
  return useSyncExternalStore(
    conversation === null ? noopSubscribe : conversation.subscribe,
    conversation === null ? () => EMPTY_SNAPSHOT : conversation.getSnapshot,
    conversation === null ? () => EMPTY_SNAPSHOT : conversation.getSnapshot,
  );
}

type Panel = 'chat' | 'settings' | 'history' | 'mcp';

export function AgentSidebar({ host }: { readonly host: AgentPluginHost }) {
  return (
    <AgentHostProvider value={host}>
      <AgentSidebarBody />
    </AgentHostProvider>
  );
}

function AgentSidebarBody() {
  const { t, invoke, sql, Icon, closeSidebar, config } = useAgentHost();
  const [pluginConfig, setPluginConfig] = useState<AgentPluginConfig>(() => emptyAgentPluginConfig());
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [panel, setPanel] = useState<Panel>('chat');
  const [notice, setNotice] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<AgentHostCapabilitiesInput | null>(null);
  const [conversation, setConversation] = useState<AgentConversation | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const conversationRef = useRef<AgentConversation | null>(null);
  const configRef = useRef<AgentPluginConfig>(pluginConfig);
  const writeChain = useRef<Promise<void>>(Promise.resolve());
  const initializedRef = useRef(false);
  const sessionSeq = useRef(0);

  const settings = useMemo(() => resolveActiveAgentSettings(pluginConfig), [pluginConfig]);
  const settingsRef = useRef<AgentModelSettings | null>(settings);
  settingsRef.current = settings;
  const capabilitiesRef = useRef<AgentHostCapabilitiesInput | null>(capabilities);
  capabilitiesRef.current = capabilities;
  const invokeRef = useRef(invoke);
  invokeRef.current = invoke;
  const sqlRef = useRef(sql);
  sqlRef.current = sql;

  const persistRef = useRef<(next: AgentPluginConfig) => void>(() => {});
  persistRef.current = (next: AgentPluginConfig): void => {
    configRef.current = next;
    setPluginConfig(next);
    const content = serializeAgentPluginConfig(next);
    writeChain.current = writeChain.current
      .then(async () => {
        await config.write(content);
        setNotice(null);
      })
      .catch(() => {
        setNotice(t('agent.settings.storage_unavailable'));
      });
  };
  const persist = (next: AgentPluginConfig): void => {
    persistRef.current(next);
  };

  const persistRecordRef = useRef<(record: AgentStoredSession) => void>(() => {});
  persistRecordRef.current = (record: AgentStoredSession): void => {
    const next = upsertAgentSession(configRef.current, record);
    if (record.items.length > 0) setActiveSessionId(record.id);
    persist(next);
  };

  const newSessionId = (): string => {
    sessionSeq.current += 1;
    return `session-${Date.now().toString(36)}-${sessionSeq.current}`;
  };

  const openConversation = (initial: AgentStoredSession | null, id: string): void => {
    const caps = capabilitiesRef.current;
    if (caps === null) return;
    const next = createAgentConversation({
      id,
      initial,
      invoke: invokeRef.current,
      sql: sqlRef.current,
      capabilities: caps,
      settings: settingsRef.current,
      onPersist: record => persistRecordRef.current(record),
    });
    conversationRef.current = next;
    setConversation(next);
    setActiveSessionId(initial?.id ?? null);
  };

  // Load this plugin's own config file. Missing/invalid config opens the
  // settings form; nothing is auto-discovered or bundled.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const answer = await config.read();
        const saved = parseAgentPluginConfig(answer.content);
        if (cancelled) return;
        const next = saved ?? emptyAgentPluginConfig();
        configRef.current = next;
        setPluginConfig(next);
        if (resolveActiveAgentSettings(next) === null) setPanel('settings');
      } catch {
        if (!cancelled) {
          const next = emptyAgentPluginConfig();
          configRef.current = next;
          setPluginConfig(next);
          setPanel('settings');
        }
      } finally {
        if (!cancelled) setLoadingConfig(false);
      }
    })();
    return () => { cancelled = true; };
    // The config commands are bound to this plugin id for the panel lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Host vocabulary is read once to assemble the generated command pack.
  useEffect(() => {
    let cancelled = false;
    void discoverAgentCapabilities(invoke).then(result => {
      if (!cancelled) setCapabilities(result);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Create the first conversation once config + capabilities are ready.
  useEffect(() => {
    if (loadingConfig || capabilities === null || initializedRef.current) return;
    initializedRef.current = true;
    const latest = configRef.current;
    const stored = latest.sessions.find(session => session.id === latest.activeSessionId) ?? null;
    openConversation(stored, stored?.id ?? newSessionId());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingConfig, capabilities]);

  // Keep the active conversation's provider/model route in sync with config.
  useEffect(() => {
    conversationRef.current?.configure(settings);
  }, [settings]);

  const snapshot = useConversationSnapshot(conversation);
  const running = snapshot.running;
  const ready = !loadingConfig && capabilities !== null && conversation !== null;

  const saveSettings = (result: AgentSettingsResult): void => {
    persist({
      ...configRef.current,
      providers: result.providers,
      activeProviderId: result.activeProviderId,
      activeModelId: result.activeModelId,
    });
    setPanel('chat');
  };

  const selectModel = (providerId: string, modelId: string): void => {
    const current = configRef.current;
    const next = setActiveAgentModel(current, providerId, modelId);
    if (next === current) return;
    persist(next);
  };

  const newChat = (): void => {
    if (!ready || running) return;
    conversationRef.current?.stop();
    const id = newSessionId();
    openConversation(null, id);
    persist({ ...configRef.current, activeSessionId: null });
    setPanel('chat');
  };

  const openSession = (sessionId: string): void => {
    if (!ready || running) return;
    const session = configRef.current.sessions.find(entry => entry.id === sessionId);
    if (session === undefined) return;
    conversationRef.current?.stop();
    openConversation(session, session.id);
    persist({ ...configRef.current, activeSessionId: session.id });
    setPanel('chat');
  };

  const deleteSession = (sessionId: string): void => {
    if (!ready || running) return;
    const confirmText = t('agent.history.delete_confirm');
    if (typeof window !== 'undefined' && typeof window.confirm === 'function'
      && !window.confirm(confirmText)) {
      return;
    }
    const removedActive = activeSessionId === sessionId || configRef.current.activeSessionId === sessionId;
    const next = removeAgentSession(configRef.current, sessionId);
    persist(next);
    if (removedActive) {
      conversationRef.current?.stop();
      openConversation(null, newSessionId());
    }
  };

  return (
    <aside className="agent-sidebar" aria-label={t('agent.title')}>
      <header className="agent-sidebar__head" title={t('agent.drag_hint')}>
        <div className="agent-sidebar__brand">
          <Icon name="sparkles" size={16} />
          <span className="agent-sidebar__title">{t('agent.title')}</span>
        </div>
        <div className="agent-sidebar__actions">
          <button
            type="button"
            className={['agent-icon-button', panel === 'history' ? 'is-on' : ''].filter(Boolean).join(' ')}
            aria-label={t('agent.history.open')}
            title={t('agent.history.open')}
            aria-pressed={panel === 'history'}
            disabled={!ready}
            onClick={() => setPanel(current => current === 'history' ? 'chat' : 'history')}
          >
            <Icon name="list" size={15} />
          </button>
          <button
            type="button"
            className={['agent-icon-button', panel === 'mcp' ? 'is-on' : ''].filter(Boolean).join(' ')}
            aria-label={t('agent.mcp.title')}
            title={t('agent.mcp.title')}
            aria-pressed={panel === 'mcp'}
            onClick={() => setPanel(current => current === 'mcp' ? 'chat' : 'mcp')}
          >
            <Icon name="plugins" size={15} />
          </button>
          <button
            type="button"
            className={['agent-icon-button', panel === 'settings' ? 'is-on' : ''].filter(Boolean).join(' ')}
            aria-label={t('agent.settings')}
            title={t('agent.settings')}
            aria-pressed={panel === 'settings'}
            onClick={() => setPanel(current => current === 'settings' ? 'chat' : 'settings')}
          >
            <Icon name="settings" size={15} />
          </button>
          <button
            type="button"
            className="agent-icon-button"
            aria-label={t('agent.new_chat')}
            title={t('agent.new_chat')}
            disabled={!ready || running}
            onClick={newChat}
          >
            <Icon name="plus" size={15} />
          </button>
          <button
            type="button"
            className="agent-icon-button"
            aria-label={t('agent.close')}
            title={t('agent.close')}
            onClick={closeSidebar}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      {notice !== null ? <p className="agent-sidebar__notice" role="status">{notice}</p> : null}

      <div className="agent-sidebar__body">
        {panel === 'settings' ? (
          <AgentSettings
            config={pluginConfig}
            onSave={saveSettings}
            onCancel={() => setPanel('chat')}
          />
        ) : panel === 'mcp' ? (
          <AgentMcpPanel onClose={() => setPanel('chat')} />
        ) : panel === 'history' ? (
          <AgentHistory
            sessions={pluginConfig.sessions}
            activeSessionId={activeSessionId}
            running={running}
            onOpen={openSession}
            onDelete={deleteSession}
            onNew={() => { newChat(); }}
            onClose={() => setPanel('chat')}
          />
        ) : loadingConfig ? (
          <div className="agent-sidebar__loading" role="status">{t('agent.status.loading')}</div>
        ) : capabilities === null || conversation === null ? (
          <div className="agent-sidebar__loading" role="status">{t('agent.chat.starting')}</div>
        ) : (
          <AgentChat
            conversation={conversation}
            settings={settings}
            providers={pluginConfig.providers}
            onSelectModel={selectModel}
            onOpenSettings={() => setPanel('settings')}
          />
        )}
      </div>
    </aside>
  );
}
