// Chat transcript, tool cards, image attachments, model selector and composer.
// User messages can be edited and resent (truncating that turn and everything
// after it). Domain selection is conversation-driven, not read from the host.

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAgentHost } from './host.tsx';
import { agentDomainDefinition } from './registry.ts';
import type { AgentConversation, AgentConversationSnapshot } from './session.ts';
import type { AgentChatItem, AgentImage, AgentModelSettings, AgentProviderSettings } from './types.ts';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

interface Attachment {
  readonly id: string;
  readonly name: string;
  readonly image: AgentImage;
}

export interface AgentChatProps {
  readonly conversation: AgentConversation;
  readonly settings: AgentModelSettings | null;
  readonly providers: readonly AgentProviderSettings[];
  readonly onSelectModel: (providerId: string, modelId: string) => void;
  readonly onOpenSettings: () => void;
}

function imageUrl(image: AgentImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

function routeValue(providerId: string, modelId: string): string {
  return JSON.stringify([providerId, modelId]);
}

function readAttachment(file: File): Promise<AgentImage | null> {
  if (!file.type.startsWith('image/') || file.size > MAX_IMAGE_BYTES) return Promise.resolve(null);
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      if (comma < 0) {
        resolve(null);
        return;
      }
      resolve({
        mimeType: file.type || 'image/png',
        data: result.slice(comma + 1),
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function prettyArgs(args: unknown): string {
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

function ToolStatus({ call }: { readonly call: AgentChatItem['toolCalls'][number] }): React.ReactElement {
  const { t } = useAgentHost();
  const label = call.status === 'running'
    ? t('agent.chat.tool.run')
    : call.status === 'ok' ? t('agent.chat.tool.ok') : t('agent.chat.tool.error');
  return (
    <span className={`agent-tool__status agent-tool__status--${call.status}`}>{label}</span>
  );
}

function ToolCallCard({ call }: { readonly call: AgentChatItem['toolCalls'][number] }): React.ReactElement {
  const { t } = useAgentHost();
  const images = call.images;
  return (
    <div className={`agent-tool agent-tool--${call.status}`} data-tool={call.name}>
      <details open={call.status === 'running' || call.status === 'error'}>
        <summary className="agent-tool__summary">
          <span className="agent-tool__name">{call.name || t('agent.chat.tool')}</span>
          <ToolStatus call={call} />
        </summary>
        <div className="agent-tool__body">
          <div className="agent-tool__label">{t('agent.chat.tool')}</div>
          <pre className="agent-tool__pre">{prettyArgs(call.args)}</pre>
          {call.text !== null ? (
            <>
              <div className="agent-tool__label">{t('agent.chat.tool.result')}</div>
              <pre className="agent-tool__pre agent-tool__pre--result">{call.text}</pre>
            </>
          ) : null}
          {images.length > 0 ? (
            <div className="agent-tool__images">
              {images.map((image, index) => (
                <figure key={`${call.id}-img-${index}`} className="agent-tool__figure">
                  <img
                    src={imageUrl(image)}
                    alt={`${t('agent.chat.tool.image')} ${index + 1}`}
                    className="agent-tool__image"
                  />
                  <figcaption>{t('agent.chat.tool.image')}</figcaption>
                </figure>
              ))}
            </div>
          ) : null}
        </div>
      </details>
    </div>
  );
}

function errorText(error: string, t: (key: string, params?: Readonly<Record<string, string | number>>) => string, onOpenSettings: () => void): React.ReactElement {
  if (error === 'agent.aborted') return <p className="agent-message__error">{t('agent.chat.aborted')}</p>;
  if (error === 'agent.error.no_model') {
    return (
      <div className="agent-message__error" role="alert">
        <span>{t('agent.chat.no_model')}</span>
        <button type="button" className="agent-button" onClick={onOpenSettings}>
          {t('agent.model.configure')}
        </button>
      </div>
    );
  }
  return <p className="agent-message__error" role="alert">{t('agent.chat.error')}: {error}</p>;
}

function MessageItem({
  item,
  onOpenSettings,
  onEdit,
  canEdit,
}: {
  readonly item: AgentChatItem;
  readonly onOpenSettings: () => void;
  readonly onEdit: (item: AgentChatItem) => void;
  readonly canEdit: boolean;
}): React.ReactElement {
  const { t, Icon } = useAgentHost();
  if (item.role === 'user') {
    return (
      <article className="agent-message agent-message--user">
        <div className="agent-message__role">{t('agent.chat.you')}</div>
        {item.images.length > 0 ? (
          <div className="agent-message__images">
            {item.images.map((image, index) => (
              <img
                key={`${item.id}-img-${index}`}
                className="agent-message__image"
                src={imageUrl(image)}
                alt={`${t('agent.chat.attached')} ${index + 1}`}
              />
            ))}
          </div>
        ) : null}
        {item.text !== '' ? <div className="agent-message__text">{item.text}</div> : null}
        <div className="agent-message__actions">
          <button
            type="button"
            className="agent-message__action"
            disabled={!canEdit}
            title={t('agent.chat.edit')}
            aria-label={t('agent.chat.edit')}
            onClick={() => onEdit(item)}
          >
            <Icon name="pencil" size={11} />
            <span>{t('agent.chat.edit')}</span>
          </button>
        </div>
      </article>
    );
  }
  return (
    <article className="agent-message agent-message--assistant">
      <div className="agent-message__role">{t('agent.chat.assistant')}</div>
      {item.thinking !== '' ? (
        <details className="agent-message__thinking">
          <summary>{t('agent.chat.thinking')}</summary>
          <pre>{item.thinking}</pre>
        </details>
      ) : null}
      {item.toolCalls.map(call => <ToolCallCard key={call.id} call={call} />)}
      {item.text !== '' ? <div className="agent-message__text">{item.text}</div> : null}
      {item.error !== null ? errorText(item.error, t, onOpenSettings) : null}
    </article>
  );
}

export function AgentChat({
  conversation,
  settings,
  providers,
  onSelectModel,
  onOpenSettings,
}: AgentChatProps) {
  const { t, Icon } = useAgentHost();
  const snapshot: AgentConversationSnapshot = useSyncExternalStore(
    conversation.subscribe,
    conversation.getSnapshot,
    conversation.getSnapshot,
  );
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const nextAttachment = useRef(0);

  useEffect(() => {
    setInput('');
    setAttachments([]);
    setAttachError(null);
    setEditingId(null);
  }, [conversation.id]);

  useEffect(() => {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [snapshot.items, snapshot.running]);

  const configured = settings !== null;
  const canSend = configured && !snapshot.running && (input.trim() !== '' || attachments.length > 0);
  const allRoutes = providers.flatMap(provider =>
    provider.models.map(model => ({
      providerId: provider.providerId,
      modelId: model.id,
      label: `${provider.displayName || provider.providerId} / ${model.id}`,
    })));
  const selectedRoute = settings === null
    ? ''
    : routeValue(settings.providerId, settings.model);
  const domainLabel = snapshot.domain === null
    ? t('agent.domain.auto')
    : t(agentDomainDefinition(snapshot.domain).labelKey);

  const addFiles = async (files: FileList | readonly File[] | null): Promise<void> => {
    if (files === null) return;
    setAttachError(null);
    const next: Attachment[] = [];
    for (const file of Array.from(files)) {
      const image = await readAttachment(file);
      if (image === null) {
        if (file.size > MAX_IMAGE_BYTES) {
          setAttachError(t('agent.chat.image_too_large', { name: file.name }));
        }
        continue;
      }
      nextAttachment.current += 1;
      next.push({ id: `att-${nextAttachment.current}`, name: file.name, image });
    }
    if (next.length > 0) setAttachments(current => [...current, ...next]);
  };

  const submit = (): void => {
    if (!canSend) return;
    const text = input;
    const images = attachments.map(attachment => attachment.image);
    const target = editingId;
    setInput('');
    setAttachments([]);
    setAttachError(null);
    setEditingId(null);
    if (target !== null) {
      void conversation.editAndResend(target, text, images);
    } else {
      void conversation.send(text, images);
    }
  };

  const startEdit = (item: AgentChatItem): void => {
    if (snapshot.running) return;
    setEditingId(item.id);
    setInput(item.text);
    setAttachError(null);
    setAttachments(item.images.map((image, index) => {
      nextAttachment.current += 1;
      return {
        id: `att-${nextAttachment.current}`,
        name: t('agent.chat.attached'),
        image,
      };
    }));
  };

  const cancelEdit = (): void => {
    setEditingId(null);
    setInput('');
    setAttachments([]);
    setAttachError(null);
  };

  const removeAttachment = (id: string): void => {
    setAttachments(current => current.filter(entry => entry.id !== id));
  };

  return (
    <div className="agent-chat">
      <div className="agent-chat__toolbar">
        <span className="agent-chip agent-chat__domain" title={t('agent.status.domain')}>{domainLabel}</span>
        {allRoutes.length > 0 ? (
          <select
            className="agent-model-select"
            aria-label={t('agent.model.select')}
            title={t('agent.model.select')}
            value={selectedRoute}
            onChange={event => {
              try {
                const parsed = JSON.parse(event.target.value) as unknown;
                if (Array.isArray(parsed) && parsed.length === 2
                  && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
                  onSelectModel(parsed[0], parsed[1]);
                }
              } catch {
                // Ignore a malformed option value; the selection stays unchanged.
              }
            }}
          >
            {settings === null || !allRoutes.some(route =>
              routeValue(route.providerId, route.modelId) === selectedRoute) ? (
              <option value="">{t('agent.model.none')}</option>
            ) : null}
            {providers.map(provider => (
              <optgroup key={provider.providerId} label={provider.displayName || provider.providerId}>
                {provider.models.map(model => (
                  <option key={model.id} value={routeValue(provider.providerId, model.id)}>
                    {provider.displayName || provider.providerId} / {model.id}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : (
          <span className="agent-chip">{t('agent.model.none')}</span>
        )}
      </div>

      <div className="agent-chat__messages" ref={listRef} role="log" aria-live="polite">
        {snapshot.items.length === 0 ? (
          <div className="agent-chat__empty">
            <div className="agent-chat__empty-title">{t('agent.chat.empty.title')}</div>
            <p className="agent-chat__empty-body">{t('agent.chat.empty.body')}</p>
            <div className="agent-chat__empty-domain">
              {snapshot.domain === null ? t('agent.chat.empty.domain_auto') : domainLabel}
            </div>
            {!configured ? (
              <button type="button" className="agent-button agent-button--primary" onClick={onOpenSettings}>
                {t('agent.model.configure')}
              </button>
            ) : null}
          </div>
        ) : (
          snapshot.items.map(item => (
            <MessageItem
              key={item.id}
              item={item}
              onOpenSettings={onOpenSettings}
              onEdit={startEdit}
              canEdit={!snapshot.running && configured}
            />
          ))
        )}
      </div>

      <div className="agent-composer">
        {!configured ? (
          <div className="agent-composer__notice" role="status">
            <span>{t('agent.chat.no_model')}</span>
            <button type="button" className="agent-button" onClick={onOpenSettings}>
              {t('agent.model.configure')}
            </button>
          </div>
        ) : null}
        {editingId !== null ? (
          <div className="agent-composer__editing" role="status">
            <span>{t('agent.chat.editing')}</span>
            <button type="button" className="agent-button" onClick={cancelEdit}>
              {t('agent.chat.edit_cancel')}
            </button>
          </div>
        ) : null}
        {attachments.length > 0 ? (
          <div className="agent-composer__attachments">
            {attachments.map(attachment => (
              <div key={attachment.id} className="agent-composer__attachment">
                <img
                  src={imageUrl(attachment.image)}
                  alt={attachment.name || t('agent.chat.attached')}
                />
                <button
                  type="button"
                  className="agent-icon-button agent-composer__attachment-remove"
                  aria-label={t('agent.chat.remove_image')}
                  title={t('agent.chat.remove_image')}
                  onClick={() => removeAttachment(attachment.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {attachError !== null ? <p className="agent-composer__error" role="alert">{attachError}</p> : null}
        <textarea
          className="agent-composer__input"
          value={input}
          rows={3}
          placeholder={configured ? t('agent.chat.placeholder') : t('agent.chat.placeholder.disabled')}
          aria-label={t('agent.chat.placeholder')}
          disabled={!configured}
          onChange={event => setInput(event.target.value)}
          onPaste={event => {
            const files = event.clipboardData?.files;
            if (files && files.length > 0) {
              void addFiles(files);
            }
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="agent-composer__actions">
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={event => {
              void addFiles(event.currentTarget.files);
              event.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            className="agent-button"
            disabled={!configured}
            title={t('agent.chat.attach')}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="image" size={13} />
            <span>{t('agent.chat.attach')}</span>
          </button>
          {snapshot.running ? (
            <button
              type="button"
              className="agent-button agent-button--danger"
              onClick={() => conversation.stop()}
            >
              {t('agent.chat.stop')}
            </button>
          ) : (
            <button
              type="button"
              className="agent-button agent-button--primary"
              disabled={!canSend}
              onClick={submit}
            >
              {t(editingId !== null ? 'agent.chat.resend' : 'agent.chat.send')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
