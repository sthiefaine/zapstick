'use client';

import {LoaderCircle, Play, RefreshCw, RotateCcw, TriangleAlert} from 'lucide-react';
import {usePreferences} from '@/components/preferences-provider';
import './stage-state.css';

export type StageStateKind = 'loading' | 'tap' | 'failed';
type Props = {
  kind: StageStateKind;
  /** Why the media cannot be shown, as a translation source. */
  reason?: string;
  onPlay: () => void;
  onRetry: () => void;
  onReset: () => void;
  resetDisabled?: boolean;
};

/** What the preview says when it has no picture to show, so it is never
 * silently blank: the media is still opening, it waits for a tap because the
 * browser refused to start it, or it cannot be shown and here is what to do.
 * Mount as the last child of `.stage`; it covers the media, not the creation
 * progress. */
export function StageState({kind, reason, onPlay, onRetry, onReset, resetDisabled = false}: Props) {
  const {t} = usePreferences();
  // The outer layer only measures the stage; the body inside adapts to it.
  if (kind === 'loading') return <div className="stage-state stage-state-loading" role="status"><div className="stage-state-body"><LoaderCircle className="spin" size={24} aria-hidden="true"/><span>{t('Ouverture du média…')}</span></div></div>;
  if (kind === 'tap') return <div className="stage-state stage-state-tap"><div className="stage-state-body"><button type="button" className="stage-state-play" onClick={onPlay}><span aria-hidden="true"><Play size={26} fill="currentColor"/></span>{t('Touche pour lire')}</button></div></div>;
  return <div className="stage-state stage-state-failed" role="alert"><div className="stage-state-body">
    <TriangleAlert size={22} aria-hidden="true"/>
    <p>{t(reason || 'Impossible de charger ce média.')}</p>
    <div className="stage-state-actions">
      <button type="button" className="stage-state-action" onClick={onRetry}><RefreshCw size={15} aria-hidden="true"/>{t('Réessayer')}</button>
      <button type="button" className="stage-state-action stage-state-primary" disabled={resetDisabled} onClick={onReset}><RotateCcw size={15} aria-hidden="true"/>{t('Recommencer')}</button>
    </div>
  </div></div>;
}
