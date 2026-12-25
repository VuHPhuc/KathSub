import React, { useEffect, useRef, useState } from 'react';
import useStore, { useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Field, Select, Segmented, Slider } from '../common/ui';
import { IconPlay } from '../Icons/StudioIcons';
import { runJob, checked } from '../../utils/jobs';
import { voiceOptions } from '../../utils/pipeline';
import { LANGS } from './RecogniseCard';

const SAMPLE = {
  vi: 'Xin chào, đây là giọng đọc thử của KathSub.',
  en: 'Hello, this is a sample of the KathSub voice.',
  ko: '안녕하세요, 목소리 미리 듣기입니다.',
  es: 'Hola, esta es una muestra de la voz.',
  fr: 'Bonjour, ceci est un essai de la voix.',
  de: 'Hallo, das ist eine Hörprobe der Stimme.',
  pt: 'Olá, esta é uma amostra da voz.',
  ru: 'Здравствуйте, это пример голоса.',
};

// Which voice reads, how fast, and a button to hear it.
// sample: text to try the voice with (defaults to a sentence in the voice's language)
export default function VoicePicker({ addToast, sample = '' }) {
  const { language, dubbing, setDubbing, apiKey, setApiKey, job, setupBusy } = useFields(
    'language', 'dubbing', 'setDubbing', 'apiKey', 'setApiKey', 'job', 'setupBusy'
  );
  const [voices, setVoices] = useState(null);
  const audioRef = useRef(null);
  const tr = (k) => t(k, language);
  const { engine } = dubbing;
  const voice = dubbing.voices[engine];
  const pick = (value) => setDubbing({ voices: { ...dubbing.voices, [engine]: value } });

  // Asked again after a job: the offline voice may have been downloaded
  useEffect(() => {
    if (job) return;
    window.electron.ttsVoices().then((res) => {
      setVoices(res);
      const { dubbing: now, setDubbing: set } = useStore.getState();
      if (res.windows.length && !res.windows.some((v) => v.id === now.voices.windows)) {
        const best = res.windows.find((v) => v.lang === 'vi') ?? res.windows[0];
        set({ voices: { ...now.voices, windows: best.id } });
      }
    }).catch((err) => console.warn('voices:', err));
  }, [job]);

  useEffect(() => () => audioRef.current?.pause(), []);

  const listen = () => runJob({ kind: 'sample', title: tr('voiceSample') }, async () => {
    const windowsLang = voices?.windows.find((v) => v.id === voice)?.lang;
    const lang = engine === 'mms' ? voice : engine === 'windows' ? windowsLang : 'vi';
    const text = sample.trim().slice(0, 160) || SAMPLE[lang] || SAMPLE.en;
    const res = checked(await window.electron.ttsSample({ ...voiceOptions(), text }));
    audioRef.current?.pause();
    audioRef.current = new Audio(res.audio);
    await audioRef.current.play();
  }, addToast);

  const mms = voices?.mms.find((v) => v.lang === voice);
  return (
    <>
      <Segmented
        label={tr('voiceEngine')} idPrefix="voice" value={engine} onChange={(e) => setDubbing({ engine: e })} disabled={Boolean(job)}
        options={[{ value: 'mms', label: 'Offline' }, { value: 'windows', label: 'Windows' }, { value: 'openai', label: 'OpenAI' }]}
      />
      {engine === 'mms' && (
        <Field label={tr('voice')} hint={mms && !mms.downloaded ? tr('voiceMmsDownload') : tr('voiceMmsNote')}>
          <Select id="select-voice" value={voice} onChange={pick}
            options={(voices?.mms ?? [{ lang: voice }]).map((v) => ({ value: v.lang, label: tr(LANGS.find(([c]) => c === v.lang)?.[1]) }))} />
        </Field>
      )}
      {engine === 'windows' && (
        <Field label={tr('voice')} hint={voices && !voices.windows.some((v) => v.lang === 'vi') ? tr('voiceNoVietnamese') : ''}>
          <Select id="select-voice" value={voice} onChange={pick}
            options={voices?.windows.length ? voices.windows.map((v) => ({ value: v.id, label: `${v.name} · ${v.locale ?? v.lang}` })) : [{ value: '', label: tr('voiceNone') }]} />
        </Field>
      )}
      {engine === 'openai' && (
        <>
          <Field label={tr('voice')} hint={tr('voiceOpenaiNote')}>
            <Select id="select-voice" value={voice} onChange={pick} options={(voices?.openai ?? [voice]).map((v) => ({ value: v, label: v }))} />
          </Field>
          <Field label={tr('apiKey')}>
            <input type="password" className="input" id="input-voice-key" placeholder={tr('enterApiKey')} value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
          </Field>
        </>
      )}
      <Slider id="voice-speed" label={tr('voiceSpeed')} min={0.7} max={1.6} step={0.05} value={dubbing.speed} onChange={(speed) => setDubbing({ speed })} format={(v) => `${v.toFixed(2)}×`} />
      <div className="card-actions">
        <button type="button" className="btn btn-secondary" id="btn-voice-sample" onClick={listen} disabled={Boolean(job) || setupBusy || !voice}>
          <IconPlay size={12} /> {tr('voiceSample')}
        </button>
      </div>
    </>
  );
}
