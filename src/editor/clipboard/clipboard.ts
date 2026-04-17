export type ClipboardBindings = {
  onCopy: (event: ClipboardEvent) => void | Promise<void>;
  onCut: (event: ClipboardEvent) => void | Promise<void>;
  onPaste: (event: ClipboardEvent) => void | Promise<void>;
};

export const attachClipboardHandlers = (
  element: HTMLElement,
  bindings: ClipboardBindings,
): (() => void) => {
  const onCopy = (event: ClipboardEvent): void => {
    void bindings.onCopy(event);
  };

  const onCut = (event: ClipboardEvent): void => {
    void bindings.onCut(event);
  };

  const onPaste = (event: ClipboardEvent): void => {
    void bindings.onPaste(event);
  };

  element.addEventListener('copy', onCopy);
  element.addEventListener('cut', onCut);
  element.addEventListener('paste', onPaste);

  return () => {
    element.removeEventListener('copy', onCopy);
    element.removeEventListener('cut', onCut);
    element.removeEventListener('paste', onPaste);
  };
};
