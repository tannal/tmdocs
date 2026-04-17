import { getSelectedImage } from '../commands';
import { PARAGRAPH_FONT, TABLE_FONT } from '../layout/layout-engine';
import { pointToKey } from '../selection';
import type { BlockLayout, ImageBlockLayout, RenderFrame } from '../types';
import { drawRemotePresence } from './draw-presence';
import { drawSelectionRects } from './draw-selection';
import { drawTable } from './draw-table';
import { drawTextLines } from './draw-text';

export class Renderer {
  private readonly imageCache = new Map<string, HTMLImageElement>();

  constructor(private readonly invalidate: () => void) {}

  render(
    ctx: CanvasRenderingContext2D,
    frame: RenderFrame,
    viewport: { width: number; height: number },
  ): void {
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    const { page } = frame.layout;
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(page.x, page.y, page.width, page.height);
    ctx.restore();

    drawSelectionRects(ctx, frame.layout.selectionRects);

    frame.layout.blockLayouts.forEach((layout) => {
      this.drawBlock(ctx, frame, layout);
    });

    drawRemotePresence(ctx, frame.doc, frame.layout, frame.remotes);

    const isCollapsed = pointToKey(frame.selection.anchor) === pointToKey(frame.selection.focus);
    if (frame.focused && frame.caretVisible && isCollapsed) {
      const caret = frame.layout.carets.find(
        (entry) => pointToKey(entry.point) === pointToKey(frame.selection.focus),
      );

      if (caret) {
        ctx.fillStyle = '#2563eb';
        ctx.fillRect(caret.x, caret.y, 2, caret.height);
      }
    }

    ctx.fillStyle = '#64748b';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(`Room: ${frame.roomId}`, page.x + 18, page.y + page.height - 16);
  }

  private drawBlock(
    ctx: CanvasRenderingContext2D,
    frame: RenderFrame,
    layout: BlockLayout,
  ): void {
    const block = frame.doc.blocks[layout.blockIndex];

    if (layout.type === 'paragraph' && block.type === 'paragraph') {
      ctx.font = PARAGRAPH_FONT;
      drawTextLines(ctx, layout.lines);
      return;
    }

    if (layout.type === 'image' && block.type === 'image') {
      this.drawImage(ctx, layout, block.src, block.alt ?? 'image', getSelectedImage(frame.doc, frame.selection)?.id === block.id);
      return;
    }

    if (layout.type === 'table' && block.type === 'table') {
      ctx.font = TABLE_FONT;
      drawTable(ctx, layout);
    }
  }

  private drawImage(
    ctx: CanvasRenderingContext2D,
    layout: ImageBlockLayout,
    src: string,
    alt: string,
    selected: boolean,
  ): void {
    const image = this.getImage(src);

    ctx.save();
    ctx.fillStyle = '#e2e8f0';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.fillRect(layout.rect.x, layout.rect.y, layout.rect.width, layout.rect.height);
    ctx.strokeRect(layout.rect.x, layout.rect.y, layout.rect.width, layout.rect.height);

    if (image.complete && image.naturalWidth > 0) {
      ctx.drawImage(image, layout.rect.x, layout.rect.y, layout.rect.width, layout.rect.height);
    } else {
      ctx.fillStyle = '#475569';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillText(alt || 'Image', layout.rect.x + 16, layout.rect.y + 28);
    }

    if (selected) {
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(37, 99, 235, 0.22)';
      ctx.shadowBlur = 10;
      ctx.strokeRect(layout.rect.x - 2, layout.rect.y - 2, layout.rect.width + 4, layout.rect.height + 4);
    }

    ctx.restore();
  }

  private getImage(src: string): HTMLImageElement {
    const cached = this.imageCache.get(src);
    if (cached) {
      return cached;
    }

    const image = new Image();
    image.onload = () => this.invalidate();
    image.src = src;
    this.imageCache.set(src, image);
    return image;
  }
}
