import React, { useRef, useState, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import useStore, {
  DEFAULT_BOX_WIDTH, BOX_WIDTH_MIN, BOX_WIDTH_MAX, TYPING, startDragGesture,
} from '../../store/subtitleStore';
import { t } from '../../locales';
import { describeReadingSpeed, formatCps } from '../../utils/readingSpeed';
import { parseClock } from '../../utils/clock';
import { clipRoom, boundStart, boundEnd } from '../common/clipBounds';
import { lineSpeed } from '../common/lineSpeed';
import { keepSpaceOnButton, releaseMouseFocus } from '../common/keys';
import FindReplaceBar from './FindReplaceBar';
import SubtitleList, { revealSubtitle, hasSourceLine } from './SubtitleList';
import ReadingSpeedSettings from './ReadingSpeedSettings';
import {
  IconSubtitles,
  IconStickers,
  IconFolder,
  IconTrash,
  IconCopy,
  IconSparkles,
  IconPlus,
  IconAlignTop,
  IconAlignCenter,
  IconAlignBottom,
  IconSearch,
  IconGauge,
  IconSliders,
} from '../Icons/StudioIcons';

// 62.5 → "01:02.50". The hours only show in a video that has them: the two times of a card share a narrow row
function formatTime(seconds, withHours) {
  const cs = Math.max(0, Math.round((seconds || 0) * 100)); // rounded first, or 59.999 would read "00:60.00"
  const pad = (n) => String(n).padStart(2, '0');
  const tail = `${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
  const minutes = Math.floor(cs / 6000);
  return withHours ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${tail}` : `${pad(minutes)}:${tail}`;
}
const HOUR = 3600;

// "Added {x}" with { x: '🔥' } → "Added 🔥"
const fill = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m) : text);

// Preset emoji library
const POPULAR_EMOJIS = [
  '🔥', '⭐', '❤️', '💡', '⚠️', '🎯', '👍', '🎉',
  '🚀', '💬', '💥', '👏', '🔔', '💯', '📌', '🎬',
  '😂', '😮', '👑', '✨', '⚡', '💎', '🏆', '📢',
  '👀', '👇', '👉', '✅', '❌', '❤️‍🔥', '🤩', '😎'
];

const POPULAR_BADGES = [
  'HOT 🔥', 'NEW ⭐', 'SALE 💥', 'SUBSCRIBE 🔔',
  'LIKE 👍', 'TIP 💡', 'WARNING ⚠️', 'KATH SUB 🎬'
];

export const AVAILABLE_FONTS = [
  { id: 'Montserrat', name: 'Montserrat', note: 'font_modern', family: 'Montserrat, sans-serif' },
  { id: 'Be Vietnam Pro', name: 'Be Vietnam Pro', note: 'font_tv', family: '"Be Vietnam Pro", sans-serif' },
  { id: 'Roboto', name: 'Roboto', note: 'font_standard', family: 'Roboto, sans-serif' },
  { id: 'Oswald', name: 'Oswald', note: 'font_tall', family: 'Oswald, sans-serif' },
  { id: 'Playfair Display', name: 'Playfair', note: 'font_serif', family: '"Playfair Display", serif' },
  { id: 'Arial', name: 'Arial', note: 'font_basic', family: 'Arial, sans-serif' },
  { id: 'Impact', name: 'Impact', note: 'font_meme', family: 'Impact, sans-serif' },
  { id: 'Segoe UI', name: 'Segoe UI (Windows)', family: '"Segoe UI", sans-serif' },
  { id: 'Trebuchet MS', name: 'Trebuchet MS', family: '"Trebuchet MS", sans-serif' },
  { id: 'Tahoma', name: 'Tahoma', family: 'Tahoma, sans-serif' },
];

// Takes from the store only what it draws, and never the playback position: that changes on every frame, and drawing the
// whole list each time is what made playing a video with many lines stutter. Handlers read it when they run.
function SubtitlePanel({ addToast }) {
  const {
    subtitles, selectedId, language, videoDuration,
    overlays, selectedOverlayId, selectOverlay, updateOverlay, deleteOverlay,
    activeRightTab, setActiveRightTab,
    selectedTrackType,
    readingSpeed,
  } = useStore(useShallow((s) => ({
    subtitles: s.subtitles, selectedId: s.selectedId, language: s.language, videoDuration: s.videoDuration,
    overlays: s.overlays, selectedOverlayId: s.selectedOverlayId, selectOverlay: s.selectOverlay, updateOverlay: s.updateOverlay, deleteOverlay: s.deleteOverlay,
    activeRightTab: s.activeRightTab, setActiveRightTab: s.setActiveRightTab,
    selectedTrackType: s.selectedTrackType,
    readingSpeed: s.readingSpeed,
  })));

  const fileInputRef = useRef(null);
  const tr = (k, vars) => fill(t(k, language), vars);
  const withHours = videoDuration >= HOUR;

  // ── Find & replace (Ctrl+F / Ctrl+H) ──────────────────────────────────────
  const [find, setFind] = useState({ open: false, replace: false, focusTick: 0 });
  const [findOpts, setFindOpts] = useState({
    query: '', replacement: '', matchCase: false, wholeWord: false, inText: true, inSource: false,
  });
  const [findMatchList, setFindMatchList] = useState([]);
  const findHits = useMemo(() => new Set(find.open ? findMatchList.map((m) => m.id) : []), [find.open, findMatchList]);
  const closeFind = useCallback(() => setFind((f) => ({ ...f, open: false })), []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.code !== 'KeyF' && e.code !== 'KeyH') return; // by key position: works with any keyboard layout
      // A dialog is open: the shortcut belongs to it, not to the panel behind
      if (useStore.getState().unsavedPrompt || document.querySelector('[aria-modal="true"], .modal-overlay')) return;
      e.preventDefault();
      // Text selected in a subtitle box (one line) becomes the search
      const el = document.activeElement;
      let picked = '';
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && !el.closest('.find-bar')) {
        try {
          picked = el.value.slice(el.selectionStart, el.selectionEnd);
        } catch (_) { /* inputs without a selection API */ }
      }
      if (picked && !picked.includes('\n') && picked.length <= 200) setFindOpts((o) => ({ ...o, query: picked }));
      useStore.getState().setActiveRightTab('subtitles');
      setFind((f) => ({ open: true, replace: e.code === 'KeyH' || (f.open && f.replace), focusTick: f.focusTick + 1 }));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ── Reading speed ─────────────────────────────────────────────────────────
  const [showCpsSettings, setShowCpsSettings] = useState(false);
  const flaggedIds = useMemo(() => subtitles.filter((s) => lineSpeed(s, readingSpeed).flagged).map((s) => s.id), [subtitles, readingSpeed]);

  // Next flagged line after the selected one, wrapping round to the first
  const goToNextWarning = () => {
    if (!flaggedIds.length) return;
    const selIdx = subtitles.findIndex((s) => s.id === selectedId);
    const next = subtitles.find((s, i) => i > selIdx && lineSpeed(s, readingSpeed).flagged);
    revealSubtitle(next?.id ?? flaggedIds[0]);
  };

  // Heights the user dragged the text boxes to, for cards that leave the page and come back
  const [textHeights] = useState(() => new Map());

  const addSticker = (sticker) => {
    const { addOverlayAtTime, currentTime } = useStore.getState();
    addOverlayAtTime(currentTime, videoDuration, sticker);
  };

  // Handle image sticker upload
  const handleImageUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      addToast(tr('pictureOnly'), 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target.result;
      addSticker({
        type: 'image',
        content: dataUrl,
        label: file.name.slice(0, 15),
        scale: 1.5,
      });
      addToast(tr('pictureAdded'), 'success');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div className="subtitle-panel" id="subtitle-panel" onKeyDown={keepSpaceOnButton} onClickCapture={releaseMouseFocus}>
      {/* ── Tabs Header ──────────────────────────────────────────────────────── */}
      <div className="panel-tab-nav">
        <button
          className={`panel-tab-btn ${activeRightTab === 'subtitles' ? 'active' : ''}`}
          onClick={() => setActiveRightTab('subtitles')}
        >
          <IconSubtitles size={15} />
          <span>{tr('tabSubtitles', { n: subtitles.length })}</span>
        </button>
        <button
          className={`panel-tab-btn ${activeRightTab === 'overlays' ? 'active' : ''}`}
          onClick={() => setActiveRightTab('overlays')}
        >
          <IconStickers size={15} />
          <span>{tr('tabStickers', { n: overlays.length })}</span>
        </button>
      </div>

      {/* ── Tab Content: Subtitles ───────────────────────────────────────────── */}
      {activeRightTab === 'subtitles' && (
        <>
          <div className="panel-tools">
            <button
              type="button"
              className={`panel-tool-btn${find.open ? ' active' : ''}`}
              onClick={() => setFind((f) => (f.open ? { ...f, open: false } : { ...f, open: true, focusTick: f.focusTick + 1 }))}
              title={tr('findOpen')}
            >
              <IconSearch size={13} />
            </button>
            <button
              type="button"
              className={`panel-tool-btn cps-summary${flaggedIds.length ? ' has-warnings' : ''}`}
              onClick={goToNextWarning}
              disabled={!flaggedIds.length}
              title={flaggedIds.length ? tr('cpsWarnCount').replace('{n}', String(flaggedIds.length)) : tr('cpsNoWarnings')}
            >
              <IconGauge size={13} />
              <span>{flaggedIds.length}</span>
            </button>
            <button
              type="button"
              className={`panel-tool-btn${showCpsSettings ? ' active' : ''}`}
              onClick={() => setShowCpsSettings((v) => !v)}
              title={tr('cpsSettings')}
              aria-expanded={showCpsSettings}
            >
              <IconSliders size={13} />
            </button>
          </div>
          {showCpsSettings && <ReadingSpeedSettings />}
          {find.open && (
            <FindReplaceBar
              opts={findOpts}
              setOpts={setFindOpts}
              showReplace={find.replace}
              onToggleReplace={() => setFind((f) => ({ ...f, replace: !f.replace, focusTick: f.replace ? f.focusTick : f.focusTick + 1 }))}
              focusTick={find.focusTick}
              onClose={closeFind}
              addToast={addToast}
              onMatchesChange={setFindMatchList}
            />
          )}
          <SubtitleList
            subtitles={subtitles}
            openId={selectedTrackType === 'subtitle' ? selectedId : null}
            renderCard={(sub, idx) => (
              <SubtitleItem
                key={sub.id}
                sub={sub}
                index={idx}
                total={subtitles.length}
                isSelected={sub.id === selectedId && selectedTrackType === 'subtitle'}
                language={language}
                withHours={withHours}
                readingSpeed={readingSpeed}
                findHit={findHits.has(sub.id)}
                textHeights={textHeights}
                addToast={addToast}
              />
            )}
          >
            <div className="panel-empty">
              <IconSubtitles size={32} color="var(--text-muted)" />
              <h3>{tr('noSubtitles')}</h3>
              <p>{tr('noSubtitlesHint')}</p>
            </div>
          </SubtitleList>

          <div className="panel-footer">
            <AddButton language={language} videoDuration={videoDuration} withHours={withHours} />
          </div>
        </>
      )}

      {/* ── Tab Content: Overlays & Stickers ─────────────────────────────────── */}
      {activeRightTab === 'overlays' && (
        <div className="overlay-panel-content">
          {/* Quick Add Presets */}
          <div className="overlay-section">
            <h4 className="overlay-sec-title">{tr('quickIcons')}</h4>
            <div className="emoji-grid">
              {POPULAR_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  className="emoji-picker-btn"
                  onClick={() => {
                    addSticker({
                      type: 'emoji',
                      content: emoji,
                      label: emoji,
                      scale: 1.2,
                    });
                    addToast(tr('stickerAdded', { x: emoji }), 'info');
                  }}
                  title={tr('addToVideo', { x: emoji })}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          {/* Badges / Callouts */}
          <div className="overlay-section">
            <h4 className="overlay-sec-title">{tr('labelPresets')}</h4>
            <div className="badge-grid">
              {POPULAR_BADGES.map((badge) => (
                <button
                  key={badge}
                  className="badge-picker-btn"
                  onClick={() => {
                    addSticker({
                      type: 'badge',
                      content: badge,
                      label: badge,
                      scale: 1.2,
                    });
                    addToast(tr('labelAdded', { x: badge }), 'info');
                  }}
                >
                  {badge}
                </button>
              ))}
            </div>
          </div>

          {/* Upload Custom Image / Sticker */}
          <div className="overlay-section">
            <h4 className="overlay-sec-title">{tr('ownPicture')}</h4>
            <input
              type="file"
              ref={fileInputRef}
              style={{ display: 'none' }}
              accept="image/*"
              onChange={handleImageUpload}
            />
            <button
              className="btn btn-secondary w-full"
              onClick={() => fileInputRef.current?.click()}
              style={{ width: '100%', justifyContent: 'center' }}
            >
              <IconFolder size={14} /> {tr('pickPicture')}
            </button>
          </div>

          {/* Selected Overlay Inspector */}
          {selectedOverlayId && (
            <OverlayInspector
              overlay={overlays.find((o) => o.id === selectedOverlayId)}
              tr={tr}
              onUpdate={(patch, opts) => updateOverlay(selectedOverlayId, patch, opts)}
              onDelete={() => deleteOverlay(selectedOverlayId)}
            />
          )}

          {/* Overlays List */}
          <div className="overlay-section">
            <h4 className="overlay-sec-title">{tr('stickerList', { n: overlays.length })}</h4>
            <div className="overlay-list-mini">
              {overlays.map((ov, idx) => (
                <div
                  key={ov.id}
                  className={`overlay-item-row ${ov.id === selectedOverlayId ? 'selected' : ''}`}
                  onClick={() => selectOverlay(ov.id)}
                >
                  <span className="ov-item-icon">
                    {ov.type === 'image' ? '🖼️' : ov.content}
                  </span>
                  <span className="ov-item-name">{ov.label || tr('stickerDefault', { n: idx + 1 })}</span>
                  <span className="ov-item-times">
                    {formatTime(ov.startTime, withHours)} - {formatTime(ov.endTime, withHours)}
                  </span>
                  <button
                    className="ov-item-del"
                    title={tr('stickerDelete')}
                    aria-label={tr('stickerDelete')}
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteOverlay(ov.id);
                    }}
                  >
                    <IconTrash size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default React.memo(SubtitlePanel);

// The one part of the panel that follows the playback position
function AddButton({ language, videoDuration, withHours }) {
  const currentTime = useStore((s) => s.currentTime);
  return (
    <button
      className="studio-btn studio-btn-primary w-full"
      id="panel-add-btn"
      onClick={() => useStore.getState().addSubtitleAtTime(currentTime, videoDuration)}
      disabled={!videoDuration}
      title={t('addSubtitleHint', language)}
      style={{ width: '100%' }}
    >
      <IconPlus size={14} /> {t('addSubtitle', language)} ({formatTime(currentTime, withHours)})
    </button>
  );
}

// ─── Color Helper ────────────────────────────────────────────────────────────
function toHexColor(colorStr, defaultHex = '#000000') {
  if (!colorStr) return defaultHex;
  const str = String(colorStr).trim();
  if (/^#[0-9A-Fa-f]{6}$/.test(str)) return str;
  if (/^#[0-9A-Fa-f]{3}$/.test(str)) {
    return `#${str[1]}${str[1]}${str[2]}${str[2]}${str[3]}${str[3]}`;
  }
  const m = str.match(/rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) {
    const r = Math.min(255, parseInt(m[1], 10)).toString(16).padStart(2, '0');
    const g = Math.min(255, parseInt(m[2], 10)).toString(16).padStart(2, '0');
    const b = Math.min(255, parseInt(m[3], 10)).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  }
  return defaultHex;
}

// ─── Single Subtitle Item Component (Studio 7 Sections) ──────────────────────

// Memoised, and given nothing that changes while the video plays or another line is edited
const SubtitleItem = React.memo(function SubtitleItem({
  sub, index, total, isSelected, language, withHours, readingSpeed, findHit, textHeights, addToast,
}) {
  const textRef = useRef(null);
  const tr = (k, vars) => fill(t(k, language), vars);
  const {
    selectSubtitle, deselectSubtitle, updateSubtitle, deleteSubtitle, setCurrentTime,
    copyStyleFromPreviousSubtitle, applyStyleToAllSubtitles,
  } = useStore.getState(); // actions never change
  const onUpdate = (patch, opts) => updateSubtitle(sub.id, patch, opts);

  const speed = lineSpeed(sub, readingSpeed);
  const showSource = hasSourceLine(sub);

  useLayoutEffect(() => {
    const box = textRef.current;
    if (textHeights.has(sub.id)) box.style.height = textHeights.get(sub.id);
    return () => { if (box.style.height) textHeights.set(sub.id, box.style.height); };
  }, [sub.id, textHeights]);

  const handleCopyFromPrev = () => {
    const ok = copyStyleFromPreviousSubtitle(sub.id);
    addToast?.(tr(ok ? 'styleCopied' : 'styleCopyFirst'), ok ? 'success' : 'info');
  };

  const handleApplyToAll = () => {
    if (applyStyleToAllSubtitles(sub.id)) addToast?.(tr('styleApplied', { n: useStore.getState().subtitles.length }), 'success');
  };

  // A time typed in the card obeys the same limits as the clip dragged on the timeline. What cannot be read, and a field
  // that was only visited, change nothing; the field always ends up showing the time the line has.
  const handleTimeBlur = (field, input) => {
    const shown = formatTime(sub[field], withHours);
    const typed = parseClock(input.value);
    if (typed != null && formatTime(typed, withHours) !== shown) {
      const { subtitles, videoDuration } = useStore.getState();
      const orig = { start: sub.startTime, end: sub.endTime };
      const room = clipRoom(subtitles, sub.id, orig, videoDuration || Infinity);
      onUpdate({ [field]: (field === 'startTime' ? boundStart : boundEnd)(Math.round(typed * 1000) / 1000, room, orig) });
    }
    const now = useStore.getState().subtitles.find((s) => s.id === sub.id);
    if (now) input.value = formatTime(now[field], withHours);
  };

  const handleSeekToSub = () => {
    selectSubtitle(sub.id);
    setCurrentTime(sub.startTime);
    const vid = document.getElementById('main-video');
    if (vid) vid.currentTime = sub.startTime;
  };

  // Quick Style Presets
  const applyPreset = (presetName) => {
    if (presetName === 'capcut-yellow') {
      onUpdate({
        fontFamily: 'Montserrat',
        color: '#ffe600',
        hasBox: false,
        backgroundColor: '#000000',
        bold: true,
        fontSize: 28,
        outlineColor: '#000000',
      });
    } else if (presetName === 'neon-cyan') {
      onUpdate({
        fontFamily: 'Oswald',
        color: '#00ffff',
        hasBox: false,
        backgroundColor: '#0a1428',
        bold: true,
        fontSize: 26,
        outlineColor: '#0055ff',
      });
    } else if (presetName === 'classic-box') {
      onUpdate({
        fontFamily: 'Roboto',
        color: '#ffffff',
        hasBox: true,
        backgroundColor: '#000000',
        bold: false,
        fontSize: 24,
        outlineColor: '#000000',
      });
    } else if (presetName === 'red-alert') {
      onUpdate({
        fontFamily: 'Impact',
        color: '#ffffff',
        hasBox: true,
        backgroundColor: '#e50914',
        bold: true,
        fontSize: 28,
        outlineColor: '#330000',
      });
    }
  };

  return (
    <div
      className={`studio-sub-card ${isSelected ? 'selected' : ''}${findHit ? ' find-hit' : ''}`}
      id={`sub-item-${sub.id}`}
      role="listitem"
      // Only the cards near the screen exist (SubtitleList.jsx)
      aria-setsize={total}
      aria-posinset={index + 1}
      // A second click on the open card collapses it (the text box, inspector and timecodes stop the click)
      onClick={() => {
        if (isSelected) return deselectSubtitle();
        handleSeekToSub();
      }}
    >
      {/* ── CARD HEADER: INDEX & TIMECODE INPUTS ── */}
      <div className="sub-card-header">
        <span
          className="sub-index-badge"
          onClick={(e) => {
            e.stopPropagation();
            handleSeekToSub();
          }}
          title={tr('subSeek')}
        >
          #{String(index + 1).padStart(2, '0')}
        </span>

        <div className={`sub-timecode-inputs${withHours ? ' with-hours' : ''}`} onClick={(e) => e.stopPropagation()}>
          <input
            className="sub-timecode-input"
            defaultValue={formatTime(sub.startTime, withHours)}
            key={`s${sub.id}${sub.startTime}${withHours}`}
            onBlur={(e) => handleTimeBlur('startTime', e.target)}
            title={tr('subStart')}
            aria-label={tr('subStart')}
          />
          <span className="time-arrow">→</span>
          <input
            className="sub-timecode-input"
            defaultValue={formatTime(sub.endTime, withHours)}
            key={`e${sub.id}${sub.endTime}${withHours}`}
            onBlur={(e) => handleTimeBlur('endTime', e.target)}
            title={tr('subEnd')}
            aria-label={tr('subEnd')}
          />
        </div>

        <span
          className={`sub-cps-badge cps-${speed.level === 'fast' ? 'fast' : speed.level === 'warn' || speed.short ? 'warn' : 'ok'}`}
          title={describeReadingSpeed(speed, readingSpeed, tr)}
        >
          {speed.short && speed.level === 'ok' ? `${speed.duration.toFixed(1)}s` : <>{speed.level === 'ok' ? Math.round(speed.cps) : formatCps(speed.cps)}<i> cps</i></>}
        </span>

        <button
          className="btn-icon-danger"
          onClick={(e) => {
            e.stopPropagation();
            deleteSubtitle(sub.id);
          }}
          title={tr('subDelete')}
          aria-label={tr('subDelete')}
        >
          <IconTrash size={13} />
        </button>
      </div>

      {/* ── CÂU GỐC (CHƯA DỊCH) — chỉ đọc; bilingual already shows it in the text ── */}
      {showSource && (
        <div className="sub-source-text" title={tr('subSourceHint')} onClick={(e) => e.stopPropagation()}>
          <span className="sub-source-label">{tr('subSource')}</span>
          <span className="sub-source-body">{sub.sourceText.trim()}</span>
        </div>
      )}

      {/* ── SECTION 1: LỜI THOẠI (TEXTAREA) ── */}
      <textarea
        ref={textRef}
        className="studio-textarea"
        value={sub.text}
        onChange={(e) => onUpdate({ text: e.target.value }, TYPING)}
        placeholder={tr('subPlaceholder')}
        aria-label={tr('text')}
        rows={2}
        onClick={(e) => e.stopPropagation()}
      />

      {/* ── SECTIONS 2..7 INSPECTOR (HIỂN THỊ KHI ĐƯỢC CHỌN) ── */}
      {isSelected && (
        <div className="studio-inspector-sections" onClick={(e) => e.stopPropagation()}>
          
          {/* SECTION 2: PHONG CÁCH MẪU NHANH (PRESETS) */}
          <div className="insp-section">
            <span className="insp-section-title">{tr('presets')}</span>
            <div className="preset-grid">
              <button type="button" className="preset-chip" onClick={() => applyPreset('capcut-yellow')}>
                <span className="preset-dot preset-dot-yellow" />
                <span>{tr('presetYellow')}</span>
              </button>
              <button type="button" className="preset-chip" onClick={() => applyPreset('neon-cyan')}>
                <span className="preset-dot preset-dot-cyan" />
                <span>{tr('presetCyan')}</span>
              </button>
              <button type="button" className="preset-chip" onClick={() => applyPreset('classic-box')}>
                <span className="preset-dot preset-dot-box" />
                <span>{tr('presetBox')}</span>
              </button>
              <button type="button" className="preset-chip" onClick={() => applyPreset('red-alert')}>
                <span className="preset-dot preset-dot-red" />
                <span>{tr('presetRed')}</span>
              </button>
            </div>
          </div>

          {/* SECTION 3: PHÔNG CHỮ & ĐỊNH DẠNG */}
          <div className="insp-section">
            <span className="insp-section-title">{tr('fontSection')}</span>
            
            {/* Font selector full width */}
            <select
              className="studio-select"
              value={sub.fontFamily || 'Montserrat'}
              onChange={(e) => onUpdate({ fontFamily: e.target.value })}
              title={tr('fontPick')}
            >
              {AVAILABLE_FONTS.map((f) => (
                <option key={f.id} value={f.id} style={{ fontFamily: f.family }}>
                  {f.note ? `${f.name} (${tr(f.note)})` : f.name}
                </option>
              ))}
            </select>

            {/* Font size + Bold / Italic */}
            <div className="style-controls-row">
              <input
                type="number"
                className="studio-input-number"
                value={sub.fontSize || 24}
                min={12}
                max={96}
                onChange={(e) => onUpdate({ fontSize: parseInt(e.target.value) || 24 }, TYPING)}
                title={tr('fontSizePx')}
              />
              <div className="segmented-btn-group" style={{ flex: 1 }}>
                <button
                  type="button"
                  className={`seg-btn ${sub.bold ? 'active' : ''}`}
                  onClick={() => onUpdate({ bold: !sub.bold })}
                  title={tr('boldHint')}
                  style={{ flex: 1 }}
                >
                  <b>B</b>
                </button>
                <button
                  type="button"
                  className={`seg-btn ${sub.italic ? 'active' : ''}`}
                  onClick={() => onUpdate({ italic: !sub.italic })}
                  title={tr('italicHint')}
                  style={{ flex: 1 }}
                >
                  <i>I</i>
                </button>
              </div>
            </div>

            {/* How wide a line may run before it wraps (also the handles on the video) */}
            <div className="insp-row" title={tr('boxWidthHint')}>
              <label>{tr('boxWidth')}</label>
              <input
                type="range"
                min={BOX_WIDTH_MIN}
                max={BOX_WIDTH_MAX}
                step="1"
                value={sub.boxWidth ?? DEFAULT_BOX_WIDTH}
                // Dragging the thumb = one undo step; arrow keys on it coalesce like typing
                onMouseDown={startDragGesture}
                onChange={(e) => onUpdate({ boxWidth: parseInt(e.target.value, 10) }, TYPING)}
              />
              <span>{sub.boxWidth ?? DEFAULT_BOX_WIDTH}%</span>
            </div>
          </div>

          {/* SECTION 4: MÀU SẮC & NÉT VIỀN */}
          <div className="insp-section">
            <span className="insp-section-title">{tr('colorSection')}</span>
            <div className="colors-grid-row">
              {/* Text color */}
              <label className="color-swatch-box" title={tr('colorTextHint')}>
                <input
                  type="color"
                  className="swatch-input"
                  value={toHexColor(sub.color, '#ffffff')}
                  onChange={(e) => onUpdate({ color: e.target.value })}
                />
                <div className="swatch-label-wrap">
                  <span className="swatch-type-lbl">{tr('colorText')}</span>
                  <span className="swatch-hex-val">{sub.color || '#FFFFFF'}</span>
                </div>
              </label>

              {/* Outline color */}
              <label className="color-swatch-box" title={tr('colorOutlineHint')}>
                <input
                  type="color"
                  className="swatch-input"
                  value={toHexColor(sub.outlineColor, '#000000')}
                  onChange={(e) => onUpdate({ outlineColor: e.target.value })}
                />
                <div className="swatch-label-wrap">
                  <span className="swatch-type-lbl">{tr('colorOutline')}</span>
                  <span className="swatch-hex-val">{sub.outlineColor || '#000000'}</span>
                </div>
              </label>
            </div>
          </div>

          {/* SECTION 5: KHUNG NỀN (BACKGROUND TOGGLE & COLOR) */}
          <div className="insp-section">
            <div className="switch-row">
              <span className="insp-section-title" style={{ border: 'none', padding: 0 }}>{tr('boxSection')}</span>
              <label className="studio-switch" title={tr(sub.hasBox ? 'boxTurnOff' : 'boxTurnOn')}>
                <input
                  type="checkbox"
                  checked={Boolean(sub.hasBox)}
                  onChange={(e) => onUpdate({ hasBox: e.target.checked })}
                />
                <span className="switch-slider" />
              </label>
            </div>

            {sub.hasBox && (
              <label className="color-swatch-box" title={tr('colorBoxHint')}>
                <input
                  type="color"
                  className="swatch-input"
                  value={toHexColor(sub.backgroundColor, '#000000')}
                  onChange={(e) => onUpdate({ backgroundColor: e.target.value })}
                />
                <div className="swatch-label-wrap">
                  <span className="swatch-type-lbl">{tr('colorBox')}</span>
                  <span className="swatch-hex-val">{sub.backgroundColor || '#000000'}</span>
                </div>
              </label>
            )}
          </div>

          {/* SECTION 6: VỊ TRÍ & CĂN CHỈNH */}
          <div className="insp-section">
            <div className="insp-section-title">
              <span>{tr('positionSection')}</span>
              <span className="coords-readout">X:{Math.round(sub.x)}% Y:{Math.round(sub.y)}%</span>
            </div>
            <div className="quick-align-row">
              <button
                type="button"
                className={`align-pill-btn ${sub.y <= 25 ? 'active' : ''}`}
                onClick={() => onUpdate({ x: 50, y: 15 })}
                title={tr('posTopHint')}
              >
                <IconAlignTop size={12} /> {tr('posTop')}
              </button>
              <button
                type="button"
                className={`align-pill-btn ${sub.y > 25 && sub.y < 70 ? 'active' : ''}`}
                onClick={() => onUpdate({ x: 50, y: 50 })}
                title={tr('posMiddleHint')}
              >
                <IconAlignCenter size={12} /> {tr('posMiddle')}
              </button>
              <button
                type="button"
                className={`align-pill-btn ${sub.y >= 70 ? 'active' : ''}`}
                onClick={() => onUpdate({ x: 50, y: 84 })}
                title={tr('posBottomHint')}
              >
                <IconAlignBottom size={12} /> {tr('posBottom')}
              </button>
            </div>
          </div>

          {/* SECTION 7: THAO TÁC ĐỒNG BỘ */}
          <div className="insp-section">
            <div className="sync-buttons-row">
              <button
                type="button"
                className="studio-btn-sync"
                onClick={handleCopyFromPrev}
                title={tr('copyPrevHint')}
              >
                <IconCopy size={13} />
                <span>{tr('copyPrev')}</span>
              </button>
              <button
                type="button"
                className="studio-btn-sync studio-btn-sync-all"
                onClick={handleApplyToAll}
                title={tr('applyAllHint')}
              >
                <IconSparkles size={13} />
                <span>{tr('applyAll')}</span>
              </button>
            </div>
          </div>

        </div>
      )}
    </div>
  );
});

// ─── Selected Overlay Inspector ──────────────────────────────────────────────

function OverlayInspector({ overlay, tr, onUpdate, onDelete }) {
  if (!overlay) return null;

  return (
    <div className="overlay-inspector-box">
      <div className="insp-header">
        <span className="insp-title">{tr('stickerEdit', { name: overlay.label || 'Icon' })}</span>
        <button className="insp-del-btn" onClick={onDelete} title={tr('stickerDelete')} aria-label={tr('stickerDelete')}>
          <IconTrash size={14} />
        </button>
      </div>

      {/* Scale Slider */}
      <div className="insp-row">
        <label>{tr('stickerSize')}</label>
        <input
          type="range"
          min="0.5"
          max="3.5"
          step="0.1"
          value={overlay.scale || 1.2}
          onMouseDown={startDragGesture}
          onChange={(e) => onUpdate({ scale: parseFloat(e.target.value) }, TYPING)}
        />
        <span>{(overlay.scale || 1.2).toFixed(1)}x</span>
      </div>

      {/* Opacity Slider */}
      <div className="insp-row">
        <label>{tr('stickerOpacity')}</label>
        <input
          type="range"
          min="0.1"
          max="1.0"
          step="0.05"
          value={overlay.opacity ?? 1}
          onMouseDown={startDragGesture}
          onChange={(e) => onUpdate({ opacity: parseFloat(e.target.value) }, TYPING)}
        />
        <span>{Math.round((overlay.opacity ?? 1) * 100)}%</span>
      </div>

      {/* Quick Align Positions */}
      <div className="insp-align-row">
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{tr('stickerAlign')}</span>
        <button className="align-btn" onClick={() => onUpdate({ x: 15, y: 15 })}>{tr('alignTopLeft')}</button>
        <button className="align-btn" onClick={() => onUpdate({ x: 85, y: 15 })}>{tr('alignTopRight')}</button>
        <button className="align-btn" onClick={() => onUpdate({ x: 50, y: 50 })}>{tr('alignCentre')}</button>
        <button className="align-btn" onClick={() => onUpdate({ x: 50, y: 80 })}>{tr('alignLow')}</button>
      </div>
    </div>
  );
}
