import type { CaretPoint, SelectionRange } from './types';

export const clonePoint = <T extends CaretPoint>(point: T): T => ({ ...point });

export const cloneSelection = (selection: SelectionRange): SelectionRange => ({
  anchor: clonePoint(selection.anchor),
  focus: clonePoint(selection.focus),
});

export const pointsEqual = (left: CaretPoint, right: CaretPoint): boolean => {
  if (left.blockIndex !== right.blockIndex || left.kind !== right.kind) {
    return false;
  }

  if (left.kind === 'paragraph' && right.kind === 'paragraph') {
    return left.offset === right.offset;
  }

  if (left.kind === 'image' && right.kind === 'image') {
    return left.offset === right.offset;
  }

  if (left.kind === 'table' && right.kind === 'table') {
    return left.row === right.row && left.col === right.col && left.offset === right.offset;
  }

  return false;
};

export const comparePoints = (left: CaretPoint, right: CaretPoint): number => {
  if (left.blockIndex !== right.blockIndex) {
    return left.blockIndex - right.blockIndex;
  }

  if (left.kind === 'paragraph' && right.kind === 'paragraph') {
    return left.offset - right.offset;
  }

  if (left.kind === 'image' && right.kind === 'image') {
    return left.offset - right.offset;
  }

  if (left.kind === 'table' && right.kind === 'table') {
    if (left.row !== right.row) {
      return left.row - right.row;
    }

    if (left.col !== right.col) {
      return left.col - right.col;
    }

    return left.offset - right.offset;
  }

  return 0;
};

export const normalizeSelection = (selection: SelectionRange): SelectionRange => {
  if (comparePoints(selection.anchor, selection.focus) <= 0) {
    return cloneSelection(selection);
  }

  return {
    anchor: clonePoint(selection.focus),
    focus: clonePoint(selection.anchor),
  };
};

export const isCollapsed = (selection: SelectionRange): boolean =>
  pointsEqual(selection.anchor, selection.focus);

export const collapseToStart = (selection: SelectionRange): SelectionRange => {
  const normalized = normalizeSelection(selection);
  return {
    anchor: clonePoint(normalized.anchor),
    focus: clonePoint(normalized.anchor),
  };
};

export const collapseToEnd = (selection: SelectionRange): SelectionRange => {
  const normalized = normalizeSelection(selection);
  return {
    anchor: clonePoint(normalized.focus),
    focus: clonePoint(normalized.focus),
  };
};

export const pointToKey = (point: CaretPoint): string => {
  if (point.kind === 'paragraph') {
    return `p:${point.blockIndex}:${point.offset}`;
  }

  if (point.kind === 'image') {
    return `i:${point.blockIndex}:${point.offset}`;
  }

  return `t:${point.blockIndex}:${point.row}:${point.col}:${point.offset}`;
};
