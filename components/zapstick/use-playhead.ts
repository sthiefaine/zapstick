'use client';
import { useSyncExternalStore } from 'react';
import type { Playhead } from '@/lib/stickers/playhead';

/** Current preview time, for the small elements that draw the playhead. */
export function usePlayheadTime(playhead: Playhead): number {
 return useSyncExternalStore(playhead.subscribe, playhead.get, playhead.get);
}
