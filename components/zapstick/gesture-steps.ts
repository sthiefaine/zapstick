/** Safari's gesture events carry the scale and the rotation since the gesture
 * began. `step` returns the change since the previous event.
 *
 * On a touch screen the same fingers are also tracked as pointers, so their
 * gesture events are skipped; each of them must still move the reference.
 * Otherwise one change that arrives after the fingers left applies the whole
 * pinch a second time: 40 % becomes 20 %, the floor. */
export function createGestureSteps() {
  let last = {scale: 1, rotation: 0};
  return {
    begin() { last = {scale: 1, rotation: 0}; },
    step(scale: number, rotation: number): {scale: number; rotate: number} {
      const change = {scale: scale / last.scale, rotate: rotation - last.rotation};
      last = {scale, rotation};
      return change;
    },
  };
}
