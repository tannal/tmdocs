export type KeyboardBindings = {
  onMoveLeft: (extend: boolean) => void;
  onMoveRight: (extend: boolean) => void;
  onMoveUp: (extend: boolean) => void;
  onMoveDown: (extend: boolean) => void;
  onBackspace: () => void;
  onDelete: () => void;
  onEnter: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSelectAll: () => void;
  onInsertTable: () => void;
  onEscape: () => void;
};

export const attachKeyboardHandlers = (
  element: HTMLElement,
  bindings: KeyboardBindings,
): (() => void) => {
  const onKeyDown = (event: KeyboardEvent): void => {
    const modifier = event.metaKey || event.ctrlKey;

    if (modifier && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      bindings.onSelectAll();
      return;
    }

    if (modifier && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      bindings.onUndo();
      return;
    }

    if ((modifier && event.shiftKey && event.key.toLowerCase() === 'z') || (modifier && event.key.toLowerCase() === 'y')) {
      event.preventDefault();
      bindings.onRedo();
      return;
    }

    if (modifier && event.altKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      bindings.onInsertTable();
      return;
    }

    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        bindings.onMoveLeft(event.shiftKey);
        return;
      case 'ArrowRight':
        event.preventDefault();
        bindings.onMoveRight(event.shiftKey);
        return;
      case 'ArrowUp':
        event.preventDefault();
        bindings.onMoveUp(event.shiftKey);
        return;
      case 'ArrowDown':
        event.preventDefault();
        bindings.onMoveDown(event.shiftKey);
        return;
      case 'Backspace':
        event.preventDefault();
        bindings.onBackspace();
        return;
      case 'Delete':
        event.preventDefault();
        bindings.onDelete();
        return;
      case 'Enter':
        event.preventDefault();
        bindings.onEnter();
        return;
      case 'Escape':
        bindings.onEscape();
        return;
      default:
        break;
    }
  };

  element.addEventListener('keydown', onKeyDown);
  return () => element.removeEventListener('keydown', onKeyDown);
};
