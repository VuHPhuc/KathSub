import React, { useMemo } from 'react';
import useStore, { activeItem, useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Card, Segmented, Switch } from '../common/ui';
import { IconVoice } from '../Icons/StudioIcons';
import VoicePicker from './VoicePicker';
import { dubNow } from '../../utils/pipeline';
import { dubSignature, spokenLines } from '../../utils/dubLines';

// 'none' | 'ready' | 'stale' (text, timing or voice changed since) for the open video's dub
export function useDubState() {
  const item = useStore(activeItem);
  const subtitles = useStore((s) => s.subtitles);
  const dubbing = useStore((s) => s.dubbing);
  const signature = item?.dub?.signature;
  return useMemo(
    () => (!signature ? 'none' : signature === dubSignature(subtitles, dubbing) ? 'ready' : 'stale'),
    [signature, subtitles, dubbing]
  );
}

export default function DubCard({ addToast }) {
  const { language, flow, setFlow, dubbing, setDubbing, job, setupBusy, activeItemId, subtitles, removeDub } = useFields(
    'language', 'flow', 'setFlow', 'dubbing', 'setDubbing', 'job', 'setupBusy', 'activeItemId', 'subtitles', 'removeDub'
  );
  const tr = (k) => t(k, language);
  const dub = useDubState();
  const firstLine = spokenLines(subtitles, dubbing).find((s) => s.text?.trim()); // the sample is a line the dub will say

  return (
    <Card id="dub" icon={<IconVoice size={16} />} title={tr('cardDub')} status={tr(dub === 'stale' ? 'dubStaleShort' : flow.dub ? 'on' : 'off')}>
      <Switch id="toggle-dub" label={tr('dubInFlow')} checked={flow.dub} onChange={(on) => setFlow({ dub: on })} disabled={Boolean(job)} />
      <VoicePicker addToast={addToast} sample={firstLine?.text.split('\n').pop()} />
      <div className="field">
        <span className="field-label">{tr('dubFit')}</span>
        <Segmented
          label={tr('dubFit')} value={dubbing.mode} onChange={(mode) => setDubbing({ mode })} disabled={Boolean(job)}
          options={[{ value: 'keep', label: tr('dubKeep') }, { value: 'strict', label: tr('dubStrict') }]}
        />
        <div className="hint">{tr(dubbing.mode === 'keep' ? 'dubKeepNote' : 'dubStrictNote')}</div>
      </div>
      <div className="private flat">
        <Switch id="toggle-skip-moans" label={tr('dubSkipMoans')} checked={dubbing.skipMoans} onChange={(skipMoans) => setDubbing({ skipMoans })} disabled={Boolean(job)} />
      </div>
      {activeItemId && (
        <div className="card-actions">
          <button type="button" className="btn btn-secondary" id="btn-dub-now" onClick={() => dubNow(activeItemId, addToast)} disabled={Boolean(job) || setupBusy || !firstLine || dub === 'ready'}>
            {tr(dub === 'ready' ? 'dubReady' : dub === 'stale' ? 'dubAgain' : 'dubNow')}
          </button>
          {dub !== 'none' && (
            <button type="button" className="btn btn-ghost" id="btn-dub-remove" onClick={() => removeDub(activeItemId)} disabled={Boolean(job)}>
              {tr('dubRemove')}
            </button>
          )}
        </div>
      )}
      {dub === 'stale' && <div className="notice">{tr('dubStale')}</div>}
    </Card>
  );
}
