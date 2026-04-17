export type MouseBindings = {
  onPointerDown: (event: PointerEvent, point: { x: number; y: number }) => void;
  onPointerMove: (event: PointerEvent, point: { x: number; y: number }) => void;
  onPointerUp: (event: PointerEvent, point: { x: number; y: number }) => void;
};

const toLocalPoint = (element: HTMLElement, event: PointerEvent): { x: number; y: number } => {
  const rect = element.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
};

export const attachMouseHandlers = (
  element: HTMLElement,
  bindings: MouseBindings,
): (() => void) => {
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    if (!element.hasPointerCapture(event.pointerId)) {
      element.setPointerCapture(event.pointerId);
    }
    bindings.onPointerDown(event, toLocalPoint(element, event));
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!element.hasPointerCapture(event.pointerId)) {
      return;
    }
    bindings.onPointerMove(event, toLocalPoint(element, event));
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!element.hasPointerCapture(event.pointerId)) {
      return;
    }

    element.releasePointerCapture(event.pointerId);
    bindings.onPointerUp(event, toLocalPoint(element, event));
  };

  const onLostPointerCapture = (event: PointerEvent): void => {
    bindings.onPointerUp(event, toLocalPoint(element, event));
  };

  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', onPointerUp);
  element.addEventListener('lostpointercapture', onLostPointerCapture);

  return () => {
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', onPointerUp);
    element.removeEventListener('pointercancel', onPointerUp);
    element.removeEventListener('lostpointercapture', onLostPointerCapture);
  };
};
