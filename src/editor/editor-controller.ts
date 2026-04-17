import { extractSelectionText, getSelectedImage, insertText as previewInsertText, selectDocument } from './commands';
import { clampSelection, createInitialDocument, movePointLeft, movePointRight } from './document';
import { CollaborationClient } from './collab/client';
import { YDocBinding } from './collab/yjs-binding';
import { EditorHistory } from './history';
import { hitTestPoint, getCaretLayout, moveCaretVertically } from './layout/hit-test';
import { LayoutEngine } from './layout/layout-engine';
import { collapseToEnd, collapseToStart, isCollapsed, normalizeSelection } from './selection';
import type { CaretLayout, DocumentModel, LayoutSnapshot, RemotePresence, SelectionRange } from './types';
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
};

const CARET_BLINK_MS = 530;
const CARET_SCROLL_MARGIN = 56;
const MIN_VIEWPORT_WIDTH = 320;
const MIN_VIEWPORT_HEIGHT = 360;

const readFileAsDataUrl = (file: File): Promise<string> =>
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

export class EditorController {
  private readonly binding = new YDocBinding(createInitialDocument());
  private readonly history = new EditorHistory(this.binding.undoManager);
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layoutEngine: LayoutEngine;
  private readonly renderer: Renderer;
  private readonly cleanups: Array<() => void> = [];
  private collab: CollaborationClient;
  private doc: DocumentModel = this.binding.getDocument();
  private selection: SelectionRange = {
    anchor: { blockIndex: 0, kind: 'paragraph', offset: this.doc.blocks[0]?.type === 'paragraph' ? this.doc.blocks[0].text.length : 0 },
    focus: { blockIndex: 0, kind: 'paragraph', offset: this.doc.blocks[0]?.type === 'paragraph' ? this.doc.blocks[0].text.length : 0 },
  };
  private layout: LayoutSnapshot | null = null;
  private remotes: RemotePresence[] = [];
  private composingText = '';
  private dragging = false;
  private focused = false;
  private caretVisible = true;
  private caretBlinkTimer: number | null = null;
  private roomId: string;

  constructor(private readonly options: EditorControllerOptions) {
    const context = options.canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context is not available');
    }

    this.ctx = context;
    this.layoutEngine = new LayoutEngine(context);
    this.renderer = new Renderer(() => this.render());
    this.roomId = options.roomId;
    this.collab = this.createCollaborationClient(options.roomId);

    this.cleanups.push(
      this.binding.onChange((doc, meta) => {
        this.doc = doc;
        if (meta.source !== 'local') {
          this.selection = clampSelection(this.doc, this.selection);
        }
        this.render();
      }),
    );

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

    const onResize = (): void => {
      this.render();
      this.ensureCaretVisible();
    };
    window.addEventListener('resize', onResize);
    this.cleanups.push(() => window.removeEventListener('resize', onResize));

    this.render();
  }

  destroy(): void {
    this.stopCaretBlink();
    this.cleanups.forEach((cleanup) => cleanup());
    this.collab.destroy();
    this.binding.destroy();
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
    if (nextRoom === this.roomId) {
      return;
    }

    this.collab.destroy();
    this.roomId = nextRoom;
    this.collab = this.createCollaborationClient(nextRoom);
    this.render();
    this.ensureCaretVisible();
  }

  private createCollaborationClient(roomId: string): CollaborationClient {
    this.options.roomElement.textContent = roomId;
    const client = new CollaborationClient(this.binding, roomId, this.options.wsEndpoint);
    this.cleanups.push(
      client.onPresenceChange((remotes) => {
        this.remotes = remotes;
        this.render();
      }),
    );
    this.cleanups.push(
      client.onStatusChange((status) => {
        this.options.statusElement.textContent = status === 'connected' ? '已连接' : status === 'connecting' ? '连接中…' : '已断开';
      }),
    );
    this.syncPresence(client);
    return client;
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
    this.dragging = true;

    if (!this.layout) {
      this.focus();
      return;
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
      this.setSelection({
        anchor: { blockIndex: imageLayout.blockIndex, kind: 'image', offset: 0 },
        focus: { blockIndex: imageLayout.blockIndex, kind: 'image', offset: 1 },
      });
      this.dragging = false;
      this.focus();
      return;
    }

    const caret = hitTestPoint(this.layout, point.x, point.y);
    this.setSelection({ anchor: caret, focus: caret });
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
    const image = getSelectedImage(this.doc, this.selection);
    const text = extractSelectionText(this.doc, this.selection);

    if (!image && text.length === 0) {
      return;
    }

    event.preventDefault();

    if (image) {
      event.clipboardData?.setData('text/plain', image.src);
      if (image.src.startsWith('data:image/') && 'clipboard' in navigator && 'ClipboardItem' in window) {
        try {
          const response = await fetch(image.src);
          const blob = await response.blob();
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        } catch {
          // ignore clipboard binary fallback errors
        }
      }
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
        const src = await readFileAsDataUrl(file);
        const size = await loadImageSize(src);
        this.applySelection(this.binding.insertImage(this.selection, { src, ...size, alt: file.name }));
        return;
      }
    }

    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (text.startsWith('data:image/')) {
      const size = await loadImageSize(text);
      this.applySelection(this.binding.insertImage(this.selection, { src: text, ...size }));
      return;
    }

    if (text.length > 0) {
      this.insertText(text);
    }
  }
}
