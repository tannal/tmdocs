import { EditorController } from './editor/editor-controller';

const getDefaultRoom = (): string => {
  const params = new URLSearchParams(window.location.search);
  return params.get('room')?.trim() || 'demo-room';
};

const getWsEndpoint = (): string => {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('ws');
  if (fromQuery) {
    return fromQuery;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.hostname || 'localhost';
  return `${protocol}//${host}:8787`;
};

export const createApp = (root: HTMLElement): void => {
  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div>
          <h1>TM Docs</h1>
          <p>Canvas + Vanilla TypeScript + Bun + Yjs</p>
        </div>
        <div class="toolbar">
          <label class="room-field">
            <span>Room</span>
            <input id="room-input" type="text" value="${getDefaultRoom()}" />
          </label>
          <button id="room-apply" type="button">切换房间</button>
          <button id="insert-table" type="button">插入表格</button>
          <span id="status-pill" class="status-pill">连接中…</span>
        </div>
      </header>
      <section class="tips">
        <span>快捷键：Ctrl/Cmd+A 全选</span>
        <span>Ctrl/Cmd+Z 撤销</span>
        <span>Ctrl/Cmd+Shift+Z / Ctrl+Y 重做</span>
        <span>Ctrl/Cmd+Alt+T 插入表格</span>
      </section>
      <main class="workspace">
        <div class="canvas-shell" id="editor-host">
          <canvas id="editor-canvas"></canvas>
          <textarea id="editor-input" class="hidden-input" spellcheck="false" aria-label="document input"></textarea>
        </div>
      </main>
      <div id="editor-context-menu" class="context-menu" aria-hidden="true">
        <button type="button" class="context-menu__item" data-action="copy">复制</button>
        <button type="button" class="context-menu__item" data-action="cut">剪切</button>
        <button type="button" class="context-menu__item" data-action="paste">粘贴</button>
        <button type="button" class="context-menu__item" data-action="delete">删除</button>
        <button type="button" class="context-menu__item" data-action="select-all">全选</button>
        <button type="button" class="context-menu__item" data-action="undo">撤销</button>
        <button type="button" class="context-menu__item" data-action="redo">重做</button>
        <button type="button" class="context-menu__item" data-action="insert-table">插入表格</button>
      </div>
      <footer class="footer">
        <span>当前房间：<strong id="room-display">${getDefaultRoom()}</strong></span>
        <span>支持文本、图片、表格、撤销重做、中文输入和实时协同</span>
      </footer>
    </div>
  `;

  const host = root.querySelector<HTMLElement>('#editor-host');
  const canvas = root.querySelector<HTMLCanvasElement>('#editor-canvas');
  const textarea = root.querySelector<HTMLTextAreaElement>('#editor-input');
  const statusElement = root.querySelector<HTMLElement>('#status-pill');
  const roomElement = root.querySelector<HTMLElement>('#room-display');
  const roomInput = root.querySelector<HTMLInputElement>('#room-input');
  const roomApplyButton = root.querySelector<HTMLButtonElement>('#room-apply');
  const insertTableButton = root.querySelector<HTMLButtonElement>('#insert-table');
  const contextMenu = root.querySelector<HTMLElement>('#editor-context-menu');

  if (!host || !canvas || !textarea || !statusElement || !roomElement || !roomInput || !roomApplyButton || !insertTableButton || !contextMenu) {
    throw new Error('Failed to initialize application UI');
  }

  const controller = new EditorController({
    host,
    canvas,
    textarea,
    roomId: getDefaultRoom(),
    wsEndpoint: getWsEndpoint(),
    statusElement,
    roomElement,
    contextMenu,
  });

  roomApplyButton.addEventListener('click', () => {
    controller.setRoom(roomInput.value);
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomInput.value.trim() || 'demo-room');
    window.history.replaceState(null, '', url);
    controller.focus();
  });

  roomInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      roomApplyButton.click();
    }
  });

  insertTableButton.addEventListener('click', () => {
    controller.insertTable();
    controller.focus();
  });

  window.addEventListener('beforeunload', () => controller.destroy(), { once: true });
  controller.focus();
};
