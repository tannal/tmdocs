import type {
  BlockLayout,
  CaretLayout,
  CaretPoint,
  DocumentModel,
  LayoutSnapshot,
  Rect,
  SelectionRange,
  TableBlockLayout,
} from '../types';
import { normalizeSelection, pointToKey } from '../selection';
import { buildTableLayout } from './table-layout';
import { buildTextLineLayouts } from './text-layout';

type MeasureContext = Pick<CanvasRenderingContext2D, 'measureText' | 'font'>;

export type LayoutOptions = {
  viewportWidth: number;
  viewportHeight: number;
};

const PAGE_WIDTH = 860;
const MIN_PAGE_WIDTH = 260;
const PAGE_PADDING_X = 56;
const PAGE_PADDING_Y = 48;
const BLOCK_GAP = 18;
const LINE_HEIGHT = 30;
const TABLE_CELL_PADDING = 10;
export const PARAGRAPH_FONT = '16px system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
export const TABLE_FONT = '15px system-ui, -apple-system, BlinkMacSystemFont, sans-serif';

const pushCaret = (
  carets: CaretLayout[],
  seen: Set<string>,
  point: CaretPoint,
  x: number,
  y: number,
  height: number,
): void => {
  const key = pointToKey(point);
  if (seen.has(key)) {
    return;
  }

  seen.add(key);
  carets.push({ point, x, y, height });
};

const layoutParagraphSelectionRects = (
  blockLayout: Extract<BlockLayout, { type: 'paragraph' }>,
  startOffset: number,
  endOffset: number,
): Rect[] => {
  const rects: Rect[] = [];

  blockLayout.lines.forEach((line) => {
    const start = Math.max(startOffset, line.startOffset);
    const end = Math.min(endOffset, line.endOffset);
    if (start >= end) {
      return;
    }

    const localStart = start - line.startOffset;
    const localEnd = end - line.startOffset;
    rects.push({
      x: line.x + line.positions[localStart],
      y: line.y,
      width: Math.max(2, line.positions[localEnd] - line.positions[localStart]),
      height: line.height,
    });
  });

  return rects;
};

const compareTablePosition = (
  left: { row: number; col: number; offset: number },
  right: { row: number; col: number; offset: number },
): number => {
  if (left.row !== right.row) {
    return left.row - right.row;
  }

  if (left.col !== right.col) {
    return left.col - right.col;
  }

  return left.offset - right.offset;
};

const layoutTableSelectionRects = (
  blockLayout: TableBlockLayout,
  doc: DocumentModel,
  start: { row: number; col: number; offset: number },
  end: { row: number; col: number; offset: number },
): Rect[] => {
  const rects: Rect[] = [];
  const table = doc.blocks[blockLayout.blockIndex];
  if (table.type !== 'table') {
    return rects;
  }

  blockLayout.cells.forEach((cell) => {
    const cellText = table.rows[cell.row]?.[cell.col] ?? '';
    const cellStart = { row: cell.row, col: cell.col, offset: 0 };
    const cellEnd = { row: cell.row, col: cell.col, offset: cellText.length };

    if (compareTablePosition(cellEnd, start) <= 0 || compareTablePosition(cellStart, end) >= 0) {
      return;
    }

    const isStartCell = cell.row === start.row && cell.col === start.col;
    const isEndCell = cell.row === end.row && cell.col === end.col;

    if (isStartCell && isEndCell) {
      cell.lines.forEach((line) => {
        const localStartOffset = Math.max(start.offset, line.startOffset);
        const localEndOffset = Math.min(end.offset, line.endOffset);
        if (localStartOffset >= localEndOffset) {
          return;
        }

        const startIndex = localStartOffset - line.startOffset;
        const endIndex = localEndOffset - line.startOffset;
        rects.push({
          x: line.x + line.positions[startIndex],
          y: line.y,
          width: Math.max(2, line.positions[endIndex] - line.positions[startIndex]),
          height: line.height,
        });
      });
      return;
    }

    rects.push({ ...cell.rect });
  });

  return rects;
};

export const getSelectionRects = (
  doc: DocumentModel,
  blockLayouts: BlockLayout[],
  selection: SelectionRange,
): Rect[] => {
  const normalized = normalizeSelection(selection);
  if (pointToKey(normalized.anchor) === pointToKey(normalized.focus)) {
    return [];
  }

  const rects: Rect[] = [];

  blockLayouts.forEach((layout) => {
    if (
      layout.blockIndex < normalized.anchor.blockIndex ||
      layout.blockIndex > normalized.focus.blockIndex
    ) {
      return;
    }

    const block = doc.blocks[layout.blockIndex];

    if (layout.type === 'paragraph' && block.type === 'paragraph') {
      const startOffset =
        layout.blockIndex === normalized.anchor.blockIndex && normalized.anchor.kind === 'paragraph'
          ? normalized.anchor.offset
          : 0;
      const endOffset =
        layout.blockIndex === normalized.focus.blockIndex && normalized.focus.kind === 'paragraph'
          ? normalized.focus.offset
          : block.text.length;
      rects.push(...layoutParagraphSelectionRects(layout, startOffset, endOffset));
      return;
    }

    if (layout.type === 'image' && block.type === 'image') {
      const startOffset =
        layout.blockIndex === normalized.anchor.blockIndex && normalized.anchor.kind === 'image'
          ? normalized.anchor.offset
          : 0;
      const endOffset =
        layout.blockIndex === normalized.focus.blockIndex && normalized.focus.kind === 'image'
          ? normalized.focus.offset
          : 1;
      if (startOffset < endOffset) {
        rects.push({ ...layout.rect });
      }
      return;
    }

    if (layout.type === 'table' && block.type === 'table') {
      const start =
        layout.blockIndex === normalized.anchor.blockIndex && normalized.anchor.kind === 'table'
          ? normalized.anchor
          : { row: 0, col: 0, offset: 0 };
      const lastRow = block.rows.length - 1;
      const lastCol = block.rows[lastRow].length - 1;
      const end =
        layout.blockIndex === normalized.focus.blockIndex && normalized.focus.kind === 'table'
          ? normalized.focus
          : {
              row: lastRow,
              col: lastCol,
              offset: block.rows[lastRow][lastCol].length,
            };
      rects.push(
        ...layoutTableSelectionRects(layout, doc, start, end),
      );
    }
  });

  return rects;
};

export class LayoutEngine {
  constructor(private readonly ctx: MeasureContext) {}

  layout(doc: DocumentModel, selection: SelectionRange, options: LayoutOptions): LayoutSnapshot {
    const horizontalInset = Math.min(40, Math.max(16, Math.floor(options.viewportWidth * 0.04)));
    const pageWidth = Math.min(PAGE_WIDTH, Math.max(MIN_PAGE_WIDTH, options.viewportWidth - horizontalInset * 2));
    const pageX = Math.max(0, Math.floor((options.viewportWidth - pageWidth) / 2));
    const pageY = 20;
    const pagePaddingX = Math.min(PAGE_PADDING_X, Math.max(20, Math.floor(pageWidth * 0.14)));
    const contentX = pageX + pagePaddingX;
    const contentWidth = Math.max(24, pageWidth - pagePaddingX * 2);
    let cursorY = pageY + PAGE_PADDING_Y;
    const blockLayouts: BlockLayout[] = [];
    const carets: CaretLayout[] = [];
    const seen = new Set<string>();

    doc.blocks.forEach((block, blockIndex) => {
      if (block.type === 'paragraph') {
        this.ctx.font = PARAGRAPH_FONT;
        const lines = buildTextLineLayouts(this.ctx, block.text, {
          x: contentX,
          y: cursorY,
          maxWidth: contentWidth,
          lineHeight: LINE_HEIGHT,
        });
        const height = lines.length * LINE_HEIGHT;
        blockLayouts.push({
          type: 'paragraph',
          blockIndex,
          rect: { x: contentX, y: cursorY, width: contentWidth, height },
          lines,
        });

        lines.forEach((line) => {
          for (let index = 0; index < line.positions.length; index += 1) {
            pushCaret(
              carets,
              seen,
              { blockIndex, kind: 'paragraph', offset: line.startOffset + index },
              line.x + line.positions[index],
              line.y,
              line.height,
            );
          }
        });

        cursorY += height + BLOCK_GAP;
        return;
      }

      if (block.type === 'image') {
        const scale = Math.min(1, contentWidth / Math.max(1, block.width));
        const width = block.width * scale;
        const height = block.height * scale;
        const x = contentX + (contentWidth - width) / 2;
        blockLayouts.push({
          type: 'image',
          blockIndex,
          rect: { x, y: cursorY, width, height },
        });
        pushCaret(carets, seen, { blockIndex, kind: 'image', offset: 0 }, x, cursorY, height);
        pushCaret(carets, seen, { blockIndex, kind: 'image', offset: 1 }, x + width, cursorY, height);
        cursorY += height + BLOCK_GAP;
        return;
      }

      this.ctx.font = TABLE_FONT;
      const tableLayout = buildTableLayout(this.ctx, block.rows, {
        x: contentX,
        y: cursorY,
        width: contentWidth,
        lineHeight: LINE_HEIGHT,
        cellPadding: TABLE_CELL_PADDING,
      });

      blockLayouts.push({
        type: 'table',
        blockIndex,
        rect: { x: contentX, y: cursorY, width: contentWidth, height: tableLayout.height },
        columnWidth: tableLayout.columnWidth,
        rowHeights: tableLayout.rowHeights,
        cells: tableLayout.cells,
      });

      tableLayout.cells.forEach((cell) => {
        const text = block.rows[cell.row]?.[cell.col] ?? '';
        cell.lines.forEach((line) => {
          for (let index = 0; index < line.positions.length; index += 1) {
            pushCaret(
              carets,
              seen,
              { blockIndex, kind: 'table', row: cell.row, col: cell.col, offset: line.startOffset + index },
              line.x + line.positions[index],
              line.y,
              line.height,
            );
          }
        });

        if (text.length === 0 && cell.lines.length === 0) {
          pushCaret(
            carets,
            seen,
            { blockIndex, kind: 'table', row: cell.row, col: cell.col, offset: 0 },
            cell.rect.x + TABLE_CELL_PADDING,
            cell.rect.y + TABLE_CELL_PADDING,
            LINE_HEIGHT,
          );
        }
      });

      cursorY += tableLayout.height + BLOCK_GAP;
    });

    const contentHeight = Math.max(cursorY - pageY + PAGE_PADDING_Y, options.viewportHeight - pageY);
    const normalizedSelection = normalizeSelection(selection);

    return {
      page: { x: pageX, y: pageY, width: pageWidth, height: contentHeight },
      blockLayouts,
      carets,
      selectionRects: getSelectionRects(doc, blockLayouts, normalizedSelection),
      contentHeight,
    };
  }
}
