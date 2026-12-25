import { useCallback, useEffect } from 'react';
import useStore from '../../store/subtitleStore';

// Whether Ollama is installed / running and which models it has, kept in the store for the card and the start
// check. refresh() asks again (after a model was pulled or deleted).
export default function useOllama() {
  const { ollama, setOllama } = useStore();
  const refresh = useCallback(async () => {
    const [status, vision] = await Promise.all([window.electron.ollamaStatus(), window.electron.ocrVisionModels()]);
    if (!status) return;
    const visionModels = Array.isArray(vision) ? vision : [];
    setOllama({ ...status, visionModels });
    // Keep the remembered models if they are still installed
    const { transcribe, setTranscribe } = useStore.getState();
    const pick = (list, cur) => (list.includes(cur) ? cur : list[0] ?? '');
    const ollamaModel = pick(status.models, transcribe.ollamaModel);
    const ocrModel = pick(visionModels, transcribe.ocrModel);
    if (status.running && (ollamaModel !== transcribe.ollamaModel || ocrModel !== transcribe.ocrModel)) setTranscribe({ ollamaModel, ocrModel });
  }, [setOllama]);
  useEffect(() => { refresh().catch((err) => console.warn('ollama status:', err)); }, [refresh]);
  return { ollama, setOllama, refresh };
}
