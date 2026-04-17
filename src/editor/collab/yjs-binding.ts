import * as Y from 'yjs';
import {
  createParagraph,
  getDocumentEnd,
  getDocumentStart,
  getBlockStartPoint,
  movePointLeft,
  movePointRight,
  normalizeDocument,
  pointTextAfter,
  pointTextBefore,
} from '../document';
import { normalizeSelection, isCollapsed, pointsEqual } from '../selection';
import type {
  CaretPoint,
  DocumentModel,
  ImageBlock,
  ParagraphBlock,
  SelectionRange,
  TableBlock,
} from '../types';

const sanitizeLineBreaks = (value: string): string => value.replace(/\r\n/g, '\n');

const createId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }

  return `id-${Math.random().toString(36).slice(2, 10)}`;
};

const createYParagraph = (text = '', id = createId()): Y.Map<unknown> => {
  const block = new Y.Map<unknown>();
  const ytext = new Y.Text();
  ytext.insert(0, text);
  block.set('id', id);
  block.set('type', 'paragraph');
  block.set('text', ytext);
  return block;
};

const createYImage = (image: ImageBlock): Y.Map<unknown> => {
  const block = new Y.Map<unknown>();
  block.set('id', image.id);
  block.set('type', 'image');
  block.set('src', image.src);
  block.set('width', image.width);
  block.set('height', image.height);
  block.set('alt', image.alt ?? '');
  return block;
};

const createYTable = (table: TableBlock): Y.Map<unknown> => {
  const block = new Y.Map<unknown>();
  const rows = new Y.Array<Y.Array<Y.Text>>();

  table.rows.forEach((row) => {
    const yrow = new Y.Array<Y.Text>();
    row.forEach((cell) => {
      const text = new Y.Text();
      text.insert(0, cell);
      yrow.push([text]);
    });
    rows.push([yrow]);
  });

  block.set('id', table.id);
  block.set('type', 'table');
  block.set('rows', rows);
  return block;
};

const createYBlock = (block: ParagraphBlock | ImageBlock | TableBlock): Y.Map<unknown> => {
  if (block.type === 'paragraph') {
    return createYParagraph(block.text, block.id);
  }

  if (block.type === 'image') {
    return createYImage(block);
  }

  return createYTable(block);
};

const getBlockType = (block: Y.Map<unknown>): string => String(block.get('type'));
const getParagraphText = (block: Y.Map<unknown>): Y.Text => block.get('text') as Y.Text;
const getTableRows = (block: Y.Map<unknown>): Y.Array<Y.Array<Y.Text>> =>
  block.get('rows') as Y.Array<Y.Array<Y.Text>>;

const getTableCell = (block: Y.Map<unknown>, row: number, col: number): Y.Text => {
  const rows = getTableRows(block);
  const yrow = rows.get(row);
  if (!yrow) {
    throw new Error(`Missing table row ${row}`);
  }

  const cell = yrow.get(col);
  if (!cell) {
    throw new Error(`Missing table cell ${row}:${col}`);
  }

  return cell;
};

const yBlockToPlain = (block: Y.Map<unknown>): ParagraphBlock | ImageBlock | TableBlock => {
  const id = String(block.get('id'));
  const type = getBlockType(block);

  if (type === 'paragraph') {
    return { id, type: 'paragraph', text: getParagraphText(block).toString() };
  }

  if (type === 'image') {
    return {
      id,
      type: 'image',
      src: String(block.get('src')),
      width: Number(block.get('width')) || 240,
      height: Number(block.get('height')) || 160,
      alt: String(block.get('alt') ?? ''),
    };
  }

  return {
    id,
    type: 'table',
    rows: getTableRows(block)
      .toArray()
      .map((row) => row.toArray().map((cell) => cell.toString())),
  };
};

type ChangeMeta = {
  source: 'local' | 'remote' | 'system';
};

type ChangeListener = (doc: DocumentModel, meta: ChangeMeta) => void;

export class YDocBinding {
  readonly ydoc: Y.Doc;
  readonly localOrigin = Symbol('local-origin');
  readonly remoteOrigin = Symbol('remote-origin');
  readonly systemOrigin = Symbol('system-origin');
  readonly blocks: Y.Array<Y.Map<unknown>>;
  readonly undoManager: Y.UndoManager;

  private readonly listeners = new Set<ChangeListener>();

  constructor() {
    this.ydoc = new Y.Doc();
    this.blocks = this.ydoc.getArray<Y.Map<unknown>>('blocks');

    this.undoManager = new Y.UndoManager([this.blocks], {
      trackedOrigins: new Set([this.localOrigin]),
      captureTimeout: 250,
    });

    this.blocks.observeDeep((_events, transaction) => {
      this.emit(transaction.origin);
    });
  }

  destroy(): void {
    this.listeners.clear();
    this.undoManager.destroy();
    this.ydoc.destroy();
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    listener(this.getDocument(), { source: 'system' });
    return () => this.listeners.delete(listener);
  }

  getDocument(): DocumentModel {
    return normalizeDocument({
      blocks: this.blocks.toArray().map((block) => yBlockToPlain(block)),
    });
  }

  isLocalOrigin(origin: unknown): boolean {
    return origin === this.localOrigin || origin === this.undoManager;
  }

  encodeStateAsUpdate(): Uint8Array {
    return Y.encodeStateAsUpdate(this.ydoc);
  }

  encodeStateVector(): Uint8Array {
    return Y.encodeStateVector(this.ydoc);
  }

  applyRemoteUpdate(update: Uint8Array): void {
    Y.applyUpdate(this.ydoc, update, this.remoteOrigin);
  }

  initializeEmpty(
    initialDoc: DocumentModel = { blocks: [createParagraph('')] },
    source: 'system' | 'local' = 'system',
  ): void {
    if (this.blocks.length > 0) {
      return;
    }

    const origin = source === 'local' ? this.localOrigin : this.systemOrigin;
    this.ydoc.transact(() => {
      this.blocks.insert(0, normalizeDocument(initialDoc).blocks.map((block) => createYBlock(block)));
    }, origin);
  }

  hasContent(): boolean {
    return this.blocks.length > 0;
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  insertText(selection: SelectionRange, value: string): SelectionRange {
    const text = sanitizeLineBreaks(value);
    let result = selection;

    this.ydoc.transact(() => {
      this.ensureReadyForEditing();
      let workingSelection = this.ensureSelection(selection);
      if (!isCollapsed(workingSelection)) {
        workingSelection = this.deleteSelectionInternal(workingSelection);
      }

      const doc = this.getDocument();
      const caret = workingSelection.anchor;
      const yblock = this.blocks.get(caret.blockIndex);
      if (!yblock) {
        result = workingSelection;
        return;
      }

      const type = getBlockType(yblock);

      if (type === 'paragraph' && caret.kind === 'paragraph') {
        const ytext = getParagraphText(yblock);
        const block = doc.blocks[caret.blockIndex] as ParagraphBlock;

        if (!text.includes('\n')) {
          ytext.insert(caret.offset, text);
          result = this.collapseAt({ ...caret, offset: caret.offset + text.length });
          return;
        }

        const before = block.text.slice(0, caret.offset);
        const after = block.text.slice(caret.offset);
        const parts = text.split('\n');
        const replacement = parts.map((part, index) => {
          if (index === 0) {
            return createYParagraph(before + part);
          }

          if (index === parts.length - 1) {
            return createYParagraph(part + after);
          }

          return createYParagraph(part);
        });

        this.blocks.delete(caret.blockIndex, 1);
        this.blocks.insert(caret.blockIndex, replacement);
        const lastIndex = caret.blockIndex + replacement.length - 1;
        const lastText = yBlockToPlain(replacement[replacement.length - 1]) as ParagraphBlock;
        result = this.collapseAt({
          blockIndex: lastIndex,
          kind: 'paragraph',
          offset: lastText.text.length - after.length,
        });
        return;
      }

      if (type === 'table' && caret.kind === 'table') {
        const ytext = getTableCell(yblock, caret.row, caret.col);
        const inserted = text.replace(/\n/g, ' ');
        ytext.insert(caret.offset, inserted);
        result = this.collapseAt({ ...caret, offset: caret.offset + inserted.length });
        return;
      }

      const insertionIndex = caret.kind === 'image' && caret.offset === 1 ? caret.blockIndex + 1 : caret.blockIndex;
      const replacement = text.split('\n').map((line) => createYParagraph(line));
      this.blocks.insert(insertionIndex, replacement);
      const lastIndex = insertionIndex + replacement.length - 1;
      const lastText = yBlockToPlain(replacement[replacement.length - 1]) as ParagraphBlock;
      result = this.collapseAt({
        blockIndex: lastIndex,
        kind: 'paragraph',
        offset: lastText.text.length,
      });
    }, this.localOrigin);

    return result;
  }

  insertImage(
    selection: SelectionRange,
    image: { src: string; width: number; height: number; alt?: string },
  ): SelectionRange {
    let result = selection;

    this.ydoc.transact(() => {
      this.ensureReadyForEditing();
      let workingSelection = this.ensureSelection(selection);
      if (!isCollapsed(workingSelection)) {
        workingSelection = this.deleteSelectionInternal(workingSelection);
      }

      const doc = this.getDocument();
      const caret = workingSelection.anchor;
      const yblock = this.blocks.get(caret.blockIndex);
      if (!yblock) {
        result = workingSelection;
        return;
      }

      const nextImage = createYImage({
        id: createId(),
        type: 'image',
        src: image.src,
        width: image.width,
        height: image.height,
        alt: image.alt,
      });

      if (getBlockType(yblock) === 'paragraph' && caret.kind === 'paragraph') {
        const block = doc.blocks[caret.blockIndex] as ParagraphBlock;
        const before = block.text.slice(0, caret.offset);
        const after = block.text.slice(caret.offset);
        const replacement: Y.Map<unknown>[] = [];

        if (before.length > 0) {
          replacement.push(createYParagraph(before));
        }

        replacement.push(nextImage);

        if (after.length > 0) {
          replacement.push(createYParagraph(after));
        }

        if (replacement.length === 1) {
          replacement.push(createYParagraph(''));
        }

        this.blocks.delete(caret.blockIndex, 1);
        this.blocks.insert(caret.blockIndex, replacement);
        const imageIndex = caret.blockIndex + (before.length > 0 ? 1 : 0);
        result = this.collapseAt({ blockIndex: imageIndex, kind: 'image', offset: 1 });
        return;
      }

      const insertionIndex = caret.kind === 'image' && caret.offset === 0 ? caret.blockIndex : caret.blockIndex + 1;
      this.blocks.insert(insertionIndex, [nextImage]);
      result = this.collapseAt({ blockIndex: insertionIndex, kind: 'image', offset: 1 });
    }, this.localOrigin);

    return result;
  }

  insertTable(selection: SelectionRange, rows = 3, cols = 3): SelectionRange {
    let result = selection;

    this.ydoc.transact(() => {
      this.ensureReadyForEditing();
      let workingSelection = this.ensureSelection(selection);
      if (!isCollapsed(workingSelection)) {
        workingSelection = this.deleteSelectionInternal(workingSelection);
      }

      const doc = this.getDocument();
      const caret = workingSelection.anchor;
      const yblock = this.blocks.get(caret.blockIndex);
      if (!yblock) {
        result = workingSelection;
        return;
      }

      const nextTable = createYTable({
        id: createId(),
        type: 'table',
        rows: Array.from({ length: Math.max(1, rows) }, () =>
          Array.from({ length: Math.max(1, cols) }, () => ''),
        ),
      });

      if (getBlockType(yblock) === 'paragraph' && caret.kind === 'paragraph') {
        const block = doc.blocks[caret.blockIndex] as ParagraphBlock;
        const before = block.text.slice(0, caret.offset);
        const after = block.text.slice(caret.offset);
        const replacement: Y.Map<unknown>[] = [];

        if (before.length > 0) {
          replacement.push(createYParagraph(before));
        }

        replacement.push(nextTable);

        if (after.length > 0) {
          replacement.push(createYParagraph(after));
        }

        if (replacement.length === 1) {
          replacement.push(createYParagraph(''));
        }

        this.blocks.delete(caret.blockIndex, 1);
        this.blocks.insert(caret.blockIndex, replacement);
        const tableIndex = caret.blockIndex + (before.length > 0 ? 1 : 0);
        result = this.collapseAt({
          blockIndex: tableIndex,
          kind: 'table',
          row: 0,
          col: 0,
          offset: 0,
        });
        return;
      }

      const insertionIndex = caret.blockIndex + 1;
      this.blocks.insert(insertionIndex, [nextTable]);
      result = this.collapseAt({
        blockIndex: insertionIndex,
        kind: 'table',
        row: 0,
        col: 0,
        offset: 0,
      });
    }, this.localOrigin);

    return result;
  }

  deleteBackward(selection: SelectionRange): SelectionRange {
    if (!isCollapsed(selection)) {
      return this.deleteSelection(selection);
    }

    const doc = this.getDocument();
    if (doc.blocks.length === 0) {
      return selection;
    }

    const caret = this.ensureSelection(selection).anchor;
    const previous = movePointLeft(doc, caret);
    if (pointsEqual(previous, caret)) {
      return selection;
    }

    return this.deleteSelection({ anchor: previous, focus: caret });
  }

  deleteForward(selection: SelectionRange): SelectionRange {
    if (!isCollapsed(selection)) {
      return this.deleteSelection(selection);
    }

    const doc = this.getDocument();
    if (doc.blocks.length === 0) {
      return selection;
    }

    const caret = this.ensureSelection(selection).anchor;
    const next = movePointRight(doc, caret);
    if (pointsEqual(next, caret)) {
      return selection;
    }

    return this.deleteSelection({ anchor: caret, focus: next });
  }

  deleteSelection(selection: SelectionRange): SelectionRange {
    let result = selection;
    this.ydoc.transact(() => {
      this.ensureReadyForEditing();
      result = this.deleteSelectionInternal(this.ensureSelection(selection));
    }, this.localOrigin);
    return result;
  }

  private deleteSelectionInternal(selection: SelectionRange): SelectionRange {
    const doc = this.getDocument();
    const normalized = normalizeSelection(selection);

    if (isCollapsed(normalized)) {
      return this.collapseAt(normalized.anchor);
    }

    if (
      pointsEqual(normalized.anchor, getDocumentStart(doc)) &&
      pointsEqual(normalized.focus, getDocumentEnd(doc))
    ) {
      this.blocks.delete(0, this.blocks.length);
      this.blocks.insert(0, [createYParagraph('')]);
      return this.collapseAt({ blockIndex: 0, kind: 'paragraph', offset: 0 });
    }

    if (normalized.anchor.blockIndex === normalized.focus.blockIndex) {
      const yblock = this.blocks.get(normalized.anchor.blockIndex);
      if (!yblock) {
        return this.collapseAt(normalized.anchor);
      }

      const type = getBlockType(yblock);

      if (
        type === 'paragraph' &&
        normalized.anchor.kind === 'paragraph' &&
        normalized.focus.kind === 'paragraph'
      ) {
        getParagraphText(yblock).delete(
          normalized.anchor.offset,
          normalized.focus.offset - normalized.anchor.offset,
        );
        return this.collapseAt(normalized.anchor);
      }

      if (
        type === 'table' &&
        normalized.anchor.kind === 'table' &&
        normalized.focus.kind === 'table' &&
        normalized.anchor.row === normalized.focus.row &&
        normalized.anchor.col === normalized.focus.col
      ) {
        getTableCell(yblock, normalized.anchor.row, normalized.anchor.col).delete(
          normalized.anchor.offset,
          normalized.focus.offset - normalized.anchor.offset,
        );
        return this.collapseAt(normalized.anchor);
      }

      if (type === 'image') {
        this.blocks.delete(normalized.anchor.blockIndex, 1);
        if (this.blocks.length === 0) {
          this.blocks.insert(0, [createYParagraph('')]);
          return this.collapseAt({ blockIndex: 0, kind: 'paragraph', offset: 0 });
        }

        const targetIndex = Math.min(normalized.anchor.blockIndex, this.blocks.length - 1);
        const nextDoc = this.getDocument();
        return this.collapseAt(getBlockStartPoint(targetIndex, nextDoc.blocks[targetIndex]));
      }
    }

    const prefix = pointTextBefore(doc, normalized.anchor);
    const suffix = pointTextAfter(doc, normalized.focus);
    this.blocks.delete(
      normalized.anchor.blockIndex,
      normalized.focus.blockIndex - normalized.anchor.blockIndex + 1,
    );
    this.blocks.insert(normalized.anchor.blockIndex, [createYParagraph(prefix + suffix)]);

    return this.collapseAt({
      blockIndex: normalized.anchor.blockIndex,
      kind: 'paragraph',
      offset: prefix.length,
    });
  }

  private ensureReadyForEditing(): void {
    if (this.blocks.length === 0) {
      this.blocks.insert(0, [createYParagraph('')]);
    }
  }

  private ensureSelection(selection: SelectionRange): SelectionRange {
    const doc = this.getDocument();
    if (doc.blocks.length === 0) {
      const point = { blockIndex: 0, kind: 'paragraph' as const, offset: 0 };
      return { anchor: point, focus: point };
    }

    return normalizeSelection(selection);
  }

  private collapseAt(point: CaretPoint): SelectionRange {
    return {
      anchor: { ...point },
      focus: { ...point },
    };
  }

  private emit(origin: unknown): void {
    const doc = this.getDocument();
    const source: ChangeMeta['source'] =
      origin === this.remoteOrigin ? 'remote' : this.isLocalOrigin(origin) ? 'local' : 'system';
    this.listeners.forEach((listener) => listener(doc, { source }));
  }
}
