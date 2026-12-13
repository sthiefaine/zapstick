/**
 * The playhead moves many times a second. It lives outside React state so a
 * tick re-renders only the few elements that display it, never the editor.
 */
export type Playhead = {
 get: () => number;
 set: (time: number) => void;
 subscribe: (listener: () => void) => () => void;
};

export function createPlayhead(initial = 0): Playhead {
 let value = initial;
 const listeners = new Set<() => void>();
 return {
  get: () => value,
  set(time) {
   if (!Number.isFinite(time) || time === value) return;
   value = time;
   for (const listener of [...listeners]) listener();
  },
  subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
 };
}
