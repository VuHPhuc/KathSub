import React, { useEffect, useState } from 'react';
import { useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Card, Field, Select } from '../common/ui';
import { IconFileImport } from '../Icons/StudioIcons';
import { importInto } from '../../utils/subtitleImport';
import { LANGS } from './RecogniseCard';

// Subtitles that already exist as a file: picked, or the .srt lying next to the video
export default function ImportCard({ addToast }) {
  const { language, activeItemId, videoPath, subtitles, job, transcribe, setTranscribe } = useFields(
    'language', 'activeItemId', 'videoPath', 'subtitles', 'job', 'transcribe', 'setTranscribe'
  );
  const [busy, setBusy] = useState(false);
  const [sidecar, setSidecar] = useState(null); // import result of the file beside the video
  const tr = (k) => t(k, language);
  const locked = !activeItemId || busy || job?.itemId === activeItemId;

  useEffect(() => {
    setSidecar(null);
    if (!videoPath) return undefined;
    let alive = true;
    window.electron.sidecarSubtitle(videoPath).then((res) => alive && res?.success && setSidecar(res)).catch(() => {});
    return () => { alive = false; };
  }, [videoPath]);

  const load = async (getFile) => {
    setBusy(true);
    await importInto(activeItemId, getFile, addToast);
    setBusy(false);
  };

  return (
    <Card id="import" icon={<IconFileImport size={16} />} title={tr('cardImport')} defaultOpen={false}
      status={subtitles.length ? tr('lineCount').replace('{n}', () => subtitles.length) : ''}>
      <div className="hint">{tr('importHint')}</div>
      <div className="card-actions">
        <button type="button" className="btn btn-secondary" id="tb-import-subtitle" onClick={() => load(() => window.electron.importSubtitle())} disabled={locked}>
          {busy ? tr('importing') : tr('importPick')}
        </button>
      </div>
      {sidecar && !subtitles.length && (
        <div className="notice">
          <span className="private">{tr('sidecarFound').replace('{file}', () => sidecar.fileName)}</span>
          <button type="button" className="btn btn-secondary" id="btn-use-sidecar" onClick={() => load(async () => sidecar)} disabled={locked}>
            {tr('sidecarUse')}
          </button>
        </div>
      )}
      <Field label={tr('subtitleLanguage')} hint={tr('existingLangHint')}>
        <Select id="select-existing-src-lang" value={transcribe.existingSrcLang ?? 'auto'} onChange={(existingSrcLang) => setTranscribe({ existingSrcLang })}
          options={[{ value: 'auto', label: tr('guessLanguage') }, ...LANGS.map(([value, key]) => ({ value, label: tr(key) }))]} />
      </Field>
    </Card>
  );
}
