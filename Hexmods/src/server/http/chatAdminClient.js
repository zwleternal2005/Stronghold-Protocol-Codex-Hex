(() => {
  'use strict';

  if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1') return;

  const byId = (id) => document.getElementById(id);
  const input = byId('access');
  const status = byId('status');
  const current = byId('current');
  const moderationStatus = byId('moderation-status');
  const moderationData = byId('moderation-data');
  const playerRows = byId('moderation-players');
  const roomRows = byId('moderation-rooms');
  const banRows = byId('moderation-banned');
  const dialog = byId('operation-dialog');
  const confirmation = byId('confirmation');
  const submit = byId('operation-submit');
  const buttons = ['read', 'publish', 'withdraw', 'moderation-read'].map(byId);
  const operations = {
    'close-room': { label: '关闭房间', description: '关闭此房间，并将房内玩家移出。正在进行的对局也会结束。' },
    'kick-player': { label: '踢出玩家', description: '断开此玩家当前的连接。玩家仍可重新连接。' },
    'ban-ip': { label: '永久封禁 IP', description: '断开此 IP 地址的现有连接，并阻止该地址再次连接，直至解除封禁。' },
    'unban-ip': { label: '解除封禁', description: '解除此 IP 地址的永久封禁，允许该地址重新连接。' },
  };
  const announcementErrors = { 400: '请选择身份并输入 1 到 800 字。', 413: '公告内容过长。', 500: '无法保存，请检查服务端日志。' };
  const moderationErrors = { 400: '操作请求无效。', 403: '操作确认未通过。', 409: '目标状态已变更，请刷新列表。', 500: '无法完成管理请求，请检查服务端日志。' };
  let token = '';
  let pendingOperation = null;
  let activeRequest = null;

  function clearSnapshot() {
    moderationData.hidden = true;
    [playerRows, roomRows, banRows].forEach((rows) => rows.replaceChildren());
  }

  function clearAccess() {
    token = '';
    input.value = '';
    current.textContent = '尚未读取';
    clearSnapshot();
  }

  function setBusy(busy) {
    buttons.forEach((button) => { button.disabled = busy; });
    moderationData.querySelectorAll('button').forEach((button) => { button.disabled = busy; });
  }

  async function request(path, method, payload, feedback, errors, render) {
    if (activeRequest) return;
    if (method !== 'POST') {
      if (input.value && input.value !== token) {
        current.textContent = '尚未读取';
        clearSnapshot();
        token = input.value;
      }
      input.value = '';
    }
    if (!token) {
      feedback.textContent = '请输入管理令牌。';
      input.focus();
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    activeRequest = controller;
    setBusy(true);
    feedback.textContent = '请求中…';
    try {
      const headers = { Authorization: 'Bearer ' + token };
      let body;
      if (payload) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload);
      }
      const response = await fetch(path, {
        method, headers, body, signal, cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error',
      });
      if (signal.aborted) return;
      if (response.status === 401) {
        clearAccess();
        status.textContent = '';
        moderationStatus.textContent = '';
        feedback.textContent = '管理令牌无效。';
        input.focus();
        return;
      }
      if (!response.ok) {
        if (path === '/moderation' && response.status === 404) {
          feedback.textContent = method === 'GET' ? '服务端未启用玩家与房间管理。' : '目标已不存在，请刷新列表。';
        } else {
          feedback.textContent = errors[response.status] || '请求失败（' + response.status + '）。';
        }
        return;
      }
      const data = await response.json();
      if (!signal.aborted) feedback.textContent = render(data);
    } catch (error) {
      if (!signal.aborted) feedback.textContent = '无法读取管理服务响应，请检查连接后重试。';
    } finally {
      if (activeRequest === controller) {
        activeRequest = null;
        setBusy(false);
      }
    }
  }

  function requestAnnouncement(method) {
    const payload = method === 'PUT' ? { role: byId('role').value, text: byId('text').value } : undefined;
    return request('/announcement', method, payload, status, announcementErrors, ({ announcement }) => {
      current.textContent = announcement
        ? (announcement.role === 'creator' ? '制作者' : '系统') + '\n' + announcement.text
        : '暂无公告';
      return { GET: '已读取。', PUT: '已发布。', DELETE: '已撤下。' }[method];
    });
  }

  function resetOperation() {
    pendingOperation = null;
    confirmation.value = '';
    submit.disabled = true;
  }

  function openOperation(action, target, label) {
    if (!token || activeRequest || dialog.open) return;
    resetOperation();
    const operation = operations[action];
    byId('operation-title').textContent = operation.label;
    byId('operation-description').textContent = operation.description;
    byId('operation-target').textContent = label;
    submit.textContent = '确认' + operation.label;
    pendingOperation = { action, target };
    dialog.showModal();
  }

  function operationButton(action, target, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'danger';
    button.textContent = operations[action].label;
    button.onclick = () => openOperation(action, target, label);
    return button;
  }

  function appendRow(rows, values, actions) {
    const row = rows.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      cell.dir = 'auto';
      cell.textContent = value;
    }
    const actionCell = row.insertCell();
    const actionGroup = document.createElement('div');
    actionGroup.className = 'row-actions';
    actionGroup.append(...actions);
    actionCell.append(actionGroup);
  }

  function emptyRow(rows, columns, text) {
    if (rows.rows.length) return;
    const cell = rows.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = text;
  }

  function renderSnapshot({ players, rooms, banned }) {
    clearSnapshot();
    for (const player of players) {
      const name = player.name || '未设置代号';
      const label = '玩家：' + name + '\n玩家 ID：' + player.id;
      const actions = [operationButton('kick-player', player.id, label)];
      if (player.address) {
        actions.push(operationButton('ban-ip', player.id, 'IP 地址：' + player.address + '\n当前玩家：' + name));
      }
      appendRow(playerRows, [name, player.address || '—', player.roomCode || '—'], actions);
    }
    for (const room of rooms) {
      const name = room.name || '未命名房间';
      const label = '房间：' + name + '\n房间码：' + room.code;
      const count = Array.isArray(room.players) ? room.players.length : room.players;
      appendRow(roomRows, [name, room.code, count, room.inMatch ? '对局中' : '等待中'], [
        operationButton('close-room', room.id, label),
      ]);
    }
    for (const ban of banned) {
      const at = new Date(ban.at);
      appendRow(banRows, [ban.address, ban.at == null || Number.isNaN(at.getTime()) ? '—' : at.toLocaleString()], [
        operationButton('unban-ip', ban.address, 'IP 地址：' + ban.address),
      ]);
    }
    emptyRow(playerRows, 4, '当前没有在线玩家。');
    emptyRow(roomRows, 5, '当前没有房间。');
    emptyRow(banRows, 3, '当前没有永久封禁。');
    moderationData.hidden = false;
  }

  function requestModeration(payload) {
    return request('/moderation', payload ? 'POST' : 'GET', payload, moderationStatus, moderationErrors, (snapshot) => {
      renderSnapshot(snapshot);
      return payload ? '已' + operations[payload.action].label + '。' : '已刷新管理列表。';
    });
  }

  byId('read').onclick = () => requestAnnouncement('GET');
  byId('publish').onclick = () => requestAnnouncement('PUT');
  byId('withdraw').onclick = () => requestAnnouncement('DELETE');
  byId('moderation-read').onclick = () => requestModeration();
  byId('operation-cancel').onclick = () => { resetOperation(); dialog.close(); };
  dialog.addEventListener('cancel', resetOperation);
  confirmation.addEventListener('input', () => { submit.disabled = !confirmation.value; });
  submit.onclick = () => {
    if (!dialog.open || !pendingOperation || !confirmation.value || !token || activeRequest) return;
    const payload = { ...pendingOperation, confirmation: confirmation.value };
    resetOperation();
    dialog.close();
    requestModeration(payload);
  };
  addEventListener('pagehide', () => {
    activeRequest?.abort();
    activeRequest = null;
    resetOperation();
    if (dialog.open) dialog.close();
    clearAccess();
    status.textContent = '';
    moderationStatus.textContent = '';
    setBusy(false);
  });

  byId('connect').hidden = true;
  byId('operator').hidden = false;
  setBusy(false);
})();
