// MCP service panel: start/stop the local MCP listener independently of the
// model provider settings, show its status and diagnostics, warn when the
// listen address is non-loopback, and copy a one-paragraph setup prompt the
// user can paste into their preferred external AI tool.

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAgentHost } from './host.tsx';
import {
  copyTextToClipboard,
  describeMcpError,
  DEFAULT_MCP_BIND,
  DEFAULT_MCP_PORT,
  buildMcpAgentPrompt,
  isLoopbackBind,
} from './mcp-setup.ts';
import { ensureMcpRuntime } from './mcp-runtime.ts';

export interface AgentMcpPanelProps {
  readonly onClose: () => void;
}

type CopyState = 'idle' | 'ok' | 'fail';

export function AgentMcpPanel({ onClose }: AgentMcpPanelProps): React.ReactElement {
  const { t, invoke, sql, Icon } = useAgentHost();
  const runtime = useMemo(() => ensureMcpRuntime({ invoke, sql }), [invoke, sql]);
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);

  const [bindDraft, setBindDraft] = useState(DEFAULT_MCP_BIND);
  const [portDraft, setPortDraft] = useState(String(DEFAULT_MCP_PORT));
  const [formError, setFormError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const promptRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    void runtime.refresh();
  }, [runtime]);

  const status = snapshot.status;
  const supported = status !== null && status.supported;
  const running = supported && status.running;
  const busy = snapshot.busy !== null;

  const effectiveBind = running && status.bindAddr !== null ? status.bindAddr : bindDraft;
  const effectivePort = running && status.port !== null ? String(status.port) : portDraft;
  const nonLoopback = !isLoopbackBind(effectiveBind.trim() || DEFAULT_MCP_BIND);

  const prompt = status !== null && status.supported && status.running
    ? buildMcpAgentPrompt(status)
    : '';

  useEffect(() => {
    setCopyState('idle');
  }, [prompt]);

  const rawError = formError ?? (snapshot.error !== null ? snapshot.error : null);
  const errorText = rawError === null ? null : describeMcpError(rawError, key => t(key));
  const loading = status === null && snapshot.error === null;

  const handleRefresh = (): void => {
    setFormError(null);
    void runtime.refresh();
  };

  const handleStart = (): void => {
    setFormError(null);
    const bind = bindDraft.trim();
    if (bind === '') {
      setFormError('agent.mcp.error.bind_required');
      return;
    }
    const portText = portDraft.trim();
    if (!/^\d+$/.test(portText)) {
      setFormError('agent.mcp.error.port');
      return;
    }
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setFormError('agent.mcp.error.port');
      return;
    }
    if (!isLoopbackBind(bind)) {
      const confirmText = t('agent.mcp.warning.non_loopback.confirm', { bind });
      if (typeof window !== 'undefined' && typeof window.confirm === 'function'
        && !window.confirm(confirmText)) {
        return;
      }
    }
    void runtime.start(bind, port);
  };

  const handleStop = (): void => {
    setFormError(null);
    void runtime.stop();
  };

  const handleCopy = async (): Promise<void> => {
    if (prompt === '') return;
    const ok = await copyTextToClipboard(prompt);
    setCopyState(ok ? 'ok' : 'fail');
    if (!ok && promptRef.current !== null) {
      try {
        const selection = typeof window !== 'undefined' ? window.getSelection() : null;
        if (selection !== null) {
          const range = document.createRange();
          range.selectNodeContents(promptRef.current);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } catch {
        // Selecting is a convenience; the text stays selectable either way.
      }
      promptRef.current.focus();
    }
  };

  return (
    <div className="agent-mcp" role="region" aria-label={t('agent.mcp.title')}>
      <div className="agent-mcp__head">
        <button
          type="button"
          className="agent-icon-button"
          aria-label={t('agent.mcp.close')}
          title={t('agent.mcp.close')}
          onClick={onClose}
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        <strong className="agent-mcp__title">{t('agent.mcp.title')}</strong>
        <button
          type="button"
          className="agent-icon-button"
          aria-label={t('agent.mcp.refresh')}
          title={t('agent.mcp.refresh')}
          disabled={snapshot.loading || busy}
          onClick={handleRefresh}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>

      <div className="agent-mcp__body">
        <p className="agent-mcp__intro">{t('agent.mcp.intro')}</p>

        {loading ? (
          <p className="agent-mcp__loading" role="status">{t('agent.mcp.status.loading')}</p>
        ) : null}

        {status !== null && !status.supported ? (
          <section className="agent-mcp__unsupported">
            <strong>{t('agent.mcp.status.unsupported_title')}</strong>
            <p>{t('agent.mcp.status.unsupported_body')}</p>
            {status.diagnostics.length > 0 ? (
              <ul className="agent-mcp__diagnostics">
                {status.diagnostics.map((line, index) => (
                  <li key={`${line}-${index}`}><code>{line}</code></li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}

        {status !== null && status.supported ? (
          <>
            <section className="agent-mcp__status" aria-live="polite">
              <div className="agent-mcp__status-row">
                <span className={['agent-mcp__badge', running ? 'is-running' : ''].filter(Boolean).join(' ')}>
                  {running ? t('agent.mcp.status.running') : t('agent.mcp.status.stopped')}
                </span>
                {running && status.url !== null ? (
                  <code className="agent-mcp__url">{status.url}</code>
                ) : null}
              </div>
              {status.diagnostics.length > 0 ? (
                <ul className="agent-mcp__diagnostics">
                  {status.diagnostics.map((line, index) => (
                    <li key={`${line}-${index}`}><code>{line}</code></li>
                  ))}
                </ul>
              ) : null}
            </section>

            {nonLoopback ? (
              <section className="agent-mcp__warning" role="alert">
                <strong>{t('agent.mcp.warning.non_loopback.title')}</strong>
                <p>{t('agent.mcp.warning.non_loopback.body', { bind: effectiveBind.trim() || DEFAULT_MCP_BIND })}</p>
              </section>
            ) : null}

            <div className="agent-mcp__config">
              <label className="agent-settings__field">
                <span>{t('agent.mcp.bind')}</span>
                <input
                  className="input"
                  type="text"
                  value={effectiveBind}
                  disabled={running || busy}
                  readOnly={running}
                  onChange={event => setBindDraft(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="agent-settings__field">
                <span>{t('agent.mcp.port')}</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={65535}
                  step={1}
                  value={effectivePort}
                  disabled={running || busy}
                  readOnly={running}
                  onChange={event => setPortDraft(event.target.value)}
                />
              </label>
            </div>

            <p className="agent-mcp__hint">
              {nonLoopback ? t('agent.mcp.hint.remote') : t('agent.mcp.hint.local')}
            </p>

            {running ? (
              <section className="agent-mcp__connect">
                <h4>{t('agent.mcp.connect_title')}</h4>
                <p>{t('agent.mcp.connect_hint')}</p>
                <pre
                  ref={promptRef}
                  className="agent-mcp__prompt"
                  tabIndex={0}
                >
                  {prompt}
                </pre>
                {copyState === 'ok' ? (
                  <p className="agent-mcp__copy agent-mcp__copy--ok" role="status">{t('agent.mcp.copied')}</p>
                ) : null}
                {copyState === 'fail' ? (
                  <p className="agent-mcp__copy agent-mcp__copy--fail" role="alert">{t('agent.mcp.copy_failed')}</p>
                ) : null}
              </section>
            ) : null}
          </>
        ) : null}

        {errorText !== null ? (
          <p className="agent-mcp__error" role="alert">{errorText}</p>
        ) : null}
      </div>

      {supported ? (
        <div className="agent-mcp__foot">
          {running ? (
            <>
              <button
                type="button"
                className="agent-button agent-button--primary"
                disabled={prompt === '' || busy}
                onClick={() => { void handleCopy(); }}
              >
                <Icon name="copy" size={13} />
                <span>{copyState === 'ok' ? t('agent.mcp.copied_short') : t('agent.mcp.copy_prompt')}</span>
              </button>
              <button
                type="button"
                className="agent-button agent-button--danger"
                disabled={busy}
                onClick={handleStop}
              >
                {snapshot.busy === 'stop' ? t('agent.mcp.stopping') : t('agent.mcp.stop')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="agent-button agent-button--primary"
              disabled={busy || snapshot.loading}
              onClick={handleStart}
            >
              {snapshot.busy === 'start' ? t('agent.mcp.starting') : t('agent.mcp.start')}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
