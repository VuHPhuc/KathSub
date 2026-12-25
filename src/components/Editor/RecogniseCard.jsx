import React, { useEffect, useMemo, useState } from 'react';
import useStore, { activeItem, useFields } from '../../store/subtitleStore';
import { t, errorMessage } from '../../locales';
import { Card, Field, Select, Segmented, Switch } from '../common/ui';
import { IconWand, IconChevronDown } from '../Icons/StudioIcons';
import OllamaSetup from '../AutoTranscribe/OllamaSetup';
import useOllama from '../AutoTranscribe/useOllama';
import { recogniseAgain, translateNow, tidyMoansNow } from '../../utils/pipeline';
import { tidyMoans } from '../../utils/moans';

const MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3-turbo', 'anime-ja'];
// Models that only transcribe one language (electron/services/whisper.js MODEL_OPTIONS)
const MODEL_LANG = { 'anime-ja': 'ja' };
export const LANGS = [
  ['vi', 'langVi'], ['en', 'langEn'], ['ja', 'langJa'], ['ko', 'langKo'], ['zh', 'langZh'], ['es', 'langEs'],
  ['fr', 'langFr'], ['de', 'langDe'], ['pt', 'langPt'], ['ru', 'langRu'], ['th', 'langTh'], ['id', 'langId'],
];
// Where the burned-in subtitles sit (electron/services/ocr.js REGIONS)
const OCR_REGIONS = ['bottom', 'bottomHalf', 'middle', 'top', 'full'];
const OCR_PLACES = ['original', 'bottom'];
// Suggested Ollama model for reading subtitles (small, reads Japanese / Chinese / Korean text well)
const VISION_MODEL = 'qwen2.5vl:3b';
// Kinds of video the Ollama translator adapts to (electron/services/translate.js)
const GENRES = ['general', 'gaming', 'anime', 'adult', 'meme'];
// Hardware acceleration for the local models (electron/services/gpu.js)
const ACCEL_MODES = ['auto', 'gpu', 'cpu'];
const MOAN_MODES = ['keep', 'merge', 'drop'];
// electron/services/translate.js TONES, ADDRESS (Vietnamese only) and NOTES_MAX
const TONES = ['soft', 'natural', 'blunt'];
const ADDRESSES = ['auto', 'anh-em', 'chi-em', 'minh-ban', 'tao-may'];
const NOTES_MAX = 500;
// 197 → "0.2 s", 25431 → "25.4 s"; unknown → "?"
const formatSeconds = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : '?');

export default function RecogniseCard({ addToast }) {
  const {
    transcribe: o, setTranscribe: set, setGenre, language, job, activeItemId, subtitles, apiKey, setApiKey, setupBusy, setSetupBusy,
  } = useFields(
    'transcribe', 'setTranscribe', 'setGenre', 'language', 'job', 'activeItemId', 'subtitles', 'apiKey', 'setApiKey', 'setupBusy', 'setSetupBusy'
  );
  const { ollama, setOllama, refresh } = useOllama();
  const [more, setMore] = useState(false);
  const [gpu, setGpu] = useState(null); // { supported, failed, reason, speed, ... } from main
  const [visionPull, setVisionPull] = useState(null); // { message, percent } while a vision model downloads
  const tr = (k) => t(k, language);
  const langOptions = LANGS.map(([value, key]) => ({ value, label: tr(key) }));
  const langName = (code) => tr(LANGS.find(([c]) => c === code)?.[1]);

  const running = Boolean(job);
  const ocr = o.transcribeMode === 'ocr';
  const local = o.transcribeMode === 'local';
  const translating = o.targetLang !== 'none';
  // A single-language model fixes the spoken language (the user's own choice is kept for the other models)
  const fixedLang = local ? MODEL_LANG[o.modelSize] : undefined;
  const hasText = subtitles.some((s) => s.text?.trim());
  const adult = o.genre === 'adult';
  const itemLang = useStore((s) => activeItem(s)?.lang);
  const japanese = local && (o.subLang === 'ja' || (o.subLang === 'auto' && itemLang === 'ja'));
  const moans = useMemo(() => (adult ? tidyMoans(subtitles, o.moans).moans : 0), [adult, subtitles, o.moans]);

  // Whether the GPU works here for the chosen model (asked again after each job: a job can find it broken)
  useEffect(() => {
    if (running) return undefined;
    let live = true;
    window.electron.gpuStatus(o.modelSize).then((res) => live && res && setGpu(res)).catch(() => {});
    return () => { live = false; };
  }, [running, o.modelSize]);

  // Download the recommended vision model for OCR (progress comes on the Ollama setup channel)
  const pullVision = async () => {
    setVisionPull({ message: '', percent: 0 });
    setSetupBusy(true);
    const off = window.electron.on('ollama-setup-progress', (p) => setVisionPull({ message: p.message ?? '', percent: p.percent ?? 0 }));
    try {
      const res = await window.electron.ollamaPull(VISION_MODEL);
      if (!res.success) addToast(`${tr('error')}: ${errorMessage(res, language)}`, 'error');
    } finally {
      off();
      setVisionPull(null);
      setSetupBusy(false);
      refresh();
    }
  };

  const status = [
    tr(ocr ? 'sourceOcr' : local ? 'sourceLocal' : 'sourceCloud'),
    translating ? `→ ${langName(o.targetLang)}` : '',
  ].filter(Boolean).join(' ');

  const madeInto = translating && subtitles.find((s) => s.textLang)?.textLang; // the language this video is translated into
  const modelHint = fixedLang ? tr('animeModelNote') : adult && japanese && tr('adultAnimeModel');

  // .private: what tells that the video is an 18+ one is not to be read while the screen is covered

  // What only the Ollama translator can follow. In sight for an 18+ video, under "More options" for the others
  const translatorFields = translating && o.engine === 'ollama' && (
    <div className="private flat">
      {adult && (
        <div className="field">
          <span className="field-label">{tr('tone')}</span>
          <Segmented
            label={tr('tone')} idPrefix="tone" value={o.tone} onChange={(tone) => set({ tone })} disabled={running}
            options={TONES.map((v) => ({ value: v, label: tr(`tone_${v}`) }))}
          />
          <div className="hint">{tr(`toneHint_${o.tone}`)}</div>
        </div>
      )}
      {o.targetLang === 'vi' && (
        <Field label={tr('address')} hint={adult && o.address === 'auto' && tr('addressAdultHint')}>
          <Select id="select-address" value={o.address} onChange={(address) => set({ address })} disabled={running}
            options={ADDRESSES.map((v) => ({ value: v, label: tr(`address_${v}`) }))} />
        </Field>
      )}
      <Field label={tr('translatorNotes')} hint={`${tr('translatorNotesHint')} ${o.notes.length}/${NOTES_MAX}`}>
        <textarea className="input" id="input-notes" rows={3} maxLength={NOTES_MAX} placeholder={tr('translatorNotesExample')}
          value={o.notes} onChange={(e) => set({ notes: e.target.value })} disabled={running} />
      </Field>
    </div>
  );

  return (
    <Card id="recognise" icon={<IconWand size={16} />} title={tr('cardRecognise')} status={status}>
      <Segmented
        label={tr('cardRecognise')} idPrefix="tab" value={o.transcribeMode} disabled={running}
        onChange={(transcribeMode) => set({ transcribeMode })}
        options={[
          { value: 'local', label: tr('sourceLocal'), title: tr('localNote') },
          { value: 'ocr', label: tr('sourceOcr'), title: tr('ocrNote') },
          { value: 'cloud', label: tr('sourceCloud'), title: tr('cloudNote') },
        ]}
      />

      <div className="private flat">
        <Switch id="toggle-adult" label={tr('adultMode')} title={tr('adultModeHint')} checked={adult} onChange={(on) => setGenre(on ? 'adult' : null)} disabled={running} />
      </div>
      {adult && (
        <div className="field private">
          <span className="field-label">{tr('moans')}</span>
          <Segmented
            label={tr('moans')} idPrefix="moans" value={o.moans} onChange={(v) => set({ moans: v })} disabled={running}
            options={MOAN_MODES.map((v) => ({ value: v, label: tr(`moans_${v}`) }))}
          />
          <div className="hint">{tr(`moansHint_${o.moans}`)}</div>
          {activeItemId && moans > 0 && (
            <div className="card-actions">
              <button type="button" className="btn btn-secondary" id="btn-tidy-moans" onClick={() => tidyMoansNow(activeItemId, addToast)} disabled={running}>
                {tr('moansTidy').replace('{n}', () => moans)}
              </button>
            </div>
          )}
        </div>
      )}

      {ocr ? (
        <>
          <Field label={tr('subtitleLanguage')}>
            <Select id="select-ocr-lang" value={o.ocrLang} onChange={(ocrLang) => set({ ocrLang })} options={langOptions} disabled={running} />
          </Field>
          <Field label={tr('ocrRegion')}>
            <Select id="select-ocr-region" value={o.ocrRegion} onChange={(ocrRegion) => set({ ocrRegion })} disabled={running}
              options={OCR_REGIONS.map((r) => ({ value: r, label: tr(`ocrRegion_${r}`) }))} />
          </Field>
          <Field label={tr('ocrPlace')}>
            <Select id="select-ocr-place" value={o.ocrPlace} onChange={(ocrPlace) => set({ ocrPlace })} disabled={running}
              options={OCR_PLACES.map((p) => ({ value: p, label: tr(`ocrPlace_${p}`) }))} />
          </Field>
        </>
      ) : (
        <Field label={tr('sourceLanguage')} hint={modelHint && <span className="private">{modelHint}</span>}>
          <Select id="select-lang" value={fixedLang ?? o.subLang} onChange={(subLang) => set({ subLang })} disabled={running || Boolean(fixedLang)}
            options={[{ value: 'auto', label: tr('langAuto') }, ...langOptions]} />
        </Field>
      )}

      {o.transcribeMode === 'cloud' && (
        <Field label={tr('apiKey')}>
          <input type="password" className="input" id="input-api-key" placeholder={tr('enterApiKey')} value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" disabled={running} />
        </Field>
      )}

      <Field label={tr('translateTo')}>
        <Select id="select-target-lang" value={o.targetLang} onChange={(targetLang) => set({ targetLang })} disabled={running}
          options={[{ value: 'none', label: tr('noTranslate') }, ...langOptions]} />
      </Field>
      {madeInto && madeInto !== o.targetLang && (
        <div className="notice" id="notice-other-language">
          {tr('translatedInto').replace('{from}', () => langName(madeInto)).replace('{to}', () => langName(o.targetLang)).replace('{button}', () => tr('startTranslateExisting'))}
        </div>
      )}

      {translating && (
        <>
          <Field label={tr('translateEngine')}>
            <Select id="select-engine" value={o.engine} onChange={(engine) => set({ engine })} disabled={running}
              options={[{ value: 'nllb', label: tr('engineNllb') }, { value: 'ollama', label: tr('engineOllama') }, { value: 'google', label: tr('engineGoogle') }]} />
          </Field>
          {/* The 18+ notice says the same about Google */}
          {!(adult && o.engine === 'google') && <div className="hint">{tr(o.engine === 'nllb' ? 'nllbNote' : o.engine === 'google' ? 'googleNote' : 'ollamaNote')}</div>}
          {adult && o.engine !== 'ollama' && (
            <div className="notice private" id="notice-adult-engine">
              {tr(o.engine === 'google' ? 'adultGoogle' : 'adultNllb')}
              <button type="button" className="btn btn-secondary" id="btn-use-ollama" onClick={() => set({ engine: 'ollama' })} disabled={running}>
                {tr('useOllama')}
              </button>
            </div>
          )}
          {o.engine === 'ollama' && (
            <OllamaSetup
              uiLang={language}
              status={ollama}
              setStatus={(s) => setOllama({ visionModels: [], ...ollama, ...s })}
              model={o.ollamaModel}
              setModel={(ollamaModel) => set({ ollamaModel })}
              disabled={running}
              onBusyChange={setSetupBusy}
            />
          )}
          {adult && translatorFields}
          <Segmented
            label={tr('outputMode')} value={o.outputMode} onChange={(outputMode) => set({ outputMode })} disabled={running}
            options={[{ value: 'translated', label: tr('translatedOnly') }, { value: 'bilingual', label: tr('bilingual') }]}
          />
        </>
      )}

      <button type="button" className={`more-toggle${more ? ' open' : ''}`} id="btn-more-options" onClick={() => setMore((v) => !v)} aria-expanded={more}>
        <IconChevronDown size={13} /> {tr('moreOptions')}
        {/* Notes are kept for the next video: not to be forgotten in there */}
        {!more && !adult && translatorFields && (o.notes.trim()
          ? <span className="more-note private">{tr('hasNotes')}</span>
          : o.targetLang === 'vi' && o.address !== 'auto' && <span className="more-note private">{tr('hasAddress')}</span>)}
      </button>
      {more && (
        <>
          {local && (
            <div className="private flat">
              <Field label={tr('modelSize')} hint={tr('localNote')}>
                <Select id="select-model" value={o.modelSize} onChange={(modelSize) => set({ modelSize })} disabled={running}
                  options={MODELS.map((m) => ({ value: m, label: tr(m) }))} />
              </Field>
            </div>
          )}
          {local && (
            <div className="field">
              <span className="field-label">{tr('accel')}</span>
              <Segmented
                label={tr('accel')} idPrefix="tab-accel" value={o.accel} onChange={(accel) => set({ accel })} disabled={running}
                options={ACCEL_MODES.map((m) => ({ value: m, label: tr(`accel_${m}`), disabled: m === 'gpu' && gpu?.supported === false }))}
              />
              <div className="hint">
                {gpu?.supported === false ? tr('accelUnsupported')
                  : gpu?.failed && o.accel === 'auto' ? tr('accelFailed')
                    : o.accel === 'auto' && gpu?.autoUsesGpu && gpu?.discrete === false ? tr('accelNoDiscrete')
                      : o.accel === 'auto' && gpu?.speed?.fast === false ? tr('accelSlow')
                        : tr('accelNote')}
                {/* What the GPU self-test measured for this model (shown once it has run) */}
                {gpu?.speed && o.accel !== 'cpu' && (
                  <> {tr('accelSpeed')
                    .replace('{gpu}', () => (gpu.speed.gpuMs != null ? formatSeconds(gpu.speed.gpuMs) : `> ${formatSeconds(gpu.speed.slowerThanMs)}`))
                    .replace('{cpu}', () => formatSeconds(gpu.speed.cpuMs ?? gpu.speed.cpuEstMs))}</>
                )}
              </div>
            </div>
          )}
          {local && (
            <div className="private flat">
              <Switch id="toggle-vocals" label={tr('includeVocals')} checked={o.includeVocals} onChange={(includeVocals) => set({ includeVocals })} disabled={running} />
            </div>
          )}
          {ocr && (
            <Field label={tr('ocrEngine')} hint={tr(o.ocrEngine === 'ollama' ? 'ocrOllamaNote' : 'ocrTesseractNote')}>
              <Select id="select-ocr-engine" value={o.ocrEngine} onChange={(ocrEngine) => set({ ocrEngine })} disabled={running}
                options={[{ value: 'tesseract', label: 'Tesseract' }, { value: 'ollama', label: 'Ollama AI' }]} />
            </Field>
          )}
          {ocr && o.ocrEngine === 'ollama' && ollama?.visionModels.length > 0 && (
            <Field label={tr('ocrModel')}>
              <Select id="select-ocr-model" value={o.ocrModel} onChange={(ocrModel) => set({ ocrModel })} disabled={running}
                options={ollama.visionModels.map((m) => ({ value: m, label: m }))} />
            </Field>
          )}
          {translating && o.engine === 'ollama' && (
            <>
              <div className="private flat">
                <Field label={tr('videoGenre')} hint={tr('videoGenreHint')}>
                  <Select id="select-genre" value={o.genre} onChange={setGenre} disabled={running}
                    options={GENRES.map((g) => ({ value: g, label: tr(`genre_${g}`) }))} />
                </Field>
              </div>
              {!adult && translatorFields}
              <Switch id="toggle-review" label={tr('reviewTranslation')} checked={o.review} onChange={(review) => set({ review })} disabled={running} />
            </>
          )}
        </>
      )}

      {/* Ollama OCR needs Ollama running and a model that can see pictures */}
      {ocr && o.ocrEngine === 'ollama' && !(ollama?.running && ollama.visionModels.includes(o.ocrModel)) && (
        <div className="notice error">
          {!ollama?.running ? tr('ocrOllamaNotRunning')
            : visionPull ? (visionPull.message || tr('processing'))
              : tr('ocrNoVisionModel').replace('{model}', () => VISION_MODEL)}
          {ollama?.running && !visionPull && (
            <button type="button" className="btn btn-secondary" id="btn-pull-vision" onClick={pullVision} disabled={running || setupBusy}>
              {tr('ollamaPull')} {VISION_MODEL}
            </button>
          )}
          {visionPull && <div className="progress"><div style={{ width: `${visionPull.percent}%` }} /></div>}
        </div>
      )}

      {activeItemId && (
        <div className="card-actions">
          <button type="button" className="btn btn-secondary" id="btn-recognise-now" onClick={() => recogniseAgain(activeItemId, addToast)} disabled={running || setupBusy}>
            {tr(hasText ? 'recogniseAgain' : 'recogniseOnly')}
          </button>
          {hasText && translating && (
            <button type="button" className="btn btn-secondary" id="btn-translate-now" onClick={() => translateNow(activeItemId, addToast)} disabled={running || setupBusy}>
              {tr('startTranslateExisting')}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
