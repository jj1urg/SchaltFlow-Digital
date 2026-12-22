import React, { useEffect } from 'react';
import { BookOpen, CloudUpload, Download, FilePlus2, FolderOpen, Trash2, X } from 'lucide-react';
import type { CloudSyncStatus } from '../core/cloudSync';
import type { NewProjectChoice } from '../core/projectLifecycle';

interface NewProjectModalProps {
  mode?: 'new_project' | 'load_sample' | 'open_cloud';
  sampleName?: string;
  targetProjectName?: string;
  openTabCount?: number;
  projectName: string;
  userLoggedIn: boolean;
  linkedProjectId: string | null;
  syncStatus: CloudSyncStatus;
  busy: boolean;
  onChoice: (choice: NewProjectChoice) => void;
}

export const NewProjectModal: React.FC<NewProjectModalProps> = ({
  mode = 'new_project',
  sampleName,
  targetProjectName,
  openTabCount,
  projectName,
  userLoggedIn,
  linkedProjectId,
  syncStatus,
  busy,
  onChoice,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onChoice('cancel');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onChoice]);

  const isSample = mode === 'load_sample';
  const isOpenCloud = mode === 'open_cloud';
  const isSynced = linkedProjectId !== null && syncStatus === 'synced';
  const statusNote =
    linkedProjectId !== null
      ? isSynced
        ? '現在の内容はクラウドへ同期済みです'
        : syncStatus === 'conflict'
          ? 'クラウド同期に競合があります'
          : 'クラウドに未同期の変更があります'
      : '現在はローカルのみに保持されています（クラウド未連携）';

  const actionSuffix = isSample
    ? 'サンプルを読み込む'
    : isOpenCloud
      ? 'クラウドプロジェクトを開く'
      : '新規作成';
  const targetPhrase = isSample
    ? 'サンプルを開きます。'
    : isOpenCloud
      ? '選択したクラウドプロジェクトを開きます。'
      : '新しいまっさらなプロジェクトを開きます。';

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busy) onChoice('cancel');
      }}
    >
      <div
        className="modal-card new-project-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title" id="new-project-modal-title">
            {isSample ? (
              <BookOpen size={17} className="accent-blue" />
            ) : isOpenCloud ? (
              <FolderOpen size={17} className="accent-blue" />
            ) : (
              <FilePlus2 size={17} className="accent-blue" />
            )}
            <span>
              {isSample
                ? sampleName
                  ? `サンプル「${sampleName}」を読み込む`
                  : 'サンプルを読み込む'
                : isOpenCloud
                  ? targetProjectName
                    ? `クラウドプロジェクト「${targetProjectName}」を開く`
                    : 'クラウドプロジェクトを開く'
                  : '新規プロジェクトを作成'}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            onClick={() => onChoice('cancel')}
            aria-label="閉じる"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <p className="cloud-modal-lead">
            {isSample ? (
              <>
                現在開いている
                {openTabCount && openTabCount > 0 ? ` ${openTabCount} 件の` : ''}
                HDL タブ（プロジェクト「<strong>{projectName || 'Untitled'}</strong>
                」）を消してサンプルを読み込んでもよろしいですか？
              </>
            ) : isOpenCloud ? (
              <>
                現在のプロジェクト「<strong>{projectName || 'Untitled'}</strong>
                」はクラウドに未同期です。別のクラウドプロジェクトを開く前にどう扱うか選択してください。
              </>
            ) : (
              <>
                現在のプロジェクト「<strong>{projectName || 'Untitled'}</strong>
                」を閉じる前にどう扱うか選択してください。
              </>
            )}
            <br />
            <span className="new-proj-status-note">{statusNote}</span>
          </p>

          <div className="cloud-choice-stack">
            <button
              type="button"
              className="cloud-choice-btn primary-choice"
              disabled={busy || !userLoggedIn}
              onClick={() => onChoice('save_cloud')}
            >
              <div className="choice-title-row">
                <CloudUpload size={15} className="accent-blue" />
                <strong>アカウント同期（クラウドへ保存）して{actionSuffix}</strong>
              </div>
              <span>
                {userLoggedIn
                  ? linkedProjectId
                    ? `現在の変更をクラウドへ同期してから、${targetPhrase}`
                    : `現在のプロジェクトをクラウドへ新規保存してから、${targetPhrase}`
                  : 'ダッシュボード (/) からサインインするとクラウド保存が利用できます。'}
              </span>
            </button>

            <button
              type="button"
              className="cloud-choice-btn"
              disabled={busy}
              onClick={() => onChoice('save_local')}
            >
              <div className="choice-title-row">
                <Download size={15} />
                <strong>ローカルに保存 (.sdproj.json) して{actionSuffix}</strong>
              </div>
              <span>現在のプロジェクトファイルを端末にダウンロードしてから、{targetPhrase}</span>
            </button>

            <button
              type="button"
              className="cloud-choice-btn danger-choice"
              disabled={busy}
              onClick={() => onChoice('discard')}
            >
              <div className="choice-title-row">
                <Trash2 size={15} />
                <strong>
                  {isSynced
                    ? `現在のタブを閉じて${actionSuffix}`
                    : `保存せずに破棄して${actionSuffix}`}
                </strong>
              </div>
              <span>
                {isSynced
                  ? `同期済みの現在タブを閉じて、${targetPhrase}`
                  : `現在の編集内容を保存せず破棄し、${targetPhrase}`}
              </span>
            </button>
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="pill-btn"
            disabled={busy}
            onClick={() => onChoice('cancel')}
          >
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
};
