import * as Y from 'yjs';

export class EditorHistory {
  constructor(private readonly undoManager: Y.UndoManager) {}

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  stopCapturing(): void {
    this.undoManager.stopCapturing();
  }
}
