import { getSelectionRects } from '../layout/layout-engine';
import { pointToKey } from '../selection';
import type { DocumentModel, LayoutSnapshot, RemotePresence } from '../types';

export const drawRemotePresence = (
  ctx: CanvasRenderingContext2D,
  doc: DocumentModel,
  layout: LayoutSnapshot,
  remotes: RemotePresence[],
): void => {
  remotes.forEach((remote) => {
    if (!remote.selection) {
      return;
    }

    const rects = getSelectionRects(doc, layout.blockLayouts, remote.selection);
    if (rects.length > 0) {
      ctx.fillStyle = `${remote.color}33`;
      rects.forEach((rect) => {
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      });
    }

    const caret = layout.carets.find(
      (entry) => pointToKey(entry.point) === pointToKey(remote.selection!.focus),
    );
    if (!caret) {
      return;
    }

    ctx.fillStyle = remote.color;
    ctx.fillRect(caret.x, caret.y, 2, caret.height);
    ctx.font = '12px system-ui';
    const labelWidth = Math.max(44, ctx.measureText(remote.name).width + 14);
    ctx.fillRect(caret.x - 2, caret.y - 18, labelWidth, 16);
    ctx.fillStyle = '#fff';
    ctx.fillText(remote.name, caret.x + 4, caret.y - 6);
  });
};

