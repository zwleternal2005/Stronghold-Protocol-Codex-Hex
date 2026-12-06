import { useId, useLayoutEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { net } from '../net.js';
import { html } from './components.js';

const LABELS = { lobby: '大厅聊天', room: '房间聊天', match: '对局聊天' };
const POLL_MS = 2500;
const MAX_LENGTH = 200;
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const tooLong = (text) => Array.from(text).length > MAX_LENGTH;

// The server derives membership from the session. channelKey only resets local state on navigation.
export function ChannelChat({ scope, channelKey, enabled, online }) {
  if (!enabled || !Object.hasOwn(LABELS, scope)) return null;
  return html`<${ChatPanel} key=${`${scope}:${channelKey ?? ''}`} scope=${scope} online=${online} />`;
}

function accepted(reply) {
  return reply?.ok !== false && (reply?.ok === true || reply?.t === 'ok');
}

function time(at) {
  if (typeof at !== 'number' && typeof at !== 'string') return null;
  const date = new Date(at);
  if (!Number.isFinite(+date)) return null;
  return html`<time dateTime=${date.toISOString()}>${timeFormat.format(date)}</time>`;
}

function stopKey(event) {
  event.stopPropagation();
}

function ChatPanel({ scope, online }) {
  const [chat, setChat] = useState(null);
  const [announcement, setAnnouncement] = useState(null);
  const [readFailed, setReadFailed] = useState(false);
  const [collapsed, setCollapsed] = useState(scope === 'match');
  const [minimized, setMinimized] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const input = useRef(null);
  const history = useRef(null);
  const following = useRef(true);
  const composing = useRef(false);
  const sendPending = useRef(false);
  const refresh = useRef(null);
  const historyId = useId();
  const hintId = useId();
  const contentId = useId();

  useLayoutEffect(() => {
    if (!online) return;
    let active = true;
    let pending = false;
    let refreshAgain = false;
    let announcementUpdates = 0;
    let timer;
    const unsubscribe = net.on('chat.announcement', (message) => {
      announcementUpdates++;
      setAnnouncement(message.announcement);
    });

    async function load() {
      if (!active) return;
      clearTimeout(timer);
      if (pending) {
        refreshAgain = true;
        return;
      }
      if (net.status !== 'online') {
        timer = setTimeout(load, POLL_MS);
        return;
      }
      pending = true;
      const updatesAtRequest = announcementUpdates;
      try {
        const reply = await net.request('chat.state', { scope });
        if (!active) return;
        const next = reply?.chat;
        if (!accepted(reply) || next?.scope !== scope || !Array.isArray(next.messages)) {
          setReadFailed(true);
          return;
        }
        setChat(next);
        if (updatesAtRequest === announcementUpdates) setAnnouncement(next.announcement);
        setReadFailed(false);
      } catch {
        if (active) setReadFailed(true);
      } finally {
        pending = false;
        if (active && refreshAgain) {
          refreshAgain = false;
          void load();
        } else if (active) {
          timer = setTimeout(load, POLL_MS);
        }
      }
    }

    refresh.current = load;
    void load();
    return () => {
      active = false;
      refresh.current = null;
      unsubscribe();
      clearTimeout(timer);
    };
  }, [online, scope]);

  const lastMessage = chat?.messages.at(-1)?.id;
  useLayoutEffect(() => {
    const list = history.current;
    if (list && !collapsed && !minimized && following.current) list.scrollTop = list.scrollHeight;
  }, [chat?.key, lastMessage, collapsed, minimized]);

  function onHistoryScroll(event) {
    const list = event.currentTarget;
    if (!collapsed && !minimized) following.current = list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
  }

  async function send() {
    if (sendPending.current || composing.current) return;
    const original = input.current?.value ?? '';
    const text = original.trim();
    if (!text) return;
    if (tooLong(text)) {
      setSendError('每条消息最多 200 字');
      return;
    }
    if (!online || net.status !== 'online') {
      setSendError('连接后即可发送');
      return;
    }
    sendPending.current = true;
    setSending(true);
    setSendError('');
    try {
      const reply = await net.request('chat.send', { scope, text });
      if (!accepted(reply)) throw new Error('chat.send was rejected');
      if (!input.current) return;
      if (!composing.current) setDraft((current) => current === original ? '' : current);
      void refresh.current?.();
    } catch (error) {
      if (input.current) setSendError(error?.code === 'RATE' ? '发送过快，请稍后重试' : '消息发送失败，请重试');
    } finally {
      sendPending.current = false;
      if (input.current) setSending(false);
    }
  }

  function onInput(event) {
    const value = event.currentTarget.value;
    setDraft(value);
    if (!composing.current && tooLong(value.trim())) setSendError('每条消息最多 200 字');
    else if (sendError) setSendError('');
  }

  function onInputKeyDown(event) {
    stopKey(event);
    if (event.key !== 'Enter' || event.isComposing || composing.current || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) void send();
  }

  const connection = !online ? '未连接到服务器'
    : readFailed ? '消息读取失败，正在重试'
    : !chat ? '正在读取消息…' : '';
  const status = connection || sendError;

  return html`<section class="channel-chat" data-scope=${scope} data-collapsed=${String(collapsed)}
      data-minimized=${scope === 'match' ? String(minimized) : undefined} data-testid="channel-chat" aria-label=${LABELS[scope]}
      onKeyDown=${stopKey} onKeyPress=${stopKey} onKeyUp=${stopKey}>
    <div id=${contentId} class="channel-chat__content" hidden=${minimized}>
      <header class="channel-chat__header">
        <strong>${LABELS[scope]}</strong>
        ${scope === 'match' ? html`<button class="channel-chat__toggle" type="button" data-testid="channel-chat-toggle"
            aria-expanded=${String(!collapsed)} aria-controls=${historyId} onClick=${() => setCollapsed(!collapsed)}>
          ${collapsed ? '展开消息' : '收起消息'}
        </button>` : null}
      </header>
      <div class="channel-chat__announcement" data-testid="channel-chat-announcement" role="region" aria-label="置顶公告"
          data-role=${announcement?.role}>
        <div class="channel-chat__meta">
          <b>${announcement ? announcement.role === 'creator' ? '制作者' : '系统' : '公告'}</b>
          ${announcement ? time(announcement.at) : null}
        </div>
        <p class="channel-chat__announcement-text" tabindex=${announcement ? 0 : undefined}>${announcement?.text ?? '暂无公告'}</p>
      </div>
      <div id=${historyId} class="channel-chat__history" data-testid="channel-chat-history" ref=${history} hidden=${collapsed}
          role="region" aria-label="近期消息" tabindex="0" onScroll=${onHistoryScroll}>
        ${chat?.messages.length ? html`<ul class="channel-chat__messages">
          ${chat.messages.map((message) => html`<li key=${message.id} class="channel-chat__message" data-testid="channel-chat-message">
            <div class="channel-chat__meta"><b>${message.name}</b>${time(message.at)}</div>
            <p>${message.text}</p>
          </li>`)}
        </ul>` : !status ? html`<p class="channel-chat__empty">暂无聊天消息</p>` : null}
      </div>
      <div class="channel-chat__compose">
        <input class="channel-chat__input" type="text" ref=${input} value=${draft} maxlength=${2 * MAX_LENGTH}
            placeholder="输入聊天消息" aria-label="聊天消息" aria-describedby=${hintId} data-testid="channel-chat-input"
            autocomplete="off" enterkeyhint="send" disabled=${!online} onInput=${onInput} onKeyDown=${onInputKeyDown}
            onBlur=${() => { composing.current = false; }}
            oncompositionstart=${() => { composing.current = true; }}
            oncompositionend=${(event) => { composing.current = false; onInput(event); }} />
        <button class="channel-chat__send" type="button" data-testid="channel-chat-send"
            disabled=${!online || sending || !draft.trim()} onClick=${send}>${sending ? '发送中' : '发送'}</button>
      </div>
    </div>
    <div class="channel-chat__footer">
      <span id=${hintId} hidden=${minimized}>每条最多 200 字</span>
      <span class="channel-chat__status" data-testid="channel-chat-status" role="status" hidden=${minimized}>${status}</span>
      ${scope === 'match' ? html`<button class="channel-chat__toggle channel-chat__panel-toggle" type="button"
          data-testid="channel-chat-panel-toggle" aria-expanded=${String(!minimized)} aria-controls=${contentId}
          aria-label=${minimized ? '展开对局聊天' : '收起对局聊天'} onClick=${() => setMinimized(!minimized)}>
        ${minimized ? '展开聊天' : '收起'}
      </button>` : null}
    </div>
  </section>`;
}
