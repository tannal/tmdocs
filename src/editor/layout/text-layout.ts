import type { TextLineLayout } from '../types';

export type TextLayoutOptions = {
  x: number;
  y: number;
  maxWidth: number;
  lineHeight: number;
};

type MeasureContext = Pick<CanvasRenderingContext2D, 'measureText'>;

const DEBUG_LAYOUT = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugLayout');
const clampWidth = (width: number): number => Math.max(width, 24);

export const measureTextWidth = (ctx: MeasureContext, text: string): number =>
  ctx.measureText(text).width;

export const getOffsetForX = (line: TextLineLayout, x: number): number => {
  if (line.positions.length <= 1) {
    return line.startOffset;
  }

  const localX = x - line.x;

  for (let index = 0; index < line.positions.length - 1; index += 1) {
    const left = line.positions[index];
    const right = line.positions[index + 1];
    const middle = (left + right) / 2;
    if (localX <= middle) {
      return line.startOffset + index;
    }
  }

  return line.endOffset;
};

export const buildTextLineLayouts = (
  ctx: MeasureContext,
  text: string,
  options: TextLayoutOptions,
): TextLineLayout[] => {
  const lines: TextLineLayout[] = [];
  const maxWidth = clampWidth(options.maxWidth);
  let lineStart = 0;
  let lineText = '';
  let positions = [0];
  let width = 0;
  let y = options.y;
  let loggedApproxDrift = false;

  const pushLine = (endOffset: number): void => {
    lines.push({
      text: lineText,
      startOffset: lineStart,
      endOffset,
      positions: [...positions],
      width,
      x: options.x,
      y,
      height: options.lineHeight,
    });
    y += options.lineHeight;
    loggedApproxDrift = false;
  };

  if (text.length === 0) {
    pushLine(0);
    return lines;
  }

  let index = 0;
  while (index < text.length) {
    const char = text[index];

    if (char === '\n') {
      pushLine(index);
      index += 1;
      lineStart = index;
      lineText = '';
      positions = [0];
      width = 0;
      continue;
    }

    const charWidth = Math.max(measureTextWidth(ctx, char), 2);
    const nextText = lineText + char;
    const exactNextWidth = Math.max(width, measureTextWidth(ctx, nextText), 2);
    const approximateNextWidth = width + charWidth;

    if (DEBUG_LAYOUT && !loggedApproxDrift && lineText.length > 0) {
      const drift = Math.abs(exactNextWidth - approximateNextWidth);
      if (drift >= 0.75) {
        console.debug('[layout:text-drift]', {
          lineStart,
          nextOffset: index + 1,
          approximateNextWidth,
          exactNextWidth,
          drift,
          sample: nextText.slice(Math.max(0, nextText.length - 48)),
        });
        loggedApproxDrift = true;
      }
    }

    if (lineText.length > 0 && exactNextWidth > maxWidth) {
      pushLine(index);
      lineStart = index;
      lineText = '';
      positions = [0];
      width = 0;
      continue;
    }

    lineText = nextText;
    width = exactNextWidth;
    positions.push(width);
    index += 1;
  }

  pushLine(text.length);
  return lines;
};
