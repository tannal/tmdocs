import { pointToKey } from '../selection';
import type {
  CaretLayout,
  CaretPoint,
  LayoutSnapshot,
  ParagraphBlockLayout,
  TableCellLayout,
  TableBlockLayout,
  TextLineLayout,
} from '../types';
import { getOffsetForX } from './text-layout';

const distanceToRect = (
  rect: { x: number; y: number; width: number; height: number },
  x: number,
  y: number,
): number => {
  const dx = x < rect.x ? rect.x - x : x > rect.x + rect.width ? x - (rect.x + rect.width) : 0;
  const dy = y < rect.y ? rect.y - y : y > rect.y + rect.height ? y - (rect.y + rect.height) : 0;
  return dx + dy * 2;
};

const getClosestLine = (lines: TextLineLayout[], y: number): TextLineLayout | undefined => {
  let best: TextLineLayout | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  lines.forEach((line) => {
    const centerY = line.y + line.height / 2;
    const distance = Math.abs(centerY - y);
    if (distance < bestDistance) {
      best = line;
      bestDistance = distance;
    }
  });

  return best;
};

const findParagraphCaret = (
  block: ParagraphBlockLayout,
  x: number,
  y: number,
): CaretPoint => {
  const line = getClosestLine(block.lines, y);
  if (!line) {
    return { blockIndex: block.blockIndex, kind: 'paragraph', offset: 0 };
  }

  return {
    blockIndex: block.blockIndex,
    kind: 'paragraph',
    offset: getOffsetForX(line, x),
  };
};

const getClosestCell = (cells: TableCellLayout[], x: number, y: number): TableCellLayout | undefined => {
  let best: TableCellLayout | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  cells.forEach((cell) => {
    const distance = distanceToRect(cell.rect, x, y);
    if (distance < bestDistance) {
      best = cell;
      bestDistance = distance;
    }
  });

  return best;
};

const findTableCaret = (
  block: TableBlockLayout,
  x: number,
  y: number,
): CaretPoint => {
  const cell = getClosestCell(block.cells, x, y);
  if (!cell) {
    return { blockIndex: block.blockIndex, kind: 'table', row: 0, col: 0, offset: 0 };
  }

  const line = getClosestLine(cell.lines, y);
  if (!line) {
    return { blockIndex: block.blockIndex, kind: 'table', row: cell.row, col: cell.col, offset: 0 };
  }

  return {
    blockIndex: block.blockIndex,
    kind: 'table',
    row: cell.row,
    col: cell.col,
    offset: getOffsetForX(line, x),
  };
};

const findClosestBlock = (layout: LayoutSnapshot, x: number, y: number) => {
  const direct = layout.blockLayouts.find((block) =>
    x >= block.rect.x &&
    x <= block.rect.x + block.rect.width &&
    y >= block.rect.y &&
    y <= block.rect.y + block.rect.height,
  );

  if (direct) {
    return direct;
  }

  return layout.blockLayouts.reduce((winner, candidate) => {
    if (!winner) {
      return candidate;
    }

    return distanceToRect(candidate.rect, x, y) < distanceToRect(winner.rect, x, y) ? candidate : winner;
  }, layout.blockLayouts[0]);
};

const findImageCaret = (layout: LayoutSnapshot, blockIndex: number, x: number): CaretPoint => {
  const carets = layout.carets.filter((caret) => caret.point.blockIndex === blockIndex && caret.point.kind === 'image');
  const best = carets.reduce((winner, candidate) => {
    if (!winner) {
      return candidate;
    }

    return Math.abs(candidate.x - x) < Math.abs(winner.x - x) ? candidate : winner;
  }, carets[0]);

  return best?.point ?? { blockIndex, kind: 'image', offset: 1 };
};

export const getCaretLayout = (
  layout: LayoutSnapshot,
  point: CaretPoint,
): CaretLayout | undefined => layout.carets.find((caret) => pointToKey(caret.point) === pointToKey(point));

export const hitTestPoint = (layout: LayoutSnapshot, x: number, y: number): CaretPoint => {
  const block = findClosestBlock(layout, x, y);
  if (!block) {
    return layout.carets[0]?.point ?? { blockIndex: 0, kind: 'paragraph', offset: 0 };
  }

  if (block.type === 'paragraph') {
    return findParagraphCaret(block, x, y);
  }

  if (block.type === 'table') {
    return findTableCaret(block, x, y);
  }

  return findImageCaret(layout, block.blockIndex, x);
};

export const moveCaretVertically = (
  layout: LayoutSnapshot,
  point: CaretPoint,
  direction: -1 | 1,
): CaretPoint => {
  const current = getCaretLayout(layout, point);
  if (!current) {
    return point;
  }

  const targetY = current.y + current.height * direction;
  const candidates = layout.carets.filter((caret) =>
    direction < 0 ? caret.y < current.y - 1 : caret.y > current.y + 1,
  );

  if (candidates.length === 0) {
    return point;
  }

  const best = candidates.reduce((winner, candidate) => {
    if (!winner) {
      return candidate;
    }

    const candidateScore = Math.abs(candidate.y - targetY) * 4 + Math.abs(candidate.x - current.x);
    const winnerScore = Math.abs(winner.y - targetY) * 4 + Math.abs(winner.x - current.x);
    return candidateScore < winnerScore ? candidate : winner;
  }, candidates[0]);

  return best.point;
};
