import React, { useRef, useEffect, useCallback, useState } from 'react';
import useStore, { activeItem, DEFAULT_EXPORT } from '../../store/subtitleStore';
import { t } from '../../locales';
import SubtitleOverlay from '../SubtitleOverlay/SubtitleOverlay';
import CropBox from './CropBox';
import { DEFAULT_PICTURE, pictureSize, pictureStyles } from '../../utils/picture';
import { loadPref, savePref } from '../../utils/prefs';
import { mediaUrl } from '../common/ui';
import { isControl, takesSpace } from '../common/keys';
import {
  IconPlay, IconPause, IconBack5, IconForward5, IconVolume, IconMuted, IconFullscreen,
} from '../Icons/StudioIcons';

// Speeds offered in the player; [ and ] step through them
const PLAYBACK_RATES = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const RATIO_VALUES = { '16:9': 16 / 9, '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1 };
const DUB_DRIFT_S = 0.12; // the dub is moved back in step with the picture beyond this

function formatTime(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h > 0
    ? `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`
    : `${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
}

// The picture as it will be exported: a frame of the chosen ratio with the edited video fitted into it, the
// subtitles and stickers at export proportions, and the dub played along at the chosen volumes.
export default function VideoPlayer() {
  const videoRef = useRef(null);
  const dubRef = useRef(null);
  const stageRef = useRef(null);
  const playerRef = useRef(null);
  const {
    videoUrl, videoName, videoDuration: dur, currentTime, isPlaying, language, picture, cropping,
    setVideoDuration, setCurrentTime, setIsPlaying,
  } = useStore();
  const item = useStore(activeItem);
  const config = item?.config ?? DEFAULT_EXPORT;
  const dubUrl = item?.dub ? mediaUrl(item.dub.path) : null;
  const tr = (k) => t(k, language);

  const [volume, setVolume] = useState(() => loadPref('volume', 1));
  const [isMuted, setIsMuted] = useState(() => loadPref('muted', false));

  // Remember the user's volume and apply it to every video they open, mixed the way the export will be
  useEffect(() => {
    savePref('volume', volume);
    savePref('muted', isMuted);
    const vid = videoRef.current;
    if (vid) {
      vid.volume = Math.min(1, volume * (config.origVolume / 100));
      vid.muted = isMuted;
    }
    const dub = dubRef.current;
    if (dub) {
      dub.volume = Math.min(1, volume * (config.dubVolume / 100));
      dub.muted = isMuted;
    }
  }, [volume, isMuted, videoUrl, dubUrl, config.origVolume, config.dubVolume]);

  // Viewing speed (slow motion helps timing fast lines), remembered like the volume, on top of the video's own speed
  const [rate, setRate] = useState(() => loadPref('playbackRate', 1));
  useEffect(() => {
    savePref('playbackRate', rate);
    for (const el of [videoRef.current, dubRef.current]) {
      if (!el) continue;
      const both = Math.max(0.0625, rate * picture.speed); // the slowest Chromium accepts
      el.defaultPlaybackRate = both; // a newly loaded video starts at this speed
      el.playbackRate = both;
    }
  }, [rate, picture.speed, videoUrl, dubUrl]);
  const rateRef = useRef(rate);
  rateRef.current = rate;

  // ── Frame: the export's shape, as large as the stage allows ──────────────────
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [source, setSource] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const obs = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  // While the crop frame is out, the whole picture shows as it is in the file
  const edits = cropping ? DEFAULT_PICTURE : picture;
  const size = pictureSize(source, edits);
  const ratio = (!cropping && RATIO_VALUES[config.ratio]) || (size.h ? size.w / size.h : 0);
  const frame = ratio && stage.w && stage.h
    ? { w: Math.min(stage.w, stage.h * ratio), h: Math.min(stage.h, stage.w / ratio) }
    : { w: 0, h: 0 };
  const css = pictureStyles(source, edits, frame, cropping ? 'contain' : config.fit);

  // ── Sync video source ────────────────────────────────────────────────────────
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !videoUrl) return;
    vid.src = videoUrl;
    vid.load();
  }, [videoUrl]);

  // ── A video this player cannot show (AVI, WMV…) ──────────────────────────────
  // ffmpeg can read most of them: its length and size stand in, so the lines can be timed and placed over a black frame
  const docGeneration = useStore((s) => s.docGeneration);
  const [failedUrl, setFailedUrl] = useState(null);
  const failed = Boolean(videoUrl) && failedUrl === videoUrl;
  const info = item?.info;
  useEffect(() => {
    if (!failed || !info?.success) return;
    setVideoDuration(info.duration);
    setSource({ w: info.width, h: info.height });
  }, [failed, info, docGeneration, setVideoDuration]);

  // Leaving the editor page: nothing plays any more
  useEffect(() => () => useStore.getState().setIsPlaying(false), []);

  // ── Dub: plays, stops and seeks with the picture ─────────────────────────────
  const syncDub = useCallback(() => {
    const vid = videoRef.current;
    const dub = dubRef.current;
    if (!vid || !dub?.src) return;
    const past = Number.isFinite(dub.duration) && vid.currentTime >= dub.duration;
    if (Math.abs(dub.currentTime - vid.currentTime) > DUB_DRIFT_S && !past) dub.currentTime = vid.currentTime;
    const play = !vid.paused && !vid.seeking && !past;
    if (play && dub.paused) dub.play().catch(() => {});
    else if (!play && !dub.paused) dub.pause();
  }, []);
  useEffect(() => { if (dubUrl) syncDub(); }, [dubUrl, syncDub]);

  // ── Sync external time changes when paused (from timeline/subtitle clicks) ───
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || isPlaying || !vid.paused) return;
    if (Math.abs(vid.currentTime - currentTime) > 0.05) {
      try {
        vid.currentTime = currentTime;
      } catch (_) {}
    }
  }, [currentTime, isPlaying]);

  // ── High FPS (60fps) smooth playhead sync loop via rAF ─────────────────────────
  useEffect(() => {
    let animId;
    const syncLoop = () => {
      const vid = videoRef.current;
      if (vid && !vid.paused && !vid.ended) {
        setCurrentTime(vid.currentTime);
        syncDub();
        animId = requestAnimationFrame(syncLoop);
      }
    };

    if (isPlaying) {
      animId = requestAnimationFrame(syncLoop);
    }

    return () => {
      if (animId) cancelAnimationFrame(animId);
    };
  }, [isPlaying, setCurrentTime, syncDub]);

  // ── Video events ─────────────────────────────────────────────────────────────
  const handleTimeUpdate = useCallback(() => {
    const vid = videoRef.current;
    // CHỈ đồng bộ thời gian từ video vào store khi video ĐANG PHÁT THẬT SỰ
    // Khi video đang tạm dừng (paused) hoặc đang seeking, tuyệt đối không can thiệp đè lên store!
    if (!vid || vid.seeking || vid.paused) return;
    setCurrentTime(vid.currentTime);
  }, [setCurrentTime]);

  const handleLoadedMetadata = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (Number.isFinite(vid.duration) && vid.duration > 0) setVideoDuration(vid.duration);
    if (vid.videoWidth) setSource({ w: vid.videoWidth, h: vid.videoHeight });
    else setFailedUrl(useStore.getState().videoUrl); // plays the sound, has no decoder for the picture
    // A queue item opened again: back to where the user left it
    const at = useStore.getState().currentTime;
    if (vid.paused && Math.abs(vid.currentTime - at) > 0.05) vid.currentTime = at;
  }, [setVideoDuration]);

  // loadDocument resets the duration to 0 every time a document is loaded. Opening the SAME video again
  // ("Không lưu", restoring a project of the open video) keeps the same src, so the element fires no new
  // loadedmetadata / canplay and the timeline would wait forever: take the duration the element already has.
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || vid.readyState < 1) return; // still loading: loadedmetadata will come
    handleLoadedMetadata();
  }, [docGeneration, handleLoadedMetadata]);

  const handleError = useCallback((e) => {
    console.error('[Video Error]:', videoRef.current?.error, e);
    setFailedUrl(useStore.getState().videoUrl);
  }, []);

  const handleStop = () => {
    setIsPlaying(false);
    if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
    syncDub();
  };

  // ── Controls ─────────────────────────────────────────────────────────────────
  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch((err) => console.log('[Play Error]:', err));
    } else {
      vid.pause();
    }
  }, []);

  const handleSeek = (e) => {
    const vid = videoRef.current;
    if (!vid || !dur) return;
    const val = parseFloat(e.target.value);
    try {
      vid.currentTime = val;
    } catch (_) {}
    setCurrentTime(val);
  };

  const handleVolume = (e) => {
    const v = parseFloat(e.target.value);
    setVolume(v);
    setIsMuted(v === 0);
  };

  const skip = useCallback((delta) => {
    const vid = videoRef.current;
    if (!vid) return;
    const { videoDuration: d } = useStore.getState();
    const at = Math.max(0, Math.min(d || 0, vid.currentTime + delta));
    try {
      vid.currentTime = at;
    } catch (_) {}
    setCurrentTime(at);
  }, [setCurrentTime]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else playerRef.current?.requestFullscreen().catch((err) => console.warn('fullscreen:', err));
  };

  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;
  const skipRef = useRef(skip);
  skipRef.current = skip;

  // ── Keyboard shortcuts ────────────────────────────────────────────────────────
  useEffect(() => {
    const handler = (e) => {
      if (e.code === 'Space' ? takesSpace(e.target) : isControl(e.target) && !e.target.closest('button')) return;
      // A prompt is open: Space / Enter belong to its focused button, not to the player
      if (useStore.getState().unsavedPrompt || document.querySelector('[aria-modal="true"]')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayRef.current && togglePlayRef.current();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        skipRef.current && skipRef.current(-5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        skipRef.current && skipRef.current(5);
      } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        // [ slower · ] faster, one step through PLAYBACK_RATES
        e.preventDefault();
        const i = PLAYBACK_RATES.indexOf(rateRef.current);
        const next = PLAYBACK_RATES[Math.max(0, Math.min(PLAYBACK_RATES.length - 1, (i < 0 ? PLAYBACK_RATES.indexOf(1) : i) + (e.code === 'BracketLeft' ? -1 : 1)))];
        rateRef.current = next; // a second key press before the re-render steps on from here
        setRate(next);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const max = dur > 0 ? dur : 100;
  const at = Math.min(currentTime || 0, max);
  const silent = isMuted || volume === 0;

  return (
    // Controls sit under the picture, not over it: a subtitle can be dragged all the way to the bottom edge
    <div className="video-player" ref={playerRef}>
      <div className="stage" ref={stageRef}>
        <div className="stage-frame" style={{ width: frame.w, height: frame.h }}>
          <div className="picture-window" style={css.window}>
            <video
              ref={videoRef}
              className="video-element"
              style={css.video}
              onTimeUpdate={handleTimeUpdate}
              onLoadedMetadata={handleLoadedMetadata}
              // Duration unknown (Infinity / NaN) at loadedmetadata and known later: take it when it arrives
              onDurationChange={handleLoadedMetadata}
              onCanPlay={handleLoadedMetadata}
              onError={handleError}
              onPlay={() => { setIsPlaying(true); syncDub(); }}
              onPause={handleStop}
              onEnded={handleStop}
              onSeeking={syncDub}
              onSeeked={syncDub}
              id="main-video"
              onClick={togglePlay}
            />
          </div>
          {cropping ? <CropBox /> : <SubtitleOverlay videoDims={{ ...frame, x: 0, y: 0 }} />}
        </div>
        {info && (failed || !info.success) && (
          <div className="stage-note" id="stage-note">
            <p>{info.success ? tr('videoNoPreview').replace('{format}', () => videoName.split('.').pop().toUpperCase()) : tr('videoUnreadable')}</p>
          </div>
        )}
        {dubUrl && <audio ref={dubRef} src={dubUrl} preload="auto" id="dub-audio" onLoadedMetadata={syncDub} />}
      </div>

      <div className="transport">
        <input
          type="range"
          className="video-seek"
          min="0"
          max={max}
          step="0.05"
          value={at}
          onChange={handleSeek}
          id="video-seekbar"
          aria-label={tr('seek')}
          style={{ '--fill': `${(at / max) * 100}%` }}
        />
        <div className="transport-row">
          <span className="video-time">{formatTime(currentTime)} <i>/ {formatTime(dur || 0)}</i></span>
          <div className="transport-main">
            <button type="button" className="icon-btn" id="vc-back5" onClick={() => skip(-5)} title="-5s (←)" aria-label="-5s"><IconBack5 size={18} /></button>
            <button type="button" className="play-btn" id="vc-play" onClick={togglePlay} title={`${tr('playPause')} (Space)`} aria-label={tr('playPause')}>
              {isPlaying ? <IconPause size={17} /> : <IconPlay size={17} />}
            </button>
            <button type="button" className="icon-btn" id="vc-fwd5" onClick={() => skip(5)} title="+5s (→)" aria-label="+5s"><IconForward5 size={18} /></button>
          </div>
          <div className="transport-end">
            <select className="vc-rate" id="vc-rate" value={rate} onChange={(e) => setRate(Number(e.target.value))} title={tr('playbackRate')}>
              {PLAYBACK_RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
            </select>
            <button type="button" className="icon-btn" id="vc-mute" onClick={() => setIsMuted((m) => !m)} title={tr('mute')} aria-label={tr('mute')} aria-pressed={silent}>
              {silent ? <IconMuted size={16} /> : <IconVolume size={16} />}
            </button>
            <input type="range" className="video-vol" min="0" max="1" step="0.05" value={isMuted ? 0 : volume} onChange={handleVolume} id="video-volume" aria-label={tr('volume')} title={tr('volumeHint')} />
            <button type="button" className="icon-btn" id="vc-fullscreen" onClick={toggleFullscreen} title={tr('fullscreen')} aria-label={tr('fullscreen')}><IconFullscreen size={16} /></button>
          </div>
        </div>
      </div>
    </div>
  );
}
