import React from 'react';
import useStore from '../../store/subtitleStore';
import { t } from '../../locales';
import { DEFAULT_READING_SPEED } from '../../utils/readingSpeed';

// Reading-speed limits, remembered across restarts (store → utils/prefs). Values are applied on blur / Enter
// and clamped there, so typing "2" on the way to "25" never flags every line for a moment.
export default function ReadingSpeedSettings() {
  const readingSpeed = useStore((s) => s.readingSpeed);
  const setReadingSpeed = useStore((s) => s.setReadingSpeed);
  const language = useStore((s) => s.language);
  const tr = (k) => t(k, language);

  const field = (key, label, stepValue) => (
    <label className="cps-field">
      <span>{label}</span>
      <input
        type="number"
        className="studio-input-number"
        min={0}
        step={stepValue}
        defaultValue={readingSpeed[key]}
        key={`${key}:${readingSpeed[key]}`}
        onBlur={(e) => {
          setReadingSpeed({ [key]: e.target.value === '' ? DEFAULT_READING_SPEED[key] : Number(e.target.value) });
          // Clamped to the value already stored (-5 → 0): the key does not change, so show the stored value here
          e.target.value = String(useStore.getState().readingSpeed[key]);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      />
    </label>
  );

  return (
    <div className="cps-settings">
      <div className="cps-settings-title">{tr('cpsSettings')}</div>
      {field('warnCps', tr('cpsWarnLabel'), 1)}
      {field('maxCps', tr('cpsMaxLabel'), 1)}
      {field('minDuration', tr('cpsMinDurLabel'), 0.1)}
      <div className="cps-settings-foot">
        <span className="cps-hint">{tr('cpsRuleHint')}</span>
        <button type="button" className="find-text-btn" onClick={() => setReadingSpeed({ ...DEFAULT_READING_SPEED })}>
          {tr('cpsReset')}
        </button>
      </div>
    </div>
  );
}
