import type { TextLineLayout } from '../types';

export const drawTextLines = (
  ctx: CanvasRenderingContext2D,
  lines: TextLineLayout[],
): void => {
  ctx.fillStyle = '#1f2937';
  lines.forEach((line) => {
    const baselineY = line.y + line.height * 0.78;
    ctx.fillText(line.text, line.x, baselineY);
  });
};
