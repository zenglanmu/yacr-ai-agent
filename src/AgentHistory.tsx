// Chat history panel: lists persisted sessions, lets the user search, open,
// delete or start a new chat. Sessions live in the plugin config file.

import React, { useMemo, useState } from 'react';
import { useAgentHost } from './host.tsx';
import type { AgentStoredSession } from './types.ts';

export interface AgentHistoryProps {
  readonly sessions: readonly AgentStoredSession[];
  readonly activeSessionId: string | null;
  readonly running: boolean;
  readonly onOpen: (sessionId: string) => void;
  readonly onDelete: (sessionId: string) => void;
  readonly onNew: () => void;
  readonly onClose: () => void;
}

function formatUpdated(ms: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function AgentHistory({
  sessions,
  activeSessionId,
  running,
  onOpen,
  onDelete,
  onNew,
  onClose,
}: AgentHistoryProps) {
  const { t, Icon } = useAgentHost();
  const [query, setQuery] = useState('');

  const ordered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return [...sessions]
      .filter(session => session.items.length > 0)
      .filter(session => needle === '' || session.title.toLocaleLowerCase().includes(needle))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [sessions, query]);

  return (
    <div className="agent-history" role="region" aria-label={t('agent.history.title')}>
      <div className="agent-history__head">
        <button
          type="button"
          className="agent-icon-button"
          aria-label={t('agent.history.back')}
          title={t('agent.history.back')}
          onClick={onClose}
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        <strong>{t('agent.history.title')}</strong>
        <button
          type="button"
          className="agent-button agent-history__new"
          disabled={running}
          onClick={onNew}
        >
          <Icon name="plus" size={13} />
          <span>{t('agent.new_chat')}</span>
        </button>
      </div>

      <div className="agent-history__search">
        <Icon name="search" size={13} />
        <input
          className="input"
          type="search"
          value={query}
          placeholder={t('agent.history.search')}
          aria-label={t('agent.history.search')}
          onChange={event => setQuery(event.target.value)}
        />
      </div>

      <div className="agent-history__list">
        {ordered.length === 0 ? (
          <div className="agent-history__empty">{t('agent.history.empty')}</div>
        ) : (
          ordered.map(session => {
            const active = session.id === activeSessionId;
            const count = session.items.filter(item => item.role === 'user').length;
            return (
              <div
                key={session.id}
                className={['agent-history__item', active ? 'is-active' : ''].filter(Boolean).join(' ')}
              >
                <button
                  type="button"
                  className="agent-history__open"
                  disabled={running}
                  onClick={() => onOpen(session.id)}
                >
                  <span className="agent-history__title">
                    {session.title.trim() === '' ? t('agent.history.untitled') : session.title}
                  </span>
                  <span className="agent-history__meta">
                    <span>{formatUpdated(session.updatedAt)}</span>
                    <span>{t('agent.history.message_count', { count })}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="agent-icon-button agent-history__delete"
                  aria-label={t('agent.history.delete')}
                  title={t('agent.history.delete')}
                  disabled={running}
                  onClick={() => onDelete(session.id)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
