import { useCallback, useEffect, useState } from 'react';
import useStore from '../../store/subtitleStore';
import { t } from '../../locales';

// The video a tool page works on: picked, dropped on the window while the page is open, or the one in the editor
export default function useSource(page, addToast) {
  const openPath = useStore((s) => s.videoPath);
  const [source, setSource] = useState(null); // media-info result

  const load = useCallback(async (videoPath) => {
    const info = await window.electron.mediaInfo(videoPath);
    if (info?.success && info.hasVideo && info.duration > 0) setSource(info);
    else addToast(t('videoUnreadable', useStore.getState().language), 'error');
  }, [addToast]);

  useEffect(() => {
    const onDrop = (e) => {
      if (e.detail.page !== page) return;
      const { job, language } = useStore.getState();
      // The running job works on the video that is shown (the buttons are off then, too)
      if (job) addToast(t('jobBusy', language), 'warning');
      else load(e.detail.paths[0]);
    };
    window.addEventListener('kathsub-drop', onDrop);
    return () => window.removeEventListener('kathsub-drop', onDrop);
  }, [page, load, addToast]);

  const pick = async () => {
    const [first] = await window.electron.pickVideos();
    if (first) load(first);
  };
  return { source, pick, useOpen: openPath ? () => load(openPath) : null };
}
