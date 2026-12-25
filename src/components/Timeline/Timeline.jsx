import React, { useRef, useCallback, useEffect, useState, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import useStore, { activeItem } from '../../store/subtitleStore';
import {
  IconPlus, IconStickers, IconScissors, IconTrash, IconMagnet, IconFilm, IconSubtitles, IconVoice,
} from '../Icons/StudioIcons';
import TimelineTools from './TimelineTools';
import Filmstrip from './Filmstrip';
import useTimelineView, { END_ROOM, rulerTicks, tickLabel } from './useTimelineView';
import { openVideos } from '../../utils/projectActions';
import AudioWaveform, { useWaveform } from './AudioWaveform';
import { useDubState } from '../Editor/DubCard';
import { t } from '../../locales';
import { describeReadingSpeed } from '../../utils/readingSpeed';
import { clipRoom, boundStart, boundEnd, boundMove } from '../common/clipBounds';
import { lineSpeed } from '../common/lineSpeed';
import { isControl, keepSpaceOnButton, releaseMouseFocus } from '../common/keys';

function formatTimecode(seconds) {
  if (isNaN(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

const STRIP_H = 58; // --strip-h in index.css
const CLIP_MARGIN = 400; // px of clips drawn on each side of what is on screen
const HANDLE_W = 6; // .tl-clip-handle in index.css
const playheadTime = () => useStore.getState().currentTime;

// Everything but the playhead stands still while the video plays: this component never takes currentTime from the store,
// only Playhead does, or 1,500 clips would be drawn again on every frame.
function Timeline({ addToast }) {
  const {
    videoDuration, videoName, setIsPlaying,
    subtitles, selectedId,
    overlays, selectedOverlayId, selectedTrackType,
    pixelsPerSecond, setPixelsPerSecond,
    snapEnabled, toggleSnap,
    setCurrentTime,
    updateSubtitle, updateOverlay, deleteSubtitle, deleteOverlay,
    addSubtitleAtTime, addOverlayAtTime, splitAtPlayhead,
    videoPath, language, readingSpeed,
  } = useStore(useShallow((s) => ({
    videoDuration: s.videoDuration, videoName: s.videoName, setIsPlaying: s.setIsPlaying,
    subtitles: s.subtitles, selectedId: s.selectedId,
    overlays: s.overlays, selectedOverlayId: s.selectedOverlayId, selectedTrackType: s.selectedTrackType,
    pixelsPerSecond: s.pixelsPerSecond, setPixelsPerSecond: s.setPixelsPerSecond,
    snapEnabled: s.snapEnabled, toggleSnap: s.toggleSnap,
    setCurrentTime: s.setCurrentTime,
    updateSubtitle: s.updateSubtitle, updateOverlay: s.updateOverlay, deleteSubtitle: s.deleteSubtitle, deleteOverlay: s.deleteOverlay,
    addSubtitleAtTime: s.addSubtitleAtTime, addOverlayAtTime: s.addOverlayAtTime, splitAtPlayhead: s.splitAtPlayhead,
    videoPath: s.videoPath, language: s.language, readingSpeed: s.readingSpeed,
  })));

  const timelineContentRef = useRef(null);
  const wave = useWaveform(videoPath);
  const item = useStore(activeItem);
  const dub = item?.dub;
  const dubState = useDubState();
  const tr = (k) => t(k, language);

  // Dragging state for clips or handles or playhead
  const [activeDrag, setActiveDrag] = useState(null); // { type: 'move'|'resize-left'|'resize-right'|'playhead', itemType: 'sub'|'ov', id, startMouseX, origStart, origEnd }

  const validDuration = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : 0;

  const timeline = useTimelineView(validDuration, pixelsPerSecond, setPixelsPerSecond, playheadTime);
  const { scrollRef, scroller, view, pps, totalW } = timeline;

  const ruler = useMemo(() => rulerTicks(validDuration, pps, view), [validDuration, pps, view]);

  // Convert mouse X to video seconds
  const getTimeFromX = useCallback((clientX) => {
    if (!timelineContentRef.current || !validDuration) return 0;
    const rect = timelineContentRef.current.getBoundingClientRect();
    const x = clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, x / totalW));
    return Math.round(ratio * validDuration * 100) / 100;
  }, [totalW, validDuration]);

  // Apply snapping if enabled
  const getSnappedTime = useCallback((time, excludeId) => {
    if (!snapEnabled) return time;
    const snapThreshold = 6 / pps; // ~6 pixels window

    // Snap to 0 or duration
    if (Math.abs(time) < snapThreshold) return 0;
    if (Math.abs(time - videoDuration) < snapThreshold) return videoDuration;

    // Snap to other subtitle edges
    for (const sub of subtitles) {
      if (sub.id === excludeId) continue;
      if (Math.abs(time - sub.startTime) < snapThreshold) return sub.startTime;
      if (Math.abs(time - sub.endTime) < snapThreshold) return sub.endTime;
    }

    // Snap to overlay edges
    for (const ov of overlays) {
      if (ov.id === excludeId) continue;
      if (Math.abs(time - ov.startTime) < snapThreshold) return ov.startTime;
      if (Math.abs(time - ov.endTime) < snapThreshold) return ov.endTime;
    }

    return time;
  }, [snapEnabled, pps, videoDuration, subtitles, overlays]);

  // A clip move / resize is one undo step from mousedown to mouseup, however long the mouse rests. Keyed on
  // activeDrag alone: the drag effect below re-runs on every move (its callbacks follow the subtitles).
  useEffect(() => {
    if (!activeDrag || activeDrag.type === 'playhead') return undefined;
    const { beginGesture, endGesture } = useStore.getState();
    beginGesture();
    return endGesture;
  }, [activeDrag]);

  // ── Mouse Drag handling ───────────────────────────────────────────────────
  useEffect(() => {
    if (!activeDrag) return;

    // The dragged clip stays between the clips it was between when the drag began
    const orig = { start: activeDrag.origStart, end: activeDrag.origEnd };
    const room = () => {
      const { subtitles: subs, overlays: ovs } = useStore.getState();
      return clipRoom(activeDrag.itemType === 'sub' ? subs : ovs, activeDrag.id, orig, videoDuration, activeDrag.type === 'move');
    };
    const toGrid = (seconds) => Math.round(seconds * 100) / 100; // before snapping: the edge of another clip is taken as it is

    const handleMouseMove = (e) => {
      // Cơ chế an toàn: nếu chuột đã nhả (buttons === 0), lập tức kết thúc drag
      if (e.buttons === 0) {
        setActiveDrag(null);
        return;
      }

      if (activeDrag.type === 'playhead') {
        const newTime = getTimeFromX(e.clientX);
        setCurrentTime(newTime);
        const vid = document.getElementById('main-video');
        if (vid && !vid.seeking) vid.currentTime = newTime;
        return;
      }

      const deltaX = e.clientX - activeDrag.startMouseX;
      const deltaTime = deltaX / pps;

      // Ngưỡng di chuyển tối thiểu (4px) để phân biệt giữa Click chọn và Kéo rê (Drag)
      if (Math.abs(deltaX) < 4) return;

      const duration = activeDrag.origEnd - activeDrag.origStart;

      if (activeDrag.type === 'move') {
        let newStart = toGrid(activeDrag.origStart + deltaTime);

        // Apply snapping to start or end
        const snappedStart = getSnappedTime(newStart, activeDrag.id);
        if (snappedStart !== newStart) {
          newStart = snappedStart;
        } else {
          const newEnd = newStart + duration;
          const snappedEnd = getSnappedTime(newEnd, activeDrag.id);
          if (snappedEnd !== newEnd) newStart = snappedEnd - duration;
        }

        (activeDrag.itemType === 'sub' ? updateSubtitle : updateOverlay)(activeDrag.id, boundMove(newStart, room(), orig));
      } else if (activeDrag.type === 'resize-left') {
        const newStart = boundStart(getSnappedTime(toGrid(activeDrag.origStart + deltaTime), activeDrag.id), room(), orig);

        if (activeDrag.itemType === 'sub') {
          updateSubtitle(activeDrag.id, { startTime: newStart });
        } else {
          updateOverlay(activeDrag.id, { startTime: newStart });
        }
      } else if (activeDrag.type === 'resize-right') {
        const newEnd = boundEnd(getSnappedTime(toGrid(activeDrag.origEnd + deltaTime), activeDrag.id), room(), orig);

        if (activeDrag.itemType === 'sub') {
          updateSubtitle(activeDrag.id, { endTime: newEnd });
        } else {
          updateOverlay(activeDrag.id, { endTime: newEnd });
        }
      }
    };

    const handleMouseUp = (e) => {
      if (activeDrag?.type === 'playhead' && e?.clientX !== undefined) {
        const vid = document.getElementById('main-video');
        if (vid) vid.currentTime = getTimeFromX(e.clientX);
      }
      setActiveDrag(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    document.addEventListener('mouseleave', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
      document.removeEventListener('mouseleave', handleMouseUp);
    };
  }, [activeDrag, pps, videoDuration, getTimeFromX, getSnappedTime, setCurrentTime, updateSubtitle, updateOverlay]);

  // Click on Ruler or Playhead background to Seek
  const handleRulerMouseDown = (e) => {
    if (e.button !== 0) return; // Chỉ nhận chuột trái
    e.preventDefault();
    e.stopPropagation();

    // Tạm dừng video nếu đang phát để tránh xung đột khung hình khi tua thủ công
    const vid = document.getElementById('main-video');
    if (vid && !vid.paused) {
      vid.pause();
      setIsPlaying(false);
    }

    const seekTime = getTimeFromX(e.clientX);
    setCurrentTime(seekTime);
    if (vid) vid.currentTime = seekTime;

    setActiveDrag({
      type: 'playhead',
      startMouseX: e.clientX,
    });
  };

  const deleteSelected = useCallback(() => {
    if (selectedTrackType === 'subtitle' && selectedId) deleteSubtitle(selectedId);
    else if (selectedTrackType === 'overlay' && selectedOverlayId) deleteOverlay(selectedOverlayId);
  }, [selectedTrackType, selectedId, selectedOverlayId, deleteSubtitle, deleteOverlay]);

  // Keyboard shortcut for split / delete
  useEffect(() => {
    const onKeyDown = (e) => {
      if (isControl(e.target)) return; // a list, a button or a field has the focus: the key is for it
      if (e.ctrlKey || e.metaKey || e.altKey) return; // Ctrl+S is "save project" (App.jsx), not split
      // A prompt is open: Delete must not remove a line behind "save changes?" (the answer would save without it)
      if (useStore.getState().unsavedPrompt || document.querySelector('[aria-modal="true"]')) return;
      if (e.key === 's' || e.key === 'S') {
        splitAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        deleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [splitAtPlayhead, deleteSelected]);

  // Mouse down on a clip or one of its handles. type: 'move' · 'resize-left' · 'resize-right'
  const grabClip = useCallback((e, type, itemType, clip) => {
    e.stopPropagation();
    const { selectSubtitle: pickSub, selectOverlay: pickOverlay } = useStore.getState();
    (itemType === 'sub' ? pickSub : pickOverlay)(clip.id);
    setActiveDrag({ type, itemType, id: clip.id, startMouseX: e.clientX, origStart: clip.startTime, origEnd: clip.endTime });
  }, []);

  // Clips on screen and a little beyond, and the selected one, which may be the one being dragged
  const onScreen = (left, width, id) => id === selectedId
    || (left + width > view.left - CLIP_MARGIN && left < view.left + view.width + CLIP_MARGIN);

  const subtitleClips = useMemo(() => validDuration > 0 && subtitles.map((sub, i) => {
    const left = (sub.startTime / validDuration) * totalW;
    // A very short clip is drawn at least 16 px wide, but never over the next clip
    const nextLeft = i < subtitles.length - 1 ? (subtitles[i + 1].startTime / validDuration) * totalW : Infinity;
    const realW = ((sub.endTime - sub.startTime) / validDuration) * totalW;
    const width = Math.max(realW, Math.min(16, nextLeft - left - 1));
    if (!onScreen(left, width, sub.id)) return null;
    return (
      <SubtitleClip
        key={sub.id} sub={sub} left={left} width={width} language={language} readingSpeed={readingSpeed}
        isSelected={sub.id === selectedId && selectedTrackType === 'subtitle'} onGrab={grabClip}
      />
    );
  }), [subtitles, validDuration, totalW, view, selectedId, selectedTrackType, language, readingSpeed, grabClip]); // eslint-disable-line react-hooks/exhaustive-deps -- onScreen reads only these

  const dense = totalW / subtitles.length < HANDLE_W ? ' tl-lane-dense' : '';

  const dubBlocks = useMemo(() => dub && validDuration > 0 && subtitles.filter((s) => s.text?.trim()).map((s) => {
    const left = (s.startTime / validDuration) * totalW;
    const width = Math.max(3, ((s.endTime - s.startTime) / validDuration) * totalW);
    return onScreen(left, width) && <div key={s.id} className={`tl-dub-block${dubState === 'stale' ? ' stale' : ''}`} style={{ left, width }} />;
  }), [dub, dubState, subtitles, validDuration, totalW, view]); // eslint-disable-line react-hooks/exhaustive-deps -- as above

  if (!validDuration) {
    return (
      <div className="pro-timeline-container tl-waiting">
        <span className="hint">{tr('timelineLoading')}</span>
      </div>
    );
  }

  return (
    <div className="pro-timeline-container" id="pro-timeline" onKeyDown={keepSpaceOnButton} onClickCapture={releaseMouseFocus}>
      <TimelineTools timeline={timeline} />

      {/* ── Main Multi-Track Body ────────────────────────────────────────────── */}
      <div className="tl-body">
        {/* Track Headers Column (Left pinned): edit buttons over the ruler, each track with its own "+" */}
        <div className="tl-track-headers">
          <div className="tl-header-cell tl-ruler-header">
            <button type="button" className="icon-btn small" id="tl-cut" onClick={splitAtPlayhead} title={`${tr('cutClip')} (S)`} aria-label={tr('cutClip')}><IconScissors size={14} /></button>
            <button type="button" className={`icon-btn small${snapEnabled ? ' active' : ''}`} id="tl-snap" onClick={toggleSnap} aria-pressed={snapEnabled} title={tr('snapHint')} aria-label={tr('snapHint')}><IconMagnet size={14} /></button>
            <button type="button" className="icon-btn small danger" id="tl-delete" onClick={deleteSelected} disabled={!selectedId && !selectedOverlayId} title={`${tr('deleteClip')} (Delete)`} aria-label={tr('deleteClip')}><IconTrash size={14} /></button>
          </div>
          {[
            ['video', IconFilm, tr('trackVideo')],
            ['sub', IconSubtitles, tr('subtitles'), 'addSubtitleHere', () => addSubtitleAtTime(playheadTime(), videoDuration)],
            ['overlay', IconStickers, tr('sticker'), 'addStickerHere', () => addOverlayAtTime(playheadTime(), videoDuration, { content: '🔥', label: tr('stickerFire') })],
            ...(dub ? [['dub', IconVoice, tr('trackDub')]] : []),
          ].map(([kind, Icon, title, addKey, add]) => (
            <div key={kind} className={`tl-header-cell tl-th-${kind}`} title={title}>
              <Icon size={14} />
              <span className="tl-track-title">{title}</span>
              {add && <button type="button" className="icon-btn tiny" id={`tl-add-${kind}`} onClick={add} title={tr(addKey)} aria-label={tr(addKey)}><IconPlus size={12} /></button>}
            </div>
          ))}
        </div>

        {/* Scrollable Timeline Area */}
        <div className="tl-scroll-area" ref={scrollRef}>
          <div
            className="tl-content-canvas"
            ref={timelineContentRef}
            style={{ width: totalW + END_ROOM }}
          >
            {/* ── Ruler Bar ──────────────────────────────────────────────── */}
            <div className="tl-ruler-bar" onMouseDown={handleRulerMouseDown} style={{ '--minor': `${(ruler.step * pps) / 4}px` }}>
              {ruler.times.map((time) => (
                <div key={time} className="tl-ruler-tick" style={{ left: time * pps }}>
                  <span className="tl-tick-label">{tickLabel(time)}</span>
                </div>
              ))}
            </div>

            {/* ── Playhead ───────────────────────────────────────────────── */}
            <Playhead pps={pps} totalW={totalW} scroller={scroller} dragging={activeDrag?.type === 'playhead'} hold={Boolean(activeDrag)} onGrab={handleRulerMouseDown} title={tr('dragPlayhead')} />

            {/* ── Track Lanes ────────────────────────────────────────────── */}
            <div className="tl-tracks-container">
              {/* TRACK 1: the video's own frames, with its sound along the bottom */}
              <div className="tl-track-lane tl-lane-video" onMouseDown={handleRulerMouseDown}>
                <div className="tl-video-strip" id="video-strip" style={{ width: totalW }}>
                  <Filmstrip
                    videoPath={videoPath}
                    duration={validDuration}
                    pps={pps}
                    view={view}
                    height={STRIP_H}
                    aspect={item?.info?.width ? item.info.width / item.info.height : undefined}
                  />
                  <div className="tl-video-strip-info">
                    <span className="tl-strip-name private">{videoName}</span>
                    <span className="tl-strip-dur">{formatTimecode(validDuration)}</span>
                  </div>
                  <div className="tl-strip-wave">
                    <AudioWaveform scroller={scroller} totalW={totalW} duration={validDuration} wave={wave} language={language} />
                  </div>
                </div>
                <button
                  type="button"
                  className="tl-add-video"
                  id="tl-add-video"
                  style={{ left: totalW + 10 }}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => openVideos(addToast)}
                  title={tr('addVideo')}
                  aria-label={tr('addVideo')}
                >
                  <IconPlus size={15} />
                </button>
              </div>

              {/* TRACK 2: Subtitle Track (Interactive Draggable Blocks) */}
              <div
                className={`tl-track-lane tl-lane-subtitles${dense}`}
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) handleRulerMouseDown(e);
                }}
              >
                {subtitleClips}
              </div>

              {/* TRACK 3: Icon / Overlay Track (Interactive Draggable Blocks) */}
              <div
                className="tl-track-lane tl-lane-overlays"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) handleRulerMouseDown(e);
                }}
              >
                {overlays.map((ov) => (
                  <OverlayClip
                    key={ov.id}
                    ov={ov}
                    left={(ov.startTime / validDuration) * totalW}
                    width={Math.max(16, ((ov.endTime - ov.startTime) / validDuration) * totalW)}
                    isSelected={ov.id === selectedOverlayId && selectedTrackType === 'overlay'}
                    onGrab={grabClip}
                  />
                ))}
              </div>

              {/* Dub: where the voice speaks, one block per line (the voice track follows the subtitles) */}
              {dub && (
                <div className={`tl-track-lane tl-lane-dub${dense}`} onMouseDown={handleRulerMouseDown} title={dubState === 'stale' ? tr('dubStale') : undefined}>
                  {dubBlocks}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default React.memo(Timeline);

// ─── Playhead ─────────────────────────────────────────────────────────────────

// hold: something is being dragged, so the view stays where it is
function Playhead({ pps, totalW, scroller, dragging, hold, onGrab, title }) {
  const currentTime = useStore((s) => s.currentTime);
  const x = currentTime * pps;

  // Keep the playhead in view, turning the page like an NLE when it reaches the right edge.
  // Instant scroll only: playback updates currentTime every animation frame, and a 'smooth'
  // scrollTo restarted every frame never gets anywhere, so the view only caught up after pausing.
  useEffect(() => {
    if (!scroller || hold) return;
    const visible = scroller.clientWidth;
    if (totalW <= visible) return;

    if (x > scroller.scrollLeft + visible - 60) {
      scroller.scrollLeft = Math.max(0, x - 60);
    } else if (x < scroller.scrollLeft) {
      scroller.scrollLeft = Math.max(0, x - visible / 3);
    }
  }, [currentTime, hold, scroller]); // eslint-disable-line react-hooks/exhaustive-deps -- not on zoom: that keeps its own anchor

  return (
    <div className={`tl-playhead ${dragging ? 'tl-playhead-dragging' : ''}`} style={{ left: x }}>
      <div className="tl-playhead-handle" onMouseDown={onGrab} title={title}>
        <div className="tl-playhead-grip" />
      </div>
      <div className="tl-playhead-line" onMouseDown={onGrab} title={title} />
    </div>
  );
}

// ─── Clips ────────────────────────────────────────────────────────────────────

// Memoised: moving, typing in or selecting one clip draws that one again, not the whole track
const SubtitleClip = React.memo(function SubtitleClip({ sub, left, width, isSelected, language, readingSpeed, onGrab }) {
  const speed = lineSpeed(sub, readingSpeed);
  const speedClass = !speed.flagged ? '' : speed.level === 'fast' ? ' tl-clip-fast' : ' tl-clip-warn';
  const speedTitle = speed.flagged ? describeReadingSpeed(speed, readingSpeed, (k) => t(k, language)) : '';
  const select = (e) => {
    e.stopPropagation();
    useStore.getState().selectSubtitle(sub.id);
  };

  // A whole film in view: the right handle covers all of such a clip. Left out with the rest of its insides, because
  // painting them for 1,500 clips takes longer than a frame lasts.
  if (width <= HANDLE_W) {
    return (
      <div
        className={`tl-clip tl-clip-sub tl-clip-tiny${isSelected ? ' tl-clip-selected' : ''}${speedClass}`}
        style={{ left, width }}
        title={t('dragClipEnd', language)}
        onMouseDown={(e) => onGrab(e, 'resize-right', 'sub', sub)}
        onClick={select}
      />
    );
  }

  return (
    <div
      className={`tl-clip tl-clip-sub ${isSelected ? 'tl-clip-selected' : ''}${width < 60 ? ' tl-clip-narrow' : ''}${speedClass}`}
      style={{ left, width }}
      title={speedTitle || undefined}
      onMouseDown={(e) => onGrab(e, 'move', 'sub', sub)}
      onClick={select}
    >
      <div className="tl-clip-handle tl-handle-left" title={t('dragClipStart', language)} onMouseDown={(e) => onGrab(e, 'resize-left', 'sub', sub)} />
      <div className="tl-clip-body">
        <span className="tl-clip-text" title={speedTitle ? `${sub.text}\n\n${speedTitle}` : sub.text}>
          {sub.text || t('emptyLine', language)}
        </span>
        <span className="tl-clip-duration">
          {(sub.endTime - sub.startTime).toFixed(1)}s
        </span>
      </div>
      <div className="tl-clip-handle tl-handle-right" title={t('dragClipEnd', language)} onMouseDown={(e) => onGrab(e, 'resize-right', 'sub', sub)} />
    </div>
  );
});

const OverlayClip = React.memo(function OverlayClip({ ov, left, width, isSelected, onGrab }) {
  return (
    <div
      className={`tl-clip tl-clip-overlay ${isSelected ? 'tl-clip-selected' : ''}`}
      style={{ left, width }}
      onMouseDown={(e) => onGrab(e, 'move', 'ov', ov)}
      onClick={(e) => {
        e.stopPropagation();
        useStore.getState().selectOverlay(ov.id);
      }}
    >
      <div className="tl-clip-handle tl-handle-left" onMouseDown={(e) => onGrab(e, 'resize-left', 'ov', ov)} />
      <div className="tl-clip-body">
        <span className="tl-clip-icon-preview">
          {ov.type === 'image' ? (
            <img src={ov.content} alt="" className="tl-ov-thumb" />
          ) : (
            ov.content
          )}
        </span>
        <span className="tl-clip-text">{ov.label || 'Icon'}</span>
        <span className="tl-clip-duration">
          {(ov.endTime - ov.startTime).toFixed(1)}s
        </span>
      </div>
      <div className="tl-clip-handle tl-handle-right" onMouseDown={(e) => onGrab(e, 'resize-right', 'ov', ov)} />
    </div>
  );
});
