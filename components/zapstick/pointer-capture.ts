/** Pointer capture that never throws.
 *
 * Safari raises `NotFoundError` ("The object can not be found here.") when the
 * touch was already cancelled, which every scroll and pinch does on an iPhone.
 * A drag still works without capture while the finger stays on the element, so
 * a refusal is reported to the caller instead of ending its handler. */
type Capturing = Pick<Element, 'setPointerCapture' | 'releasePointerCapture' | 'hasPointerCapture'>;

export function capturePointer(element: Capturing, pointerId: number): boolean {
  try { element.setPointerCapture(pointerId); return true; } catch { return false; }
}

export function releasePointer(element: Capturing, pointerId: number): void {
  try { if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId); } catch { /* Already released, or the pointer is gone. */ }
}
