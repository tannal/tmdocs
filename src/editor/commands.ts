import {
  clampPoint,
  cloneDocument,
  createImageBlock,
  createParagraph,
  createTableBlock,
  getBlockEndPoint,
  getBlockStartPoint,
  getDocumentEnd,
  getDocumentStart,
  movePointLeft,
  movePointRight,
  normalizeDocument,
  pointTextAfter,
  pointTextBefore,
} from './document';
import { clonePoint, comparePoints, isCollapsed, normalizeSelection, pointsEqual } from './selection';
import type { CaretPoint, DocumentModel, ImageBlock, SelectionRange } from './types';

export type EditResult = {
  doc: DocumentModel;
  selection: SelectionRange;
};

const collapseAt = (point: CaretPoint): SelectionRange => ({
  anchor: clonePoint(point),
  focus: clonePoint(point),
});

const sanitizeLineBreaks = (value: string): string => value.replace(/\r\n/g, '\n');

export const isWholeDocumentSelected = (doc: DocumentModel, selection: SelectionRange): boolean => {
  const normalized = normalizeSelection(selection);
  return (
    pointsEqual(normalized.anchor, getDocumentStart(doc)) &&
    pointsEqual(normalized.focus, getDocumentEnd(doc))
  );
};

export const extractSelectionText = (doc: DocumentModel, selection: SelectionRange): string => {
  if (isCollapsed(selection)) {
    return '';
  }

  const normalized = normalizeSelection(selection);

  if (normalized.anchor.blockIndex === normalized.focus.blockIndex) {
    const block = doc.blocks[normalized.anchor.blockIndex];

    if (block.type === 'paragraph' && normalized.anchor.kind === 'paragraph' && normalized.focus.kind === 'paragraph') {
      return block.text.slice(normalized.anchor.offset, normalized.focus.offset);
    }

    if (block.type === 'table' && normalized.anchor.kind === 'table' && normalized.focus.kind === 'table' && normalized.anchor.row === normalized.focus.row && normalized.anchor.col === normalized.focus.col) {
      return block.rows[normalized.anchor.row][normalized.anchor.col].slice(
        normalized.anchor.offset,
        normalized.focus.offset,
      );
    }

    if (block.type === 'image' && normalized.anchor.kind === 'image' && normalized.focus.kind === 'image') {
      return '[image]';
    }
  }

  return doc.blocks
    .slice(normalized.anchor.blockIndex, normalized.focus.blockIndex + 1)
    .map((block, offset) => {
      const blockIndex = normalized.anchor.blockIndex + offset;

      if (block.type === 'paragraph') {
        const start = blockIndex === normalized.anchor.blockIndex && normalized.anchor.kind === 'paragraph'
          ? normalized.anchor.offset
          : 0;
        const end = blockIndex === normalized.focus.blockIndex && normalized.focus.kind === 'paragraph'
          ? normalized.focus.offset
          : block.text.length;
        return block.text.slice(start, end);
      }

      if (block.type === 'image') {
        return '[image]';
      }

      return block.rows.map((row) => row.join('\t')).join('\n');
    })
    .join('\n');
};

export const getSelectedImage = (
  doc: DocumentModel,
  selection: SelectionRange,
): ImageBlock | null => {
  const normalized = normalizeSelection(selection);

  if (
    normalized.anchor.blockIndex !== normalized.focus.blockIndex ||
    normalized.anchor.kind !== 'image' ||
    normalized.focus.kind !== 'image' ||
    normalized.anchor.offset !== 0 ||
    normalized.focus.offset !== 1
  ) {
    return null;
  }

  const block = doc.blocks[normalized.anchor.blockIndex];
  return block.type === 'image' ? block : null;
};

export const deleteSelection = (doc: DocumentModel, selection: SelectionRange): EditResult => {
  const safeDoc = normalizeDocument(cloneDocument(doc));
  const normalized = normalizeSelection(selection);

  if (isCollapsed(normalized)) {
    return { doc: safeDoc, selection: collapseAt(normalized.anchor) };
  }

  if (isWholeDocumentSelected(safeDoc, normalized)) {
    const nextDoc = { blocks: [createParagraph('')] };
    const start = getDocumentStart(nextDoc);
    return { doc: nextDoc, selection: collapseAt(start) };
  }

  if (normalized.anchor.blockIndex === normalized.focus.blockIndex) {
    const block = safeDoc.blocks[normalized.anchor.blockIndex];

    if (block.type === 'paragraph' && normalized.anchor.kind === 'paragraph' && normalized.focus.kind === 'paragraph') {
      block.text =
        block.text.slice(0, normalized.anchor.offset) + block.text.slice(normalized.focus.offset);
      const caret = { ...normalized.anchor };
      return { doc: safeDoc, selection: collapseAt(caret) };
    }

    if (
      block.type === 'table' &&
      normalized.anchor.kind === 'table' &&
      normalized.focus.kind === 'table' &&
      normalized.anchor.row === normalized.focus.row &&
      normalized.anchor.col === normalized.focus.col
    ) {
      const cellText = block.rows[normalized.anchor.row][normalized.anchor.col];
      block.rows[normalized.anchor.row][normalized.anchor.col] =
        cellText.slice(0, normalized.anchor.offset) + cellText.slice(normalized.focus.offset);
      const caret = { ...normalized.anchor };
      return { doc: safeDoc, selection: collapseAt(caret) };
    }

    if (block.type === 'image') {
      safeDoc.blocks.splice(normalized.anchor.blockIndex, 1);
      const nextDoc = normalizeDocument(safeDoc);
      const targetIndex = Math.min(normalized.anchor.blockIndex, nextDoc.blocks.length - 1);
      const caret = getBlockStartPoint(targetIndex, nextDoc.blocks[targetIndex]);
      return { doc: nextDoc, selection: collapseAt(caret) };
    }
  }

  const prefix = pointTextBefore(safeDoc, normalized.anchor);
  const suffix = pointTextAfter(safeDoc, normalized.focus);
  safeDoc.blocks.splice(
    normalized.anchor.blockIndex,
    normalized.focus.blockIndex - normalized.anchor.blockIndex + 1,
    createParagraph(prefix + suffix),
  );

  const caret = {
    blockIndex: normalized.anchor.blockIndex,
    kind: 'paragraph' as const,
    offset: prefix.length,
  };

  return { doc: normalizeDocument(safeDoc), selection: collapseAt(caret) };
};

export const insertText = (doc: DocumentModel, selection: SelectionRange, value: string): EditResult => {
  const text = sanitizeLineBreaks(value);
  const deleted = deleteSelection(doc, selection);
  const nextDoc = cloneDocument(deleted.doc);
  const caret = clampPoint(nextDoc, deleted.selection.anchor);
  const block = nextDoc.blocks[caret.blockIndex];

  if (block.type === 'paragraph' && caret.kind === 'paragraph') {
    if (!text.includes('\n')) {
      block.text = block.text.slice(0, caret.offset) + text + block.text.slice(caret.offset);
      const nextPoint = { ...caret, offset: caret.offset + text.length };
      return { doc: nextDoc, selection: collapseAt(nextPoint) };
    }

    const before = block.text.slice(0, caret.offset);
    const after = block.text.slice(caret.offset);
    const parts = text.split('\n');
    const replacement = parts.map((part, index) => {
      if (index === 0) {
        return createParagraph(before + part);
      }

      if (index === parts.length - 1) {
        return createParagraph(part + after);
      }

      return createParagraph(part);
    });

    nextDoc.blocks.splice(caret.blockIndex, 1, ...replacement);
    const lastIndex = caret.blockIndex + replacement.length - 1;
    const lastText = replacement[replacement.length - 1].text;
    const nextPoint = {
      blockIndex: lastIndex,
      kind: 'paragraph' as const,
      offset: lastText.length - after.length,
    };
    return { doc: nextDoc, selection: collapseAt(nextPoint) };
  }

  if (block.type === 'table' && caret.kind === 'table') {
    const cellText = block.rows[caret.row][caret.col];
    const inserted = text.replace(/\n/g, ' ');
    block.rows[caret.row][caret.col] =
      cellText.slice(0, caret.offset) + inserted + cellText.slice(caret.offset);
    const nextPoint = { ...caret, offset: caret.offset + inserted.length };
    return { doc: nextDoc, selection: collapseAt(nextPoint) };
  }

  const insertBlocks = text.split('\n').map((line) => createParagraph(line));
  const insertionIndex = caret.kind === 'image' && caret.offset === 1 ? caret.blockIndex + 1 : caret.blockIndex;
  nextDoc.blocks.splice(insertionIndex, 0, ...insertBlocks);
  const lastIndex = insertionIndex + insertBlocks.length - 1;
  const nextPoint = {
    blockIndex: lastIndex,
    kind: 'paragraph' as const,
    offset: insertBlocks[insertBlocks.length - 1].text.length,
  };

  return { doc: normalizeDocument(nextDoc), selection: collapseAt(nextPoint) };
};

export const insertImage = (
  doc: DocumentModel,
  selection: SelectionRange,
  image: { src: string; width: number; height: number; alt?: string },
): EditResult => {
  const deleted = deleteSelection(doc, selection);
  const nextDoc = cloneDocument(deleted.doc);
  const caret = clampPoint(nextDoc, deleted.selection.anchor);
  const imageBlock = createImageBlock(image.src, image.width, image.height, image.alt);
  const block = nextDoc.blocks[caret.blockIndex];

  if (block.type === 'paragraph' && caret.kind === 'paragraph') {
    const before = block.text.slice(0, caret.offset);
    const after = block.text.slice(caret.offset);
    const replacement = [];

    if (before.length > 0) {
      replacement.push(createParagraph(before));
    }

    replacement.push(imageBlock);

    if (after.length > 0) {
      replacement.push(createParagraph(after));
    }

    if (replacement.length === 1) {
      replacement.push(createParagraph(''));
    }

    nextDoc.blocks.splice(caret.blockIndex, 1, ...replacement);
    const imageIndex = caret.blockIndex + (before.length > 0 ? 1 : 0);
    const nextPoint = { blockIndex: imageIndex, kind: 'image' as const, offset: 1 as const };
    return { doc: normalizeDocument(nextDoc), selection: collapseAt(nextPoint) };
  }

  const insertionIndex = caret.kind === 'image' && caret.offset === 1 ? caret.blockIndex + 1 : caret.blockIndex + 1;
  nextDoc.blocks.splice(insertionIndex, 0, imageBlock);
  const nextPoint = { blockIndex: insertionIndex, kind: 'image' as const, offset: 1 as const };
  return { doc: normalizeDocument(nextDoc), selection: collapseAt(nextPoint) };
};

export const insertTable = (
  doc: DocumentModel,
  selection: SelectionRange,
  rows = 3,
  cols = 3,
): EditResult => {
  const deleted = deleteSelection(doc, selection);
  const nextDoc = cloneDocument(deleted.doc);
  const caret = clampPoint(nextDoc, deleted.selection.anchor);
  const tableBlock = createTableBlock(rows, cols);
  const block = nextDoc.blocks[caret.blockIndex];

  if (block.type === 'paragraph' && caret.kind === 'paragraph') {
    const before = block.text.slice(0, caret.offset);
    const after = block.text.slice(caret.offset);
    const replacement = [];

    if (before.length > 0) {
      replacement.push(createParagraph(before));
    }

    replacement.push(tableBlock);

    if (after.length > 0) {
      replacement.push(createParagraph(after));
    }

    if (replacement.length === 1) {
      replacement.push(createParagraph(''));
    }

    nextDoc.blocks.splice(caret.blockIndex, 1, ...replacement);
    const tableIndex = caret.blockIndex + (before.length > 0 ? 1 : 0);
    const nextPoint = {
      blockIndex: tableIndex,
      kind: 'table' as const,
      row: 0,
      col: 0,
      offset: 0,
    };
    return { doc: normalizeDocument(nextDoc), selection: collapseAt(nextPoint) };
  }

  const insertionIndex = caret.blockIndex + 1;
  nextDoc.blocks.splice(insertionIndex, 0, tableBlock);
  const nextPoint = {
    blockIndex: insertionIndex,
    kind: 'table' as const,
    row: 0,
    col: 0,
    offset: 0,
  };

  return { doc: normalizeDocument(nextDoc), selection: collapseAt(nextPoint) };
};

export const deleteBackward = (doc: DocumentModel, selection: SelectionRange): EditResult => {
  if (!isCollapsed(selection)) {
    return deleteSelection(doc, selection);
  }

  const caret = clampPoint(doc, selection.anchor);
  const previous = movePointLeft(doc, caret);

  if (pointsEqual(previous, caret)) {
    return { doc, selection };
  }

  return deleteSelection(doc, { anchor: previous, focus: caret });
};

export const deleteForward = (doc: DocumentModel, selection: SelectionRange): EditResult => {
  if (!isCollapsed(selection)) {
    return deleteSelection(doc, selection);
  }

  const caret = clampPoint(doc, selection.anchor);
  const next = movePointRight(doc, caret);

  if (pointsEqual(next, caret)) {
    return { doc, selection };
  }

  return deleteSelection(doc, { anchor: caret, focus: next });
};

export const selectDocument = (doc: DocumentModel): SelectionRange => ({
  anchor: getDocumentStart(doc),
  focus: getDocumentEnd(doc),
});

export const collapseToBlockStart = (doc: DocumentModel, blockIndex: number): SelectionRange => ({
  anchor: getBlockStartPoint(blockIndex, doc.blocks[blockIndex]),
  focus: getBlockStartPoint(blockIndex, doc.blocks[blockIndex]),
});

export const collapseToBlockEnd = (doc: DocumentModel, blockIndex: number): SelectionRange => ({
  anchor: getBlockEndPoint(blockIndex, doc.blocks[blockIndex]),
  focus: getBlockEndPoint(blockIndex, doc.blocks[blockIndex]),
});
