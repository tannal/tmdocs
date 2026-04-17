import type { TableBlockLayout } from '../types';
import { drawTextLines } from './draw-text';

export const drawTable = (
  ctx: CanvasRenderingContext2D,
  layout: TableBlockLayout,
): void => {
  ctx.save();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;

  layout.cells.forEach((cell) => {
    ctx.strokeRect(cell.rect.x, cell.rect.y, cell.rect.width, cell.rect.height);
    drawTextLines(ctx, cell.lines);
  });

  ctx.restore();
};
