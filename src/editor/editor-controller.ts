import { extractSelectionText, getSelectedImage, insertText as previewInsertText, selectDocument } from './commands';
import { clampSelection, createInitialDocument, movePointLeft, movePointRight } from './document';
import { CollaborationClient } from './collab/client';
import { loadRoomUpdate, observeRoomPersistence } from './collab/local-store';
import { YDocBinding } from './collab/yjs-binding';
import { EditorHistory } from './history';
import { hitTestPoint, getCaretLayout, moveCaretVertically } from './layout/hit-test';
import { getSelectionRects, LayoutEngine } from './layout/layout-engine';
import { collapseToEnd, collapseToStart, isCollapsed, normalizeSelection } from './selection';
import type {
  CaretLayout,
  CollaborationStatus,
  DocumentModel,
  LayoutSnapshot,
  RemotePresence,
  SelectionRange,
} from './types';
import { attachClipboardHandlers } from './clipboard/clipboard';
import { attachImeHandlers } from './input/ime';
import { attachKeyboardHandlers } from './input/keyboard';
import { attachMouseHandlers } from './input/mouse';
import { Renderer } from './render/renderer';

export type EditorControllerOptions = {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  textarea: HTMLTextAreaElement;
  roomId: string;
  wsEndpoint: string;
  statusElement: HTMLElement;
  roomElement: HTMLElement;
  contextMenu: HTMLElement;
};

const CARET_BLINK_MS = 530;
const CARET_SCROLL_MARGIN = 56;
const MIN_VIEWPORT_WIDTH = 320;
const MIN_VIEWPORT_HEIGHT = 360;

const readFileAsDataUrl = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const loadImageSize = (src: string): Promise<{ width: number; height: number }> =>
  new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth || 240, height: image.naturalHeight || 160 });
    image.onerror = () => resolve({ width: 240, height: 160 });
    image.src = src;
  });

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

type ContextMenuAction = 'copy' | 'cut' | 'paste' | 'delete' | 'select-all' | 'undo' | 'redo' | 'insert-table';

export class EditorController {
  private binding!: YDocBinding;
  private history!: EditorHistory;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layoutEngine: LayoutEngine;
  private readonly renderer: Renderer;
  private readonly cleanups: Array<() => void> = [];
  private collab!: CollaborationClient;
  private roomCleanups: Array<() => void> = [];
  private doc: DocumentModel = { blocks: [] };
  private selection: SelectionRange = {
    anchor: { blockIndex: 0, kind: 'paragraph', offset: 0 },
    focus: { blockIndex: 0, kind: 'paragraph', offset: 0 },
  };
  private layout: LayoutSnapshot | null = null;
  private remotes: RemotePresence[] = [];
  private composingText = '';
  private dragging = false;
  private focused = false;
  private caretVisible = true;
  private caretBlinkTimer: number | null = null;
  private roomId = '';
  private roomSessionToken = 0;
  private contextMenuVisible = false;

  constructor(private readonly options: EditorControllerOptions) {
    const context = options.canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context is not available');
    }

    this.ctx = context;
    this.layoutEngine = new LayoutEngine(context);
    this.renderer = new Renderer(() => this.render());
    this.startRoomSession(options.roomId);

    this.cleanups.push(
      attachKeyboardHandlers(this.options.textarea, {
        onMoveLeft: (extend) => this.moveHorizontal(-1, extend),
        onMoveRight: (extend) => this.moveHorizontal(1, extend),
        onMoveUp: (extend) => this.moveVertical(-1, extend),
        onMoveDown: (extend) => this.moveVertical(1, extend),
        onBackspace: () => this.applySelection(this.binding.deleteBackward(this.selection)),
        onDelete: () => this.applySelection(this.binding.deleteForward(this.selection)),
        onEnter: () => this.insertText('\n'),
        onUndo: () => this.undo(),
        onRedo: () => this.redo(),
        onSelectAll: () => this.setSelection(selectDocument(this.doc)),
        onInsertTable: () => this.insertTable(),
        onEscape: () => this.options.textarea.blur(),
      }),
    );

    this.cleanups.push(
      attachImeHandlers(this.options.textarea, {
        onTextInput: (value) => this.insertText(value),
        onCompositionStart: () => {
          this.composingText = '';
          this.restartCaretBlink();
          this.render();
          this.ensureCaretVisible();
        },
        onCompositionUpdate: (value) => {
          this.composingText = value;
          this.restartCaretBlink();
          this.render();
          this.ensureCaretVisible();
        },
        onCompositionEnd: (value) => {
          this.composingText = '';
          if (value.length > 0) {
            this.insertText(value);
          } else {
            this.restartCaretBlink();
            this.render();
            this.ensureCaretVisible();
          }
        },
        onFocus: () => {
          this.focused = true;
          this.restartCaretBlink();
          this.render();
          this.ensureCaretVisible();
        },
        onBlur: () => {
          this.focused = false;
          this.dragging = false;
          this.stopCaretBlink();
          this.caretVisible = true;
          this.render();
        },
      }),
    );

    this.cleanups.push(
      attachMouseHandlers(this.options.canvas, {
        onPointerDown: (_event, point) => this.handlePointerDown(point),
        onPointerMove: (_event, point) => this.handlePointerMove(point),
        onPointerUp: () => {
          this.dragging = false;
        },
      }),
    );

    this.cleanups.push(
      attachClipboardHandlers(this.options.textarea, {
        onCopy: (event) => this.handleCopy(event),
        onCut: async (event) => {
          await this.handleCopy(event);
          if (!isCollapsed(this.selection)) {
            this.applySelection(this.binding.deleteSelection(this.selection));
          }
        },
        onPaste: (event) => this.handlePaste(event),
      }),
    );

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      this.dragging = false;

      const point = this.toCanvasPoint(event);
      if (!this.isPointInsideCurrentSelection(point)) {
        this.setSelection(this.createSelectionAtPoint(point));
      }

      this.openContextMenu(event.clientX, event.clientY);
    };
    this.options.canvas.addEventListener('contextmenu', onContextMenu);
    this.cleanups.push(() => this.options.canvas.removeEventListener('contextmenu', onContextMenu));

    const onDocumentPointerDown = (event: PointerEvent): void => {
      if (!this.contextMenuVisible) {
        return;
      }

      if (event.target instanceof Node && this.options.contextMenu.contains(event.target)) {
        return;
      }

      this.hideContextMenu();
    };
    document.addEventListener('pointerdown', onDocumentPointerDown);
    this.cleanups.push(() => document.removeEventListener('pointerdown', onDocumentPointerDown));

    const onDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !this.contextMenuVisible) {
        return;
      }

      event.preventDefault();
      this.hideContextMenu(true);
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    this.cleanups.push(() => document.removeEventListener('keydown', onDocumentKeyDown));

    const onContextMenuClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Element)) {
        return;
      }

      const action = event.target.closest<HTMLButtonElement>('[data-action]')?.dataset.action as ContextMenuAction | undefined;
      if (!action) {
        return;
      }

      void this.runContextMenuAction(action);
    };
    this.options.contextMenu.addEventListener('click', onContextMenuClick);
    this.cleanups.push(() => this.options.contextMenu.removeEventListener('click', onContextMenuClick));

    const onResize = (): void => {
      this.render();
      this.ensureCaretVisible();
    };
    window.addEventListener('resize', onResize);
    this.cleanups.push(() => window.removeEventListener('resize', onResize));

    this.render();
  }

  destroy(): void {
    this.hideContextMenu();
    this.stopCaretBlink();
    this.stopRoomSession();
    this.cleanups.forEach((cleanup) => cleanup());
  }

  focus(): void {
    requestAnimationFrame(() => {
      this.options.textarea.focus({ preventScroll: true });
      const offset = this.options.textarea.value.length;
      this.options.textarea.setSelectionRange(offset, offset);
      if (document.activeElement === this.options.textarea) {
        this.focused = true;
        this.restartCaretBlink();
        this.render();
        this.ensureCaretVisible();
      }
    });
  }

  undo(): void {
    this.history.undo();
    this.syncPresence();
    this.restartCaretBlink();
    this.render();
    this.ensureCaretVisible();
  }

  redo(): void {
    this.history.redo();
    this.syncPresence();
    this.restartCaretBlink();
    this.render();
    this.ensureCaretVisible();
  }

  insertTable(): void {
    this.applySelection(this.binding.insertTable(this.selection, 3, 3));
  }

  setRoom(roomId: string): void {
    const nextRoom = roomId.trim() || 'demo-room';
    if (nextRoom === this.options.roomElement.textContent) {
      return;
    }

    this.hideContextMenu();
    this.startRoomSession(nextRoom);
    this.render();
    this.ensureCaretVisible();
  }

  private startRoomSession(roomId: string): void {
    if (this.roomCleanups.length > 0) {
      this.stopRoomSession();
    }

    const sessionToken = this.roomSessionToken + 1;
    this.roomSessionToken = sessionToken;
    this.roomId = roomId;

    const binding = new YDocBinding();
    const history = new EditorHistory(binding.undoManager);
    const collab = new CollaborationClient(binding, roomId, this.options.wsEndpoint, {
      autoConnect: false,
      onFirstSync: () => {
        if (this.roomSessionToken !== sessionToken || this.binding !== binding || this.collab !== collab) {
          return;
        }

        if (!binding.hasContent()) {
          binding.initializeEmpty(createInitialDocument(), 'local');
        }
      },
    });

    this.binding = binding;
    this.history = history;
    this.collab = collab;
    this.options.roomElement.textContent = roomId;
    this.doc = binding.getDocument();
    this.selection = this.createDefaultSelection(this.doc);
    this.remotes = [];
    this.composingText = '';
    this.dragging = false;

    this.roomCleanups = [
      binding.onChange((doc, meta) => {
        this.doc = doc;
        if (meta.source !== 'local') {
          this.selection = clampSelection(this.doc, this.selection);
        }
        this.render();
      }),
      collab.onPresenceChange((remotes) => {
        this.remotes = remotes;
        this.render();
      }),
      collab.onStatusChange((status) => {
        this.updateStatusLabel(status);
      }),
    ];

    this.syncPresence(collab);
    void this.restoreRoomSnapshot(roomId, binding, collab, sessionToken);
  }

  private stopRoomSession(): void {
    this.roomSessionToken += 1;
    const cleanups = this.roomCleanups;
    this.roomCleanups = [];
    cleanups.forEach((cleanup) => cleanup());

    this.remotes = [];
    this.collab.destroy();
    this.binding.destroy();
  }

  private async restoreRoomSnapshot(
    roomId: string,
    binding: YDocBinding,
    collab: CollaborationClient,
    sessionToken: number,
  ): Promise<void> {
    const update = await loadRoomUpdate(roomId);
    if (this.roomSessionToken !== sessionToken || this.binding !== binding || this.collab !== collab) {
      return;
    }

    if (update && update.length > 0) {
      binding.applyRemoteUpdate(update);
      this.selection = clampSelection(binding.getDocument(), this.selection);
      this.syncPresence(collab);
    }

    if (this.roomSessionToken !== sessionToken || this.binding !== binding || this.collab !== collab) {
      return;
    }

    this.roomCleanups.push(observeRoomPersistence(roomId, binding));
    collab.connect();
  }

  private createDefaultSelection(doc: DocumentModel): SelectionRange {
    return clampSelection(doc, {
      anchor: { blockIndex: 0, kind: 'paragraph', offset: 0 },
      focus: { blockIndex: 0, kind: 'paragraph', offset: 0 },
    });
  }

  private updateStatusLabel(status: CollaborationStatus): void {
    this.options.statusElement.textContent =
      status === 'connected' ? '已连接' : status === 'connecting' ? '连接中…' : '离线编辑中';
  }

  private getVisualState(): { doc: DocumentModel; selection: SelectionRange } {
    if (this.composingText.length === 0) {
      return { doc: this.doc, selection: this.selection };
    }

    return previewInsertText(this.doc, this.selection, this.composingText);
  }

  private restartCaretBlink(): void {
    this.stopCaretBlink();
    this.caretVisible = true;
    this.scheduleCaretBlink();
  }

  private scheduleCaretBlink(): void {
    if (!this.focused || !isCollapsed(this.selection)) {
      return;
    }

    this.caretBlinkTimer = window.setTimeout(() => {
      this.caretBlinkTimer = null;
      if (!this.focused || !isCollapsed(this.selection)) {
        this.caretVisible = true;
        this.render();
        return;
      }

      this.caretVisible = !this.caretVisible;
      this.render();
      this.scheduleCaretBlink();
    }, CARET_BLINK_MS);
  }

  private stopCaretBlink(): void {
    if (this.caretBlinkTimer !== null) {
      window.clearTimeout(this.caretBlinkTimer);
      this.caretBlinkTimer = null;
    }
  }

  private resolveCaretLayout(layout: LayoutSnapshot, selection: SelectionRange): CaretLayout | undefined {
    return (
      getCaretLayout(layout, selection.focus) ??
      getCaretLayout(layout, normalizeSelection(selection).focus) ??
      layout.carets[0]
    );
  }

  private render(): void {
    const hostRect = this.options.host.getBoundingClientRect();
    const viewportWidth = Math.max(MIN_VIEWPORT_WIDTH, Math.floor(this.options.host.clientWidth || hostRect.width));
    const viewportHeight = Math.max(MIN_VIEWPORT_HEIGHT, Math.floor(window.innerHeight - hostRect.top - 24));
    const { doc, selection } = this.getVisualState();
    const layout = this.layoutEngine.layout(doc, selection, {
      viewportWidth,
      viewportHeight,
    });

    this.layout = layout;

    const canvasHeight = Math.max(viewportHeight, Math.ceil(layout.page.height + 40));
    const dpr = window.devicePixelRatio || 1;
    this.options.canvas.width = Math.max(1, Math.floor(viewportWidth * dpr));
    this.options.canvas.height = Math.max(1, Math.floor(canvasHeight * dpr));
    this.options.canvas.style.width = `${viewportWidth}px`;
    this.options.canvas.style.height = `${canvasHeight}px`;
    this.updateTextareaPosition(layout, selection);

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.font = '16px system-ui, -apple-system, BlinkMacSystemFont, sans-serif';

    this.renderer.render(this.ctx, {
      doc,
      layout,
      selection,
      remotes: this.remotes,
      focused: this.focused,
      caretVisible: this.caretVisible,
      roomId: this.roomId,
    }, {
      width: viewportWidth,
      height: canvasHeight,
    });
  }

  private updateTextareaPosition(layout: LayoutSnapshot, selection: SelectionRange): void {
    const caret = this.resolveCaretLayout(layout, selection);
    const height = Math.max(24, Math.round(caret?.height ?? 24));
    const minX = Math.round(layout.page.x + 8);
    const maxX = Math.round(layout.page.x + layout.page.width - 8);
    const minY = Math.round(layout.page.y + 8);
    const maxY = Math.round(layout.page.y + layout.page.height - height - 8);
    const x = clamp(Math.round(caret?.x ?? layout.page.x + 16), minX, Math.max(minX, maxX));
    const y = clamp(Math.round(caret?.y ?? layout.page.y + 16), minY, Math.max(minY, maxY));

    this.options.textarea.style.left = `${x}px`;
    this.options.textarea.style.top = `${y}px`;
    this.options.textarea.style.width = '2px';
    this.options.textarea.style.height = `${height}px`;
    this.options.textarea.style.lineHeight = `${height}px`;
    this.options.textarea.style.fontSize = `${Math.max(16, Math.round(height * 0.75))}px`;
  }

  private ensureCaretVisible(): void {
    if (!this.layout) {
      return;
    }

    const { selection } = this.getVisualState();
    const caret = this.resolveCaretLayout(this.layout, selection);
    if (!caret) {
      return;
    }

    const hostRect = this.options.host.getBoundingClientRect();
    const caretTop = hostRect.top + caret.y;
    const caretBottom = caretTop + caret.height;
    const minVisibleY = CARET_SCROLL_MARGIN;
    const maxVisibleY = window.innerHeight - CARET_SCROLL_MARGIN;

    if (caretTop < minVisibleY) {
      window.scrollBy({ top: caretTop - minVisibleY, left: 0, behavior: 'auto' });
      return;
    }

    if (caretBottom > maxVisibleY) {
      window.scrollBy({ top: caretBottom - maxVisibleY, left: 0, behavior: 'auto' });
    }
  }

  private getSelectionContent(): { image: ReturnType<typeof getSelectedImage>; text: string } {
    return {
      image: getSelectedImage(this.doc, this.selection),
      text: extractSelectionText(this.doc, this.selection),
    };
  }

  private createSelectionAtPoint(point: { x: number; y: number }): SelectionRange {
    if (!this.layout) {
      return this.selection;
    }

    const imageLayout = this.layout.blockLayouts.find(
      (layout) =>
        layout.type === 'image' &&
        point.x >= layout.rect.x &&
        point.x <= layout.rect.x + layout.rect.width &&
        point.y >= layout.rect.y &&
        point.y <= layout.rect.y + layout.rect.height,
    );

    if (imageLayout && imageLayout.type === 'image') {
      return {
        anchor: { blockIndex: imageLayout.blockIndex, kind: 'image', offset: 0 },
        focus: { blockIndex: imageLayout.blockIndex, kind: 'image', offset: 1 },
      };
    }

    const caret = hitTestPoint(this.layout, point.x, point.y);
    return { anchor: caret, focus: caret };
  }

  private isPointInsideCurrentSelection(point: { x: number; y: number }): boolean {
    if (!this.layout) {
      return false;
    }

    return getSelectionRects(this.doc, this.layout.blockLayouts, this.selection).some(
      (rect) =>
        point.x >= rect.x &&
        point.x <= rect.x + rect.width &&
        point.y >= rect.y &&
        point.y <= rect.y + rect.height,
    );
  }

  private toCanvasPoint(event: MouseEvent): { x: number; y: number } {
    const rect = this.options.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private getContextMenuItem(action: ContextMenuAction): HTMLButtonElement | null {
    return this.options.contextMenu.querySelector(`[data-action="${action}"]`);
  }

  private updateContextMenuState(): void {
    const { image, text } = this.getSelectionContent();
    const hasSelection = !isCollapsed(this.selection);
    const hasCopyableSelection = Boolean(image) || text.length > 0;
    const canUseClipboard = 'clipboard' in navigator;

    this.getContextMenuItem('copy')?.toggleAttribute('disabled', !hasCopyableSelection);
    this.getContextMenuItem('cut')?.toggleAttribute('disabled', !hasSelection || !hasCopyableSelection);
    this.getContextMenuItem('paste')?.toggleAttribute('disabled', !canUseClipboard);
    this.getContextMenuItem('delete')?.toggleAttribute('disabled', !hasSelection);
  }

  private openContextMenu(clientX: number, clientY: number): void {
    this.updateContextMenuState();
    this.contextMenuVisible = true;
    this.options.contextMenu.classList.add('context-menu--visible');
    this.options.contextMenu.setAttribute('aria-hidden', 'false');
    this.options.contextMenu.style.left = `${clientX}px`;
    this.options.contextMenu.style.top = `${clientY}px`;

    const margin = 8;
    const width = this.options.contextMenu.offsetWidth;
    const height = this.options.contextMenu.offsetHeight;
    this.options.contextMenu.style.left = `${clamp(clientX, margin, Math.max(margin, window.innerWidth - width - margin))}px`;
    this.options.contextMenu.style.top = `${clamp(clientY, margin, Math.max(margin, window.innerHeight - height - margin))}px`;
  }

  private hideContextMenu(restoreFocus = false): void {
    this.contextMenuVisible = false;
    this.options.contextMenu.classList.remove('context-menu--visible');
    this.options.contextMenu.setAttribute('aria-hidden', 'true');
    if (restoreFocus) {
      this.focus();
    }
  }

  private async writeImageSourceToClipboard(src: string): Promise<boolean> {
    if (!src.startsWith('data:image/') || !('clipboard' in navigator) || !('ClipboardItem' in window)) {
      return false;
    }

    try {
      const response = await fetch(src);
      const blob = await response.blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      return true;
    } catch {
      return false;
    }
  }

  private async copySelectionToClipboard(): Promise<void> {
    if (!('clipboard' in navigator)) {
      return;
    }

    const { image, text } = this.getSelectionContent();
    if (image) {
      const copiedBinary = await this.writeImageSourceToClipboard(image.src);
      if (!copiedBinary) {
        try {
          await navigator.clipboard.writeText(image.src);
        } catch {
          // ignore clipboard write errors
        }
      }
      return;
    }

    if (text.length === 0) {
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore clipboard write errors
    }
  }

  private async insertImageFromBlob(blob: Blob, alt?: string): Promise<void> {
    const src = await readFileAsDataUrl(blob);
    const size = await loadImageSize(src);
    this.applySelection(this.binding.insertImage(this.selection, { src, ...size, alt }));
  }

  private async insertClipboardText(text: string): Promise<void> {
    if (text.startsWith('data:image/')) {
      const size = await loadImageSize(text);
      this.applySelection(this.binding.insertImage(this.selection, { src: text, ...size }));
      return;
    }

    if (text.length > 0) {
      this.insertText(text);
    }
  }

  private async pasteFromClipboard(): Promise<void> {
    if (!('clipboard' in navigator)) {
      return;
    }

    if (typeof navigator.clipboard.read === 'function') {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((type) => type.startsWith('image/'));
          if (imageType) {
            await this.insertImageFromBlob(await item.getType(imageType));
            return;
          }
        }

        const textItem = items.find((item) => item.types.includes('text/plain'));
        if (textItem) {
          await this.insertClipboardText(await (await textItem.getType('text/plain')).text());
          return;
        }
      } catch {
        // ignore and fall back to plain text reads
      }
    }

    try {
      await this.insertClipboardText(await navigator.clipboard.readText());
    } catch {
      // ignore clipboard read errors
    }
  }

  private async runContextMenuAction(action: ContextMenuAction): Promise<void> {
    switch (action) {
      case 'copy':
        await this.copySelectionToClipboard();
        break;
      case 'cut':
        if (!isCollapsed(this.selection)) {
          await this.copySelectionToClipboard();
          this.applySelection(this.binding.deleteSelection(this.selection));
        }
        break;
      case 'paste':
        await this.pasteFromClipboard();
        break;
      case 'delete':
        if (!isCollapsed(this.selection)) {
          this.applySelection(this.binding.deleteSelection(this.selection));
        }
        break;
      case 'select-all':
        this.setSelection(selectDocument(this.doc));
        break;
      case 'undo':
        this.undo();
        break;
      case 'redo':
        this.redo();
        break;
      case 'insert-table':
        this.insertTable();
        break;
    }

    this.hideContextMenu(true);
  }

  private setSelection(selection: SelectionRange): void {
    this.selection = clampSelection(this.doc, selection);
    this.syncPresence();
    this.restartCaretBlink();
    this.render();
    this.ensureCaretVisible();
  }

  private applySelection(selection: SelectionRange): void {
    this.selection = clampSelection(this.doc, selection);
    this.history.stopCapturing();
    this.syncPresence();
    this.restartCaretBlink();
    this.render();
    this.ensureCaretVisible();
  }

  private syncPresence(client: CollaborationClient = this.collab): void {
    client.updateSelection(this.selection);
  }

  private insertText(value: string): void {
    this.applySelection(this.binding.insertText(this.selection, value));
  }

  private moveHorizontal(direction: -1 | 1, extend: boolean): void {
    if (!extend && !isCollapsed(this.selection)) {
      this.setSelection(direction < 0 ? collapseToStart(this.selection) : collapseToEnd(this.selection));
      return;
    }

    const reference = this.selection.focus;
    const point = direction < 0 ? movePointLeft(this.doc, reference) : movePointRight(this.doc, reference);
    this.setSelection(
      extend
        ? { anchor: this.selection.anchor, focus: point }
        : { anchor: point, focus: point },
    );
  }

  private moveVertical(direction: -1 | 1, extend: boolean): void {
    if (!this.layout) {
      return;
    }

    if (!extend && !isCollapsed(this.selection)) {
      this.setSelection(direction < 0 ? collapseToStart(this.selection) : collapseToEnd(this.selection));
      return;
    }

    const point = moveCaretVertically(this.layout, this.selection.focus, direction);
    this.setSelection(
      extend
        ? { anchor: this.selection.anchor, focus: point }
        : { anchor: point, focus: point },
    );
  }

  private handlePointerDown(point: { x: number; y: number }): void {
    if (!this.layout) {
      this.dragging = true;
      this.focus();
      return;
    }

    const selection = this.createSelectionAtPoint(point);
    this.dragging = isCollapsed(selection);
    this.setSelection(selection);
    this.focus();
  }

  private handlePointerMove(point: { x: number; y: number }): void {
    if (!this.dragging || !this.layout) {
      return;
    }

    const caret = hitTestPoint(this.layout, point.x, point.y);
    this.setSelection({ anchor: this.selection.anchor, focus: caret });
  }

  private async handleCopy(event: ClipboardEvent): Promise<void> {
    const { image, text } = this.getSelectionContent();

    if (!image && text.length === 0) {
      return;
    }

    event.preventDefault();

    if (image) {
      event.clipboardData?.setData('text/plain', image.src);
      void this.writeImageSourceToClipboard(image.src);
      return;
    }

    event.clipboardData?.setData('text/plain', text);
  }

  private async handlePaste(event: ClipboardEvent): Promise<void> {
    event.preventDefault();

    const items = Array.from(event.clipboardData?.items ?? []);
    const imageItem = items.find((item) => item.type.startsWith('image/'));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        await this.insertImageFromBlob(file, file.name);
        return;
      }
    }

    await this.insertClipboardText(event.clipboardData?.getData('text/plain') ?? '');
  }
}
