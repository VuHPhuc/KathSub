import React, { useEffect } from 'react';
import { useFields } from '../../store/subtitleStore';
import { t, errorMessage } from '../../locales';
import { saveProject, openProject, exclusive } from '../../utils/projectActions';
import { exportAs } from '../../utils/pipeline';
import { Menu } from '../common/ui';
import {
  IconSave, IconSaveAs, IconFolderOpen, IconFolder, IconExport, IconPanelRight,
} from '../Icons/StudioIcons';

function IconEye({ size, off }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
      {off && <path d="M4 20L20 4" />}
    </svg>
  );
}

// Page title, project buttons, output folder and "export as". Projects belong to the editor only.
export default function Header({ addToast }) {
  const {
    page, language, videoPath, videoName, subtitles, activeItemId, job,
    outputDir, setOutputDir, showInspector, toggleInspector, covered, toggleCovered,
  } = useFields(
    'page', 'language', 'videoPath', 'videoName', 'subtitles', 'activeItemId', 'job',
    'outputDir', 'setOutputDir', 'showInspector', 'toggleInspector', 'covered', 'toggleCovered'
  );
  const tr = (k) => t(k, language);
  const editor = page === 'editor';

  useEffect(() => { window.electron?.outputDir().then(setOutputDir); }, [setOutputDir]);

  const exportSubtitles = async (format) => {
    const outputPath = await exclusive(() => window.electron.saveSubtitleFile(videoName.replace(/\.[^.]+$/, `.${format}`)));
    if (!outputPath) return;
    // Another type may have been picked in the dialog
    const ext = outputPath.split('.').pop().toLowerCase();
    const res = await window.electron.exportSubtitle({ subtitles, outputPath, format: ['srt', 'vtt', 'ass'].includes(ext) ? ext : format });
    if (res.success) addToast(`${tr('exportedTo')} ${outputPath}`, 'success');
    else addToast(`${tr('error')}: ${errorMessage(res, language)}`, 'error');
  };

  const iconBtn = (id, key, shortcut, Icon, onClick, disabled) => (
    <span className="tb-btn-wrap" title={shortcut ? `${tr(key)} (${shortcut})` : tr(key)}>
      <button type="button" className="icon-btn" id={id} aria-label={tr(key)} onClick={onClick} disabled={disabled}>
        <Icon size={16} />
      </button>
    </span>
  );

  return (
    <header className="page-header">
      <div className="page-heading">
        <h1>{tr(`page_${page}`)}</h1>
        {editor && videoPath ? <p className="private">{videoName}</p> : <p>{tr(`page_${page}_desc`)}</p>}
      </div>
      {editor && (
        <div className="btn-cluster">
          {iconBtn('tb-open-project', 'openProject', 'Ctrl+O', IconFolderOpen, () => openProject(addToast), false)}
          {iconBtn('tb-save-project', 'saveProject', 'Ctrl+S', IconSave, () => saveProject({}, addToast), !videoPath)}
          {iconBtn('tb-save-project-as', 'saveProjectAs', 'Ctrl+Shift+S', IconSaveAs, () => saveProject({ saveAs: true }, addToast), !videoPath)}
        </div>
      )}
      <span className="tb-btn-wrap" title={`${tr(covered ? 'uncoverPicture' : 'coverPicture')} (B)`}>
        <button
          type="button" className={`icon-btn${covered ? ' active' : ''}`} id="btn-cover"
          aria-label={tr(covered ? 'uncoverPicture' : 'coverPicture')} aria-pressed={covered} onClick={toggleCovered}
        >
          <IconEye size={17} off={covered} />
        </button>
      </span>
      <div className="output-dir" title={`${tr('outputDir')}: ${outputDir}`}>
        <button type="button" id="btn-output-dir" onClick={() => exclusive(async () => setOutputDir(await window.electron.pickOutputDir()))}>
          <IconFolder size={14} />
          <span className="output-dir-label">{tr('outputDirShort')}</span>
          <span className="output-dir-path">{outputDir.split(/[\\/]/).filter(Boolean).pop()}</span>
        </button>
        <button type="button" id="btn-output-open" onClick={() => window.electron.openOutputDir()}>{tr('open')}</button>
      </div>
      {editor && (
        <>
          <Menu
            id="btn-export"
            icon={<IconExport size={14} />}
            label={tr('exportAs')}
            disabled={!videoPath}
            items={[
              ...['srt', 'vtt', 'ass'].map((f) => ({
                id: `export-${f}`, label: `${tr('subtitles')} .${f}`, onClick: () => exportSubtitles(f), disabled: !subtitles.length,
              })),
              { id: 'export-mp4', label: 'Video .mp4', hint: tr('exportMp4Hint'), onClick: () => exportAs(activeItemId, addToast), disabled: Boolean(job) },
            ]}
          />
          <span className="tb-btn-wrap" title={tr('toggleInspector')}>
            <button
              type="button" className={`icon-btn${showInspector ? ' active' : ''}`} id="btn-toggle-inspector"
              aria-label={tr('toggleInspector')} aria-pressed={showInspector} onClick={toggleInspector}
            >
              <IconPanelRight size={16} />
            </button>
          </span>
        </>
      )}
    </header>
  );
}
