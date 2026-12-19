import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  CloudUpload,
  CopyPlus,
  ExternalLink,
  FolderOpen,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  CloudConflictInfo,
  CloudProjectMeta,
  CloudQuota,
  CloudSyncState,
  CloudUser,
  ConflictResolutionChoice,
  formatSyncStatusLabel,
  shouldShowUnlinkedCloudBadge,
} from '../core/cloudSync';

export interface CloudSyncToolbarProps {
  authChecked: boolean;
  user: CloudUser | null;
  quota: CloudQuota | null;
  syncState: CloudSyncState;
  cloudProjects: CloudProjectMeta[];
  loadingCloudList: boolean;
  busyAction: boolean;
  onRefreshCloudProjects: () => void;
  onSaveToCloudNow: () => void;
  onSaveAsNewCloudProject: () => void;
  onOpenCloudProject: (projectId: string) => void;
  onOpenConflictModal: () => void;
  onSignOut: () => void;
}

function formatDateTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat('ja-JP', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export const HubBackButton: React.FC = () => (
  <a
    href="/"
    className="icon-btn hub-home-btn"
    data-tooltip="SchaltFlow ダッシュボードへ戻る (/)"
    data-tooltip-align="left"
    aria-label="SchaltFlow ダッシュボードへ戻る"
  >
    <LayoutDashboard size={15} />
  </a>
);

export const CloudSyncToolbarControls: React.FC<CloudSyncToolbarProps> = ({
  authChecked,
  user,
  quota,
  syncState,
  cloudProjects,
  loadingCloudList,
  busyAction,
  onRefreshCloudProjects,
  onSaveToCloudNow,
  onSaveAsNewCloudProject,
  onOpenCloudProject,
  onOpenConflictModal,
  onSignOut,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{
    top: number;
    right: number;
    useSheet: boolean;
  }>({ top: 52, right: 12, useSheet: false });

  const controlsRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const computePopoverPos = useCallback(() => {
    if (typeof window === 'undefined') return;
    const isTouchOrNarrow =
      window.innerWidth <= 640 || window.matchMedia('(pointer: coarse)').matches;
    if (isTouchOrNarrow) {
      setPopoverPos({ top: 52, right: 10, useSheet: true });
      return;
    }
    const anchor = controlsRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    setPopoverPos({
      top: Math.round(rect.bottom + 6),
      right: Math.max(8, Math.round(window.innerWidth - rect.right)),
      useSheet: false,
    });
  }, []);

  const toggleMenu = useCallback(() => {
    setMenuOpen((prev) => {
      const next = !prev;
      if (next) {
        computePopoverPos();
        onRefreshCloudProjects();
      }
      return next;
    });
  }, [computePopoverPos, onRefreshCloudProjects]);

  useEffect(() => {
    if (!menuOpen) return;
    computePopoverPos();

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (controlsRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    const onViewportChange = () => computePopoverPos();

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [menuOpen, computePopoverPos]);

  const statusInfo = formatSyncStatusLabel(syncState.status);
  const showUnlinkedBadge = shouldShowUnlinkedCloudBadge({
    userLoggedIn: Boolean(user),
    linkedProjectId: syncState.projectId,
    status: syncState.status,
  });

  const renderStatusIcon = () => {
    switch (syncState.status) {
      case 'saving':
      case 'loading':
        return <Loader2 size={13} className="cloud-spin" />;
      case 'synced':
        return <Check size={13} />;
      case 'offline':
        return <CloudOff size={13} />;
      case 'conflict':
      case 'error':
        return <AlertTriangle size={13} />;
      default:
        return <Cloud size={13} />;
    }
  };

  const handleStatusClick = () => {
    if (syncState.status === 'conflict') {
      onOpenConflictModal();
      return;
    }
    if (!user) {
      window.location.href = '/';
      return;
    }
    if (syncState.projectId && (syncState.status === 'dirty' || syncState.status === 'error')) {
      onSaveToCloudNow();
    } else {
      toggleMenu();
    }
  };

  const statusTooltip =
    syncState.status === 'conflict'
      ? `${statusInfo.label}: クリックして競合を解決`
      : syncState.lastError
        ? `${statusInfo.label}: ${syncState.lastError}`
        : syncState.projectId
          ? `${statusInfo.label} (rev ${syncState.revision ?? 1}) — クリックして同期 / メニュー`
          : user
            ? 'ローカル保存中（クラウド未連携）— クリックしてクラウドへ保存 / 読込'
            : `${statusInfo.label}（サインインでクラウド同期を有効化）`;

  const popoverNode =
    menuOpen && user && typeof document !== 'undefined'
      ? createPortal(
          <>
            {popoverPos.useSheet && (
              <div
                className="cloud-popover-backdrop"
                onClick={() => setMenuOpen(false)}
                aria-hidden="true"
              />
            )}
            <div
              ref={popoverRef}
              className={`cloud-popover ${popoverPos.useSheet ? 'portal-sheet' : 'portal-anchored'}`}
              style={
                popoverPos.useSheet ? undefined : { top: popoverPos.top, right: popoverPos.right }
              }
              role="menu"
            >
              <div className="cloud-popover-header">
                <div className="cloud-popover-header-top">
                  <div className="cloud-popover-user">
                    <strong>{user.name}</strong>
                    <span>{user.email}</span>
                  </div>
                  {popoverPos.useSheet && (
                    <button
                      type="button"
                      className="cloud-mini-refresh"
                      onClick={() => setMenuOpen(false)}
                      aria-label="閉じる"
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>
                {quota && (
                  <div className="cloud-popover-quota">
                    クラウド保存: {quota.usedProjects} / {quota.maxProjects} 件
                  </div>
                )}
              </div>

              <div className="cloud-popover-actions">
                <button
                  type="button"
                  className={`cloud-menu-item ${!syncState.projectId ? 'primary' : ''}`}
                  disabled={busyAction}
                  onClick={() => {
                    setMenuOpen(false);
                    onSaveToCloudNow();
                  }}
                >
                  <CloudUpload size={15} />
                  <span>
                    {syncState.projectId
                      ? '今すぐクラウドへ同期'
                      : 'このプロジェクトをクラウドへ保存'}
                  </span>
                </button>
                {syncState.projectId && (
                  <button
                    type="button"
                    className="cloud-menu-item"
                    disabled={busyAction}
                    onClick={() => {
                      setMenuOpen(false);
                      onSaveAsNewCloudProject();
                    }}
                  >
                    <CopyPlus size={15} />
                    <span>別名でクラウドに新規保存</span>
                  </button>
                )}
                <a href="/" className="cloud-menu-item">
                  <ExternalLink size={15} />
                  <span>ダッシュボードで全件管理</span>
                </a>
              </div>

              <div className="cloud-popover-section">
                <div className="cloud-popover-section-head">
                  <span>
                    <FolderOpen size={13} /> 最近のクラウドプロジェクト
                  </span>
                  <button
                    type="button"
                    className="cloud-mini-refresh"
                    onClick={onRefreshCloudProjects}
                    disabled={loadingCloudList}
                    aria-label="一覧を再読み込み"
                  >
                    <RefreshCw size={13} className={loadingCloudList ? 'cloud-spin' : ''} />
                  </button>
                </div>
                {loadingCloudList && cloudProjects.length === 0 ? (
                  <div className="cloud-popover-empty">読み込み中...</div>
                ) : cloudProjects.length === 0 ? (
                  <div className="cloud-popover-empty">保存されたプロジェクトはありません</div>
                ) : (
                  <div className="cloud-project-list">
                    {cloudProjects.slice(0, 6).map((p) => {
                      const active = p.id === syncState.projectId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className={`cloud-project-item ${active ? 'active' : ''}`}
                          disabled={busyAction}
                          onClick={() => {
                            setMenuOpen(false);
                            onOpenCloudProject(p.id);
                          }}
                        >
                          <span className="cloud-project-item-name">{p.name}</span>
                          <span className="cloud-project-item-meta">
                            rev {p.revision} · {formatDateTime(p.updatedAt)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="cloud-popover-footer">
                <button
                  type="button"
                  className="cloud-menu-item danger"
                  disabled={busyAction}
                  onClick={() => {
                    setMenuOpen(false);
                    onSignOut();
                  }}
                >
                  <LogOut size={15} />
                  <span>ログアウト</span>
                </button>
              </div>
            </div>
          </>,
          document.body,
        )
      : null;

  return (
    <div className="cloud-sync-controls" ref={controlsRef}>
      <button
        type="button"
        className={`icon-btn cloud-status-pill tone-${statusInfo.tone}`}
        onClick={handleStatusClick}
        disabled={busyAction}
        data-tooltip={menuOpen ? undefined : statusTooltip}
        data-tooltip-align="right"
        aria-label={statusTooltip}
      >
        {renderStatusIcon()}
        {showUnlinkedBadge && <span className="cloud-unlinked-dot" aria-hidden="true" />}
      </button>

      {!authChecked ? null : !user ? (
        <a
          href="/"
          className="icon-btn cloud-login-link"
          data-tooltip="サインイン（クラウド同期を有効化）"
          data-tooltip-align="right"
          aria-label="サインイン"
        >
          <LogIn size={15} />
        </a>
      ) : (
        <div className="cloud-account-wrap">
          <button
            type="button"
            className="icon-btn cloud-account-btn"
            onClick={toggleMenu}
            data-tooltip={menuOpen ? undefined : `アカウント: ${user.name}`}
            data-tooltip-align="right"
            aria-label={`アカウントメニュー (${user.name})`}
            aria-expanded={menuOpen}
          >
            {user.image ? (
              <img src={user.image} alt="" className="cloud-avatar" />
            ) : (
              <span className="cloud-avatar-fallback">
                {(user.name || user.email || '?').slice(0, 1).toUpperCase()}
              </span>
            )}
          </button>
        </div>
      )}

      {popoverNode}
    </div>
  );
};

export const CloudConflictModal: React.FC<{
  conflict: CloudConflictInfo;
  currentProjectName: string;
  busy: boolean;
  onResolve: (choice: ConflictResolutionChoice, newName?: string) => void;
  onClose: () => void;
}> = ({ conflict, currentProjectName, busy, onResolve, onClose }) => {
  const [copyName, setCopyName] = useState(`${currentProjectName || 'Project'} (Copy)`);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card cloud-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <AlertTriangle size={17} style={{ color: '#f87171' }} />
            <span>クラウド同期の競合が検知されました</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <p className="cloud-modal-lead">
            別の端末またはタブで、このプロジェクトの新しいリビジョンが保存されています。
            データ消失を防ぐため自動保存を一時停止しました。どちらを優先するか選択してください。
          </p>
          <div className="cloud-conflict-meta">
            <div>
              <strong>この端末の基準リビジョン:</strong> rev {conflict.localRevision}
            </div>
            <div>
              <strong>クラウド最新版:</strong> rev {conflict.serverProject.revision}（更新:{' '}
              {formatDateTime(conflict.serverProject.updatedAt)}）
            </div>
          </div>

          <div className="cloud-choice-stack">
            <button
              type="button"
              className="cloud-choice-btn"
              disabled={busy}
              onClick={() => onResolve('load_cloud')}
            >
              <strong>1. クラウドの最新版を読み込む</strong>
              <span>
                この端末の未保存変更を破棄し、クラウド最新版 (rev {conflict.serverProject.revision})
                を開きます。
              </span>
            </button>

            <button
              type="button"
              className="cloud-choice-btn warn"
              disabled={busy}
              onClick={() => onResolve('overwrite_cloud')}
            >
              <strong>2. この端末の内容でクラウドを上書き</strong>
              <span>現在開いている編集内容でクラウド最新版を上書き保存します。</span>
            </button>

            <div className="cloud-choice-copy-box">
              <div className="cloud-choice-copy-label">
                <strong>3. 別名でクラウドに新規保存（安全・両方残す）</strong>
                <span>
                  クラウドの元データはそのまま残し、この端末の編集を別プロジェクトとして保存します。
                </span>
              </div>
              <div className="cloud-choice-copy-row">
                <input
                  type="text"
                  className="cloud-copy-input"
                  value={copyName}
                  onChange={(e) => setCopyName(e.target.value)}
                  placeholder="新規プロジェクト名"
                />
                <button
                  type="button"
                  className="pill-btn active-blue"
                  disabled={busy || !copyName.trim()}
                  onClick={() => onResolve('save_as_new', copyName.trim())}
                >
                  別名で保存
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onClose} disabled={busy}>
            後で決める
          </button>
        </div>
      </div>
    </div>
  );
};
