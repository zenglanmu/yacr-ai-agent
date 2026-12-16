// Model provider settings for the AI agent sidebar.
//
// Settings are staged locally and persisted only on Save into the plugin's own
// config file. Multiple providers can be configured; each provider holds a list
// of models. Every field is entered manually (no built-in provider presets and
// no local discovery). Base URLs are normalized to a versioned `/v1` endpoint.

import React, { useMemo, useState } from 'react';
import { AgentSetupGuide } from './AgentSetupGuide.tsx';
import { useAgentHost } from './host.tsx';
import {
  parsePositiveIntegerText,
  validateAgentProvider,
} from './config.ts';
import type { AgentSettingsError } from './config.ts';
import type {
  AgentPluginConfig,
  AgentProviderModel,
  AgentProviderSettings,
} from './types.ts';

export interface AgentSettingsResult {
  readonly providers: readonly AgentProviderSettings[];
  readonly activeProviderId: string | null;
  readonly activeModelId: string | null;
}

export interface AgentSettingsProps {
  readonly config: AgentPluginConfig;
  readonly onSave: (result: AgentSettingsResult) => void;
  readonly onCancel: () => void;
}

interface ModelDraft {
  readonly key: string;
  readonly id: string;
  readonly contextWindow: string;
  readonly maxTokens: string;
  readonly vision: boolean;
}

interface ProviderDraft {
  readonly key: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly models: readonly ModelDraft[];
}

let draftCounter = 0;
function nextDraftKey(prefix: string): string {
  draftCounter += 1;
  return `${prefix}-${draftCounter}`;
}

function modelDraftFrom(model?: AgentProviderModel): ModelDraft {
  return {
    key: nextDraftKey('model'),
    id: model?.id ?? '',
    contextWindow: model ? String(model.contextWindow) : '',
    maxTokens: model ? String(model.maxTokens) : '',
    vision: model?.input.includes('image') ?? false,
  };
}

function providerDraftFrom(provider: AgentProviderSettings): ProviderDraft {
  return {
    key: nextDraftKey('provider'),
    providerId: provider.providerId,
    displayName: provider.displayName,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    ...(provider.headers ? { headers: provider.headers } : {}),
    models: provider.models.map(modelDraftFrom),
  };
}

function newProviderDraft(): ProviderDraft {
  return {
    key: nextDraftKey('provider'),
    providerId: '',
    displayName: '',
    baseUrl: '',
    apiKey: '',
    models: [modelDraftFrom()],
  };
}

function providerFromDraft(draft: ProviderDraft): AgentProviderSettings {
  return {
    providerId: draft.providerId.trim(),
    displayName: draft.displayName.trim() || draft.providerId.trim(),
    api: 'openai-completions',
    baseUrl: draft.baseUrl.trim(),
    apiKey: draft.apiKey,
    ...(draft.headers ? { headers: draft.headers } : {}),
    models: draft.models.map(model => ({
      id: model.id.trim(),
      contextWindow: parsePositiveIntegerText(model.contextWindow) ?? 0,
      maxTokens: parsePositiveIntegerText(model.maxTokens) ?? 0,
      input: model.vision ? ['text', 'image'] : ['text'],
    })),
  };
}

function uniqueErrors(errors: readonly AgentSettingsError[]): readonly AgentSettingsError[] {
  return [...new Set(errors)];
}

export function AgentSettings({ config, onSave, onCancel }: AgentSettingsProps) {
  const { t, Icon } = useAgentHost();
  const [drafts, setDrafts] = useState<readonly ProviderDraft[]>(() =>
    config.providers.map(providerDraftFrom));
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const editing = useMemo(
    () => drafts.find(draft => draft.key === editingKey) ?? null,
    [drafts, editingKey],
  );
  const editingErrors = useMemo(() => {
    if (editing === null) return new Set<AgentSettingsError>();
    return new Set(validateAgentProvider(providerFromDraft(editing)).errors);
  }, [editing]);

  const updateDraft = (key: string, update: (draft: ProviderDraft) => ProviderDraft): void => {
    setDrafts(current => current.map(draft => draft.key === key ? update(draft) : draft));
  };

  const updateModel = (
    providerKey: string,
    modelKey: string,
    update: (model: ModelDraft) => ModelDraft,
  ): void => {
    updateDraft(providerKey, draft => ({
      ...draft,
      models: draft.models.map(model => model.key === modelKey ? update(model) : model),
    }));
  };

  const addModel = (providerKey: string): void => {
    updateDraft(providerKey, draft => ({
      ...draft,
      models: [...draft.models, modelDraftFrom()],
    }));
  };

  const removeModel = (providerKey: string, modelKey: string): void => {
    updateDraft(providerKey, draft => {
      if (draft.models.length <= 1) return draft;
      return { ...draft, models: draft.models.filter(model => model.key !== modelKey) };
    });
  };

  const addProvider = (): void => {
    const draft = newProviderDraft();
    setDrafts(current => [...current, draft]);
    setEditingKey(draft.key);
    setMessage(null);
  };

  const deleteProvider = (key: string): void => {
    setDrafts(current => current.filter(draft => draft.key !== key));
    if (editingKey === key) setEditingKey(null);
    setMessage(null);
  };

  const save = (): void => {
    const providers: AgentProviderSettings[] = [];
    const seen = new Set<string>();
    let duplicate = false;
    let firstInvalidKey: string | null = null;
    for (const draft of drafts) {
      const provider = providerFromDraft(draft);
      const checked = validateAgentProvider(provider);
      if (!checked.ok || checked.provider === null) {
        if (firstInvalidKey === null) firstInvalidKey = draft.key;
        continue;
      }
      if (seen.has(checked.provider.providerId)) {
        duplicate = true;
        if (firstInvalidKey === null) firstInvalidKey = draft.key;
        continue;
      }
      seen.add(checked.provider.providerId);
      providers.push(checked.provider);
    }
    if (firstInvalidKey !== null || duplicate) {
      setMessage(duplicate ? t('agent.settings.error.provider_duplicate') : t('agent.settings.invalid'));
      if (firstInvalidKey !== null) setEditingKey(firstInvalidKey);
      return;
    }
    const activeProvider = providers.find(provider => provider.providerId === config.activeProviderId)
      ?? providers[0];
    const activeModel = activeProvider?.models.find(model => model.id === config.activeModelId)
      ?? activeProvider?.models[0];
    onSave({
      providers,
      activeProviderId: activeProvider?.providerId ?? null,
      activeModelId: activeModel?.id ?? null,
    });
  };

  const errorText = (code: AgentSettingsError): string => t(code);

  return (
    <div className="agent-settings" role="region" aria-label={t('agent.settings.title')}>
      <div className="agent-settings__head">
        <strong>{t('agent.settings.title')}</strong>
        <button type="button" className="agent-icon-button" aria-label={t('agent.settings.close')} onClick={onCancel}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <div className="agent-settings__body">
        <p className="agent-settings__intro">{t('agent.settings.intro')}</p>

        <AgentSetupGuide defaultOpen={config.providers.length === 0} />

        {message !== null ? (
          <p className="agent-settings__message" role="status">{message}</p>
        ) : null}

        {editing === null ? (
        <div className="agent-settings__providers">
          <div className="agent-settings__subhead">
            <span>{t('agent.settings.providers')}</span>
            <button type="button" className="agent-button" onClick={addProvider}>
              <Icon name="plus" size={13} />
              <span>{t('agent.settings.add_provider')}</span>
            </button>
          </div>
          {drafts.length === 0 ? (
            <p className="agent-settings__empty">{t('agent.settings.no_providers')}</p>
          ) : (
            <div className="agent-settings__provider-list">
              {drafts.map(draft => {
                const provider = providerFromDraft(draft);
                const isActive = config.activeProviderId === draft.providerId.trim()
                  && draft.providerId.trim() !== '';
                const models = draft.models.map(model => model.id.trim()).filter(id => id !== '');
                return (
                  <div key={draft.key} className="agent-settings__provider-card">
                    <button
                      type="button"
                      className="agent-settings__provider-open"
                      onClick={() => { setEditingKey(draft.key); setMessage(null); }}
                    >
                      <span className="agent-settings__provider-name">
                        {provider.displayName || t('agent.settings.unnamed_provider')}
                        {isActive ? (
                          <span className="agent-chip">{t('agent.settings.provider_active')}</span>
                        ) : null}
                      </span>
                      <span className="agent-settings__provider-meta">
                        {provider.providerId || '—'} · {provider.baseUrl || '—'}
                      </span>
                      <span className="agent-settings__provider-meta">
                        {t('agent.settings.model_count', { count: models.length })}
                        {models.length > 0 ? ` · ${models.join(', ')}` : ''}
                      </span>
                    </button>
                    <div className="agent-settings__provider-actions">
                      <button
                        type="button"
                        className="agent-icon-button"
                        aria-label={t('agent.settings.edit_provider')}
                        title={t('agent.settings.edit_provider')}
                        onClick={() => { setEditingKey(draft.key); setMessage(null); }}
                      >
                        <Icon name="pencil" size={13} />
                      </button>
                      <button
                        type="button"
                        className="agent-icon-button"
                        aria-label={t('agent.settings.delete_provider')}
                        title={t('agent.settings.delete_provider')}
                        onClick={() => deleteProvider(draft.key)}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="agent-settings__editor">
          <div className="agent-settings__subhead">
            <button
              type="button"
              className="agent-settings__back"
              onClick={() => { setEditingKey(null); setMessage(null); }}
            >
              <Icon name="chevronLeft" size={13} />
              <span>{t('agent.settings.back')}</span>
            </button>
            <span>{t('agent.settings.edit_provider')}</span>
          </div>

          <label className="agent-settings__field">
            <span>{t('agent.settings.provider')}</span>
            <input
              className="input"
              type="text"
              value={editing.providerId}
              aria-invalid={editingErrors.has('agent.settings.error.provider')}
              onChange={event => updateDraft(editing.key, draft => ({ ...draft, providerId: event.target.value }))}
              autoComplete="off"
            />
          </label>
          {editingErrors.has('agent.settings.error.provider') ? (
            <p className="agent-settings__error" role="alert">{errorText('agent.settings.error.provider')}</p>
          ) : null}

          <label className="agent-settings__field">
            <span>{t('agent.settings.display_name')}</span>
            <input
              className="input"
              type="text"
              value={editing.displayName}
              onChange={event => updateDraft(editing.key, draft => ({ ...draft, displayName: event.target.value }))}
              autoComplete="off"
            />
          </label>

          <label className="agent-settings__field">
            <span>{t('agent.settings.base_url')}</span>
            <input
              className="input"
              type="url"
              value={editing.baseUrl}
              placeholder={t('agent.settings.base_url.placeholder')}
              aria-invalid={editingErrors.has('agent.settings.error.base_url')}
              onChange={event => updateDraft(editing.key, draft => ({ ...draft, baseUrl: event.target.value }))}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="agent-settings__hint">{t('agent.settings.base_url.hint')}</p>
          {editingErrors.has('agent.settings.error.base_url') ? (
            <p className="agent-settings__error" role="alert">{errorText('agent.settings.error.base_url')}</p>
          ) : null}

          <label className="agent-settings__field">
            <span>{t('agent.settings.api_key')}</span>
            <input
              className="input"
              type="password"
              value={editing.apiKey}
              placeholder={t('agent.settings.api_key.placeholder')}
              onChange={event => updateDraft(editing.key, draft => ({ ...draft, apiKey: event.target.value }))}
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className="agent-settings__subhead">
            <span>{t('agent.settings.models')}</span>
            <button type="button" className="agent-button" onClick={() => addModel(editing.key)}>
              <Icon name="plus" size={13} />
              <span>{t('agent.settings.add_model')}</span>
            </button>
          </div>

          <div className="agent-settings__models">
            {editing.models.map((model, index) => (
              <div key={model.key} className="agent-settings__model-card">
                <div className="agent-settings__model-head">
                  <strong>{t('agent.settings.model', { index: index + 1 })}</strong>
                  <button
                    type="button"
                    className="agent-icon-button"
                    aria-label={t('agent.settings.remove_model')}
                    title={t('agent.settings.remove_model')}
                    disabled={editing.models.length <= 1}
                    onClick={() => removeModel(editing.key, model.key)}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
                <label className="agent-settings__field">
                  <span>{t('agent.settings.model_id')}</span>
                  <input
                    className="input"
                    type="text"
                    value={model.id}
                    aria-invalid={editingErrors.has('agent.settings.error.model')}
                    onChange={event => updateModel(editing.key, model.key, current => ({ ...current, id: event.target.value }))}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <div className="agent-settings__grid">
                  <label className="agent-settings__field">
                    <span>{t('agent.settings.context_window')}</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      step={1}
                      value={model.contextWindow}
                      aria-invalid={editingErrors.has('agent.settings.error.context')}
                      onChange={event => updateModel(editing.key, model.key, current => ({ ...current, contextWindow: event.target.value }))}
                    />
                  </label>
                  <label className="agent-settings__field">
                    <span>{t('agent.settings.max_tokens')}</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      step={1}
                      value={model.maxTokens}
                      aria-invalid={editingErrors.has('agent.settings.error.max_tokens')}
                      onChange={event => updateModel(editing.key, model.key, current => ({ ...current, maxTokens: event.target.value }))}
                    />
                  </label>
                </div>
                <label className="agent-settings__check">
                  <input
                    type="checkbox"
                    checked={model.vision}
                    onChange={event => updateModel(editing.key, model.key, current => ({ ...current, vision: event.target.checked }))}
                  />
                  <span>{t('agent.settings.vision')}</span>
                </label>
              </div>
            ))}
          </div>

          {editingErrors.size > 0 ? (
            <div className="agent-settings__errors" role="status">
              {uniqueErrors(validateAgentProvider(providerFromDraft(editing)).errors).map(code => (
                <p key={code} className="agent-settings__error">{errorText(code)}</p>
              ))}
            </div>
          ) : null}
        </div>
        )}
      </div>

      <div className="agent-settings__actions">
        <button type="button" className="agent-button agent-button--primary" onClick={save}>
          {t('agent.settings.save')}
        </button>
        <button type="button" className="agent-button" onClick={onCancel}>
          {t('agent.settings.cancel')}
        </button>
      </div>
    </div>
  );
}
