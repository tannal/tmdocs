import type { TableCellLayout, TextLineLayout } from '../types';
import { buildTextLineLayouts } from './text-layout';

type MeasureContext = Pick<CanvasRenderingContext2D, 'measureText'>;

export type TableLayoutOptions = {
  x: number;
  y: number;
  width: number;
  lineHeight: number;
  cellPadding: number;
};

export type BuiltTableLayout = {
  columnWidth: number;
  rowHeights: number[];
  cells: TableCellLayout[];
  height: number;
};

export const buildTableLayout = (
  ctx: MeasureContext,
  rows: string[][],
  options: TableLayoutOptions,
): BuiltTableLayout => {
  const columnCount = Math.max(1, ...rows.map((row) => row.length));
  const columnWidth = options.width / columnCount;
  const rowHeights: number[] = [];
  const cellLines = new Map<string, TextLineLayout[]>();

  rows.forEach((row, rowIndex) => {
    let maxHeight = options.lineHeight + options.cellPadding * 2;

    for (let col = 0; col < columnCount; col += 1) {
      const text = row[col] ?? '';
      const lines = buildTextLineLayouts(ctx, text, {
        x: 0,
        y: 0,
        maxWidth: columnWidth - options.cellPadding * 2,
        lineHeight: options.lineHeight,
      });
      cellLines.set(`${rowIndex}:${col}`, lines);
      maxHeight = Math.max(maxHeight, lines.length * options.lineHeight + options.cellPadding * 2);
    }

    rowHeights.push(maxHeight);
  });

  const cells: TableCellLayout[] = [];
  let currentY = options.y;

  rows.forEach((row, rowIndex) => {
    let currentX = options.x;
    const rowHeight = rowHeights[rowIndex];

    for (let col = 0; col < columnCount; col += 1) {
      const key = `${rowIndex}:${col}`;
      const lines = (cellLines.get(key) ?? []).map((line) => ({
        ...line,
        x: currentX + options.cellPadding,
        y: currentY + options.cellPadding + (line.y - 0),
      }));

      cells.push({
        row: rowIndex,
        col,
        rect: {
          x: currentX,
          y: currentY,
          width: columnWidth,
          height: rowHeight,
        },
        lines,
      });

      currentX += columnWidth;
    }

    currentY += rowHeight;
  });

  return {
    columnWidth,
    rowHeights,
    cells,
    height: rowHeights.reduce((total, value) => total + value, 0),
  };
};
