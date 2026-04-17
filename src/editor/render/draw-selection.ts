import type { Rect } from '../types';

export const drawSelectionRects = (
  ctx: CanvasRenderingContext2D,
  rects: Rect[],
  color = 'rgba(59, 130, 246, 0.22)',
): void => {
  ctx.fillStyle = color;
  rects.forEach((rect) => {
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  });
};
