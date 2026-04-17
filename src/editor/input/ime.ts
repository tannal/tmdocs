export type ImeBindings = {
  onTextInput: (value: string) => void;
  onCompositionStart: () => void;
  onCompositionUpdate: (value: string) => void;
  onCompositionEnd: (value: string) => void;
  onFocus: () => void;
  onBlur: () => void;
};

export const attachImeHandlers = (
  textarea: HTMLTextAreaElement,
  bindings: ImeBindings,
): (() => void) => {
  let composing = false;
  let ignoreNextInput = false;

  const clearTextarea = (): void => {
    textarea.value = '';
  };

  const onInput = (): void => {
    if (ignoreNextInput) {
      ignoreNextInput = false;
      clearTextarea();
      return;
    }

    if (composing) {
      return;
    }

    const value = textarea.value;
    clearTextarea();
    if (value.length > 0) {
      bindings.onTextInput(value);
    }
  };

  const onCompositionStart = (): void => {
    composing = true;
    bindings.onCompositionStart();
  };

  const onCompositionUpdate = (event: CompositionEvent): void => {
    bindings.onCompositionUpdate(event.data ?? textarea.value);
  };

  const onCompositionEnd = (event: CompositionEvent): void => {
    composing = false;
    ignoreNextInput = true;
    const value = event.data ?? textarea.value;
    clearTextarea();
    bindings.onCompositionEnd(value);
  };

  const onBlur = (): void => {
    composing = false;
    ignoreNextInput = false;
    clearTextarea();
    bindings.onBlur();
  };

  textarea.addEventListener('input', onInput);
  textarea.addEventListener('compositionstart', onCompositionStart);
  textarea.addEventListener('compositionupdate', onCompositionUpdate);
  textarea.addEventListener('compositionend', onCompositionEnd);
  textarea.addEventListener('focus', bindings.onFocus);
  textarea.addEventListener('blur', onBlur);

  return () => {
    textarea.removeEventListener('input', onInput);
    textarea.removeEventListener('compositionstart', onCompositionStart);
    textarea.removeEventListener('compositionupdate', onCompositionUpdate);
    textarea.removeEventListener('compositionend', onCompositionEnd);
    textarea.removeEventListener('focus', bindings.onFocus);
    textarea.removeEventListener('blur', onBlur);
  };
};
