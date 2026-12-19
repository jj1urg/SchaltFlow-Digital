import React, { useEffect } from 'react';
import { CloudUpload, Download, FilePlus2, Trash2, X } from 'lucide-react';
import type { CloudSyncStatus } from '../core/cloudSync';
import type { NewProjectChoice } from '../core/projectLifecycle';

interface NewProjectModalProps {
  projectName: string;
  userLoggedIn: boolean;
  linkedProjectId: string | null;
  syncStatus: CloudSyncStatus;
  busy: boolean;
  onChoice: (choice: NewProjectChoice) => void;
}

export const NewProjectModal: React.FC<NewProjectModalProps> = ({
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

  const statusNote =
    linkedProjectId !== null
      ? syncStatus === 'conflict'
        ? 'クラウド同期に競合があります'
        : 'クラウドに未同期の変更があります'
      : '現在はローカルのみに保持されています（クラウド未連携）';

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
            <FilePlus2 size={17} className="accent-blue" />
            <span>新規プロジェクトを作成</span>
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
            現在のプロジェクト「<strong>{projectName || 'Untitled'}</strong>
            」を閉じる前にどう扱うか選択してください。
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
                <strong>アカウント同期（クラウドへ保存）して新規作成</strong>
              </div>
              <span>
                {userLoggedIn
                  ? linkedProjectId
                    ? '現在の変更をクラウドへ同期してから、新しいまっさらなプロジェクトを開きます。'
                    : '現在のプロジェクトをクラウドへ新規保存してから、新しいプロジェクトを開きます。'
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
                <strong>ローカルに保存 (.sdproj.json) して新規作成</strong>
              </div>
              <span>
                現在のプロジェクトファイルを端末にダウンロードしてから、新しいプロジェクトを開きます。
              </span>
            </button>

            <button
              type="button"
              className="cloud-choice-btn danger-choice"
              disabled={busy}
              onClick={() => onChoice('discard')}
            >
              <div className="choice-title-row">
                <Trash2 size={15} />
                <strong>保存せずに破棄して新規作成</strong>
              </div>
              <span>
                現在の編集内容を保存せず破棄し、まっさらな初期プロジェクトへ切り替えます。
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
