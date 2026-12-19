/**
 * DOM-independent Cloud Sync client and debounced state machine for SchaltFlow editors.
 * Communicates strictly with same-origin SchaltFlow Hub endpoints (/api/me, /api/projects/*, /api/auth/*).
 */

export type CloudAppType = 'logic' | 'analog' | 'digital';

export interface CloudUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

export interface CloudQuota {
  usedProjects: number;
  maxProjects: number;
  usedRawBytes: number;
  usedGzipBytes: number;
  maxTotalRawBytes: number;
  maxTotalGzipBytes?: number;
  maxProjectRawBytes: number;
  maxProjectGzipBytes: number;
}

export interface CloudProjectMeta {
  id: string;
  appType: CloudAppType;
  name: string;
  revision: number;
  contentSha256: string;
  rawBytes: number;
  gzipBytes: number;
  createdAt: number;
  updatedAt: number;
}

export type CloudSyncStatus =
  | 'local'
  | 'loading'
  | 'synced'
  | 'dirty'
  | 'saving'
  | 'offline'
  | 'conflict'
  | 'error';

export type CloudErrorKind =
  | 'offline'
  | 'unauthorized'
  | 'not_found'
  | 'conflict'
  | 'quota'
  | 'too_large'
  | 'error';

export type CloudApiResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: CloudErrorKind;
      status: number;
      message: string;
      serverProject?: CloudProjectMeta;
    };

export interface CloudConflictInfo {
  projectId: string;
  localRevision: number;
  serverProject: CloudProjectMeta;
}

export type ConflictResolutionChoice = 'load_cloud' | 'overwrite_cloud' | 'save_as_new';

export interface CloudSyncState {
  status: CloudSyncStatus;
  projectId: string | null;
  projectName: string | null;
  revision: number | null;
  dirty: boolean;
  lastSyncedAt: number | null;
  lastError: string | null;
  conflict: CloudConflictInfo | null;
}

export interface CloudApiClient {
  fetchMe: () => Promise<CloudApiResult<{ user: CloudUser | null; quota: CloudQuota | null }>>;
  listProjects: (
    appType: CloudAppType,
  ) => Promise<CloudApiResult<{ projects: CloudProjectMeta[]; quota: CloudQuota | null }>>;
  getProject: <T>(
    projectId: string,
  ) => Promise<CloudApiResult<{ project: CloudProjectMeta; data: T }>>;
  createProject: <T>(params: {
    appType: CloudAppType;
    name: string;
    data: T;
  }) => Promise<CloudApiResult<{ project: CloudProjectMeta; quota: CloudQuota | null }>>;
  updateProject: <T>(
    projectId: string,
    params: {
      name?: string;
      data: T;
      expectedRevision?: number;
    },
  ) => Promise<
    CloudApiResult<{ project: CloudProjectMeta; skipped: boolean; quota: CloudQuota | null }>
  >;
  signOut: () => Promise<CloudApiResult<{ success: boolean }>>;
}

export function parseProjectIdFromSearch(search: string): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const raw = params.get('project');
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildProjectSearchUrl(
  pathname: string,
  search: string,
  hash: string,
  projectId: string | null,
): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (projectId && projectId.trim()) {
    params.set('project', projectId.trim());
  } else {
    params.delete('project');
  }
  const nextSearch = params.toString();
  const normalizedHash = hash ? (hash.startsWith('#') ? hash : `#${hash}`) : '';
  return `${pathname}${nextSearch ? `?${nextSearch}` : ''}${normalizedHash}`;
}

export function shouldShowUnlinkedCloudBadge(params: {
  userLoggedIn: boolean;
  linkedProjectId: string | null;
  status: CloudSyncStatus;
}): boolean {
  return params.userLoggedIn && params.linkedProjectId === null && params.status === 'local';
}

export function formatSyncStatusLabel(status: CloudSyncStatus): {
  label: string;
  tone: 'neutral' | 'green' | 'blue' | 'amber' | 'red';
} {
  switch (status) {
    case 'local':
      return { label: 'ローカル保存', tone: 'neutral' };
    case 'loading':
      return { label: '読込中...', tone: 'blue' };
    case 'synced':
      return { label: '同期済み', tone: 'green' };
    case 'dirty':
      return { label: '未保存', tone: 'blue' };
    case 'saving':
      return { label: '保存中...', tone: 'blue' };
    case 'offline':
      return { label: 'オフライン', tone: 'amber' };
    case 'conflict':
      return { label: '競合あり', tone: 'red' };
    case 'error':
      return { label: '同期エラー', tone: 'red' };
  }
}

async function safeParseJson(res: Response): Promise<Record<string, unknown> | null> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function classifyHttpError(
  status: number,
  body: Record<string, unknown> | null,
): {
  kind: CloudErrorKind;
  message: string;
  serverProject?: CloudProjectMeta;
} {
  const msg =
    typeof body?.error === 'string' && body.error.trim()
      ? body.error
      : `クラウド通信エラー (HTTP ${status})`;
  const serverProject =
    body && typeof body.serverProject === 'object' && body.serverProject !== null
      ? (body.serverProject as CloudProjectMeta)
      : undefined;

  if (status === 401) return { kind: 'unauthorized', message: msg };
  if (status === 404) return { kind: 'not_found', message: msg };
  if (status === 409) return { kind: 'conflict', message: msg, serverProject };
  if (status === 413) return { kind: 'too_large', message: msg };
  if (status === 403) return { kind: 'quota', message: msg };
  return { kind: 'error', message: msg };
}

export function createCloudApiClient(fetchImpl: typeof fetch = fetch): CloudApiClient {
  async function requestJson<T>(
    url: string,
    init: RequestInit,
    options?: { allowNonJsonFallback?: T },
  ): Promise<CloudApiResult<T>> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
      });
    } catch {
      return {
        ok: false,
        kind: 'offline',
        status: 0,
        message: 'オフラインのためクラウドに接続できません。',
      };
    }

    const body = await safeParseJson(res);
    if (!res.ok) {
      const classified = classifyHttpError(res.status, body);
      return {
        ok: false,
        kind: classified.kind,
        status: res.status,
        message: classified.message,
        serverProject: classified.serverProject,
      };
    }

    if (body === null) {
      if (options?.allowNonJsonFallback !== undefined) {
        return { ok: true, data: options.allowNonJsonFallback };
      }
      return {
        ok: false,
        kind: 'error',
        status: res.status,
        message: 'クラウド API 応答の形式が不正です。',
      };
    }

    return { ok: true, data: body as unknown as T };
  }

  return {
    fetchMe() {
      return requestJson<{ user: CloudUser | null; quota: CloudQuota | null }>(
        '/api/me',
        { method: 'GET' },
        { allowNonJsonFallback: { user: null, quota: null } },
      );
    },

    listProjects(appType) {
      return requestJson<{ projects: CloudProjectMeta[]; quota: CloudQuota | null }>(
        `/api/projects?app=${encodeURIComponent(appType)}`,
        { method: 'GET' },
      );
    },

    getProject<T>(projectId: string) {
      return requestJson<{ project: CloudProjectMeta; data: T }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
        { method: 'GET' },
      );
    },

    createProject<T>(params: { appType: CloudAppType; name: string; data: T }) {
      return requestJson<{ project: CloudProjectMeta; quota: CloudQuota | null }>('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
    },

    updateProject<T>(
      projectId: string,
      params: { name?: string; data: T; expectedRevision?: number },
    ) {
      return requestJson<{
        project: CloudProjectMeta;
        skipped: boolean;
        quota: CloudQuota | null;
      }>(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
    },

    async signOut() {
      const res = await requestJson<Record<string, unknown>>(
        '/api/auth/sign-out',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
        { allowNonJsonFallback: { success: true } },
      );
      if (!res.ok) return res;
      return { ok: true, data: { success: true } };
    },
  };
}

export interface SyncControllerOptions<T> {
  appType: CloudAppType;
  api: CloudApiClient;
  debounceMs?: number;
  getCurrentPayload: () => { name: string; data: T };
  isOnline: () => boolean;
  onStateChange?: (state: CloudSyncState) => void;
  onApplyRemote?: (data: T, meta: CloudProjectMeta) => void;
  onQuotaUpdate?: (quota: CloudQuota | null) => void;
}

export interface SyncController<T> {
  getState: () => CloudSyncState;
  attachCloudProject: (meta: CloudProjectMeta, syncedFingerprint: string) => void;
  detachToLocal: () => void;
  setLoading: (projectId: string) => void;
  notifyLocalEdit: (fingerprint: string) => void;
  flush: () => Promise<CloudApiResult<{ project: CloudProjectMeta }>>;
  handleOnline: () => Promise<void>;
  handleOffline: () => void;
  checkRemoteRevision: () => Promise<'noop' | 'updated' | 'conflict' | 'error'>;
  resolveConflict: (
    choice: ConflictResolutionChoice,
    newName?: string,
  ) => Promise<CloudApiResult<{ project: CloudProjectMeta; data?: T }>>;
  saveAsNewCloudProject: (
    nameOverride?: string,
  ) => Promise<CloudApiResult<{ project: CloudProjectMeta }>>;
  dispose: () => void;
}

export function createSyncController<T>(options: SyncControllerOptions<T>): SyncController<T> {
  const debounceMs = options.debounceMs ?? 2500;

  let state: CloudSyncState = {
    status: 'local',
    projectId: null,
    projectName: null,
    revision: null,
    dirty: false,
    lastSyncedAt: null,
    lastError: null,
    conflict: null,
  };

  let lastSyncedFingerprint: string | null = null;
  let latestFingerprint: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let savingInFlight = false;
  let pendingSaveAfterFlight = false;
  let disposed = false;

  function emit(patch: Partial<CloudSyncState>) {
    state = { ...state, ...patch };
    if (!disposed) {
      options.onStateChange?.({ ...state });
    }
  }

  function clearDebounce() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function attachCloudProject(meta: CloudProjectMeta, syncedFingerprint: string) {
    clearDebounce();
    lastSyncedFingerprint = syncedFingerprint;
    latestFingerprint = syncedFingerprint;
    pendingSaveAfterFlight = false;
    emit({
      status: 'synced',
      projectId: meta.id,
      projectName: meta.name,
      revision: meta.revision,
      dirty: false,
      lastSyncedAt: meta.updatedAt || Date.now(),
      lastError: null,
      conflict: null,
    });
  }

  function detachToLocal() {
    clearDebounce();
    lastSyncedFingerprint = null;
    latestFingerprint = null;
    pendingSaveAfterFlight = false;
    emit({
      status: 'local',
      projectId: null,
      projectName: null,
      revision: null,
      dirty: false,
      lastSyncedAt: null,
      lastError: null,
      conflict: null,
    });
  }

  function setLoading(projectId: string) {
    clearDebounce();
    emit({
      status: 'loading',
      projectId,
      lastError: null,
      conflict: null,
    });
  }

  async function flush(): Promise<CloudApiResult<{ project: CloudProjectMeta }>> {
    clearDebounce();
    if (!state.projectId || state.revision === null) {
      return {
        ok: false,
        kind: 'error',
        status: 0,
        message: 'クラウドプロジェクトに紐づいていません。',
      };
    }
    if (state.conflict) {
      return {
        ok: false,
        kind: 'conflict',
        status: 409,
        message: '競合が未解決のため自動保存を停止しています。',
        serverProject: state.conflict.serverProject,
      };
    }
    if (!options.isOnline()) {
      emit({ status: 'offline', dirty: true });
      return {
        ok: false,
        kind: 'offline',
        status: 0,
        message: 'オフラインのため保存を保留しています。',
      };
    }
    if (savingInFlight) {
      pendingSaveAfterFlight = true;
      return {
        ok: false,
        kind: 'error',
        status: 0,
        message: '保存処理が進行中です。',
      };
    }

    const projectId = state.projectId;
    const expectedRevision = state.revision;
    const payload = options.getCurrentPayload();
    const sentFingerprint = JSON.stringify(payload.data);

    savingInFlight = true;
    emit({ status: 'saving', lastError: null });

    const res = await options.api.updateProject(projectId, {
      name: payload.name,
      data: payload.data,
      expectedRevision,
    });

    savingInFlight = false;

    if (disposed || state.projectId !== projectId) {
      return res.ok ? { ok: true, data: { project: res.data.project } } : res;
    }

    if (res.ok) {
      options.onQuotaUpdate?.(res.data.quota);
      lastSyncedFingerprint = sentFingerprint;
      const stillDirty = latestFingerprint !== null && latestFingerprint !== sentFingerprint;
      emit({
        status: stillDirty ? 'dirty' : 'synced',
        projectName: res.data.project.name,
        revision: res.data.project.revision,
        dirty: stillDirty,
        lastSyncedAt: res.data.project.updatedAt || Date.now(),
        lastError: null,
        conflict: null,
      });

      if (pendingSaveAfterFlight || stillDirty) {
        pendingSaveAfterFlight = false;
        scheduleFlush();
      }
      return { ok: true, data: { project: res.data.project } };
    }

    pendingSaveAfterFlight = false;

    if (res.kind === 'conflict' && res.serverProject) {
      emit({
        status: 'conflict',
        dirty: true,
        lastError: res.message,
        conflict: {
          projectId,
          localRevision: expectedRevision,
          serverProject: res.serverProject,
        },
      });
    } else if (res.kind === 'offline') {
      emit({
        status: 'offline',
        dirty: true,
        lastError: res.message,
      });
    } else {
      emit({
        status: 'error',
        dirty: true,
        lastError: res.message,
      });
    }

    return res;
  }

  function scheduleFlush() {
    clearDebounce();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flush();
    }, debounceMs);
  }

  function notifyLocalEdit(fingerprint: string) {
    latestFingerprint = fingerprint;
    if (!state.projectId || state.status === 'loading') {
      return;
    }
    if (fingerprint === lastSyncedFingerprint && !state.dirty) {
      return;
    }
    if (state.conflict) {
      emit({ dirty: true });
      return;
    }
    if (!options.isOnline()) {
      clearDebounce();
      emit({ status: 'offline', dirty: true });
      return;
    }
    emit({ status: 'dirty', dirty: true, lastError: null });
    scheduleFlush();
  }

  async function handleOnline() {
    if (!state.projectId) return;
    if (state.conflict) return;
    if (state.dirty || state.status === 'offline') {
      await flush();
    }
  }

  function handleOffline() {
    if (!state.projectId) return;
    clearDebounce();
    if (state.dirty || state.status === 'dirty' || state.status === 'saving') {
      emit({ status: 'offline', dirty: true });
    } else if (state.status === 'synced') {
      emit({ status: 'offline' });
    }
  }

  async function checkRemoteRevision(): Promise<'noop' | 'updated' | 'conflict' | 'error'> {
    if (!state.projectId || state.revision === null || savingInFlight || !options.isOnline()) {
      return 'noop';
    }
    const projectId = state.projectId;
    const localRevision = state.revision;

    const listRes = await options.api.listProjects(options.appType);
    if (!listRes.ok) {
      return 'error';
    }
    options.onQuotaUpdate?.(listRes.data.quota);

    const remoteMeta = listRes.data.projects.find((p) => p.id === projectId);
    if (!remoteMeta || remoteMeta.revision <= localRevision) {
      return 'noop';
    }

    if (state.dirty) {
      clearDebounce();
      emit({
        status: 'conflict',
        lastError: '他端末で新しいリビジョンが保存されています。',
        conflict: {
          projectId,
          localRevision,
          serverProject: remoteMeta,
        },
      });
      return 'conflict';
    }

    const getRes = await options.api.getProject<T>(projectId);
    if (!getRes.ok) {
      return 'error';
    }
    const remoteFp = JSON.stringify(getRes.data.data);
    attachCloudProject(getRes.data.project, remoteFp);
    options.onApplyRemote?.(getRes.data.data, getRes.data.project);
    return 'updated';
  }

  async function resolveConflict(
    choice: ConflictResolutionChoice,
    newName?: string,
  ): Promise<CloudApiResult<{ project: CloudProjectMeta; data?: T }>> {
    const conflict = state.conflict;
    if (!conflict) {
      return { ok: false, kind: 'error', status: 0, message: '解決すべき競合がありません。' };
    }

    clearDebounce();

    if (choice === 'load_cloud') {
      emit({ status: 'loading', lastError: null });
      const res = await options.api.getProject<T>(conflict.projectId);
      if (!res.ok) {
        emit({ status: 'conflict', lastError: res.message });
        return res;
      }
      const fp = JSON.stringify(res.data.data);
      attachCloudProject(res.data.project, fp);
      options.onApplyRemote?.(res.data.data, res.data.project);
      return { ok: true, data: { project: res.data.project, data: res.data.data } };
    }

    if (choice === 'overwrite_cloud') {
      const payload = options.getCurrentPayload();
      const sentFp = JSON.stringify(payload.data);
      emit({ status: 'saving', lastError: null });
      const res = await options.api.updateProject(conflict.projectId, {
        name: payload.name,
        data: payload.data,
        expectedRevision: conflict.serverProject.revision,
      });
      if (!res.ok) {
        if (res.kind === 'conflict' && res.serverProject) {
          emit({
            status: 'conflict',
            lastError: res.message,
            conflict: {
              projectId: conflict.projectId,
              localRevision: conflict.localRevision,
              serverProject: res.serverProject,
            },
          });
        } else {
          emit({ status: 'conflict', lastError: res.message });
        }
        return res;
      }
      options.onQuotaUpdate?.(res.data.quota);
      attachCloudProject(res.data.project, sentFp);
      return { ok: true, data: { project: res.data.project } };
    }

    const payload = options.getCurrentPayload();
    const targetName = (newName?.trim() || `${payload.name || 'Project'} (Copy)`).trim();
    const sentFp = JSON.stringify(payload.data);
    emit({ status: 'saving', lastError: null });
    const res = await options.api.createProject({
      appType: options.appType,
      name: targetName,
      data: payload.data,
    });
    if (!res.ok) {
      emit({ status: 'conflict', lastError: res.message });
      return res;
    }
    options.onQuotaUpdate?.(res.data.quota);
    attachCloudProject(res.data.project, sentFp);
    return { ok: true, data: { project: res.data.project } };
  }

  async function saveAsNewCloudProject(
    nameOverride?: string,
  ): Promise<CloudApiResult<{ project: CloudProjectMeta }>> {
    const payload = options.getCurrentPayload();
    const targetName = (nameOverride?.trim() || payload.name || 'Untitled Project').trim();
    const sentFp = JSON.stringify(payload.data);
    clearDebounce();
    emit({ status: 'saving', lastError: null });
    const res = await options.api.createProject({
      appType: options.appType,
      name: targetName,
      data: payload.data,
    });
    if (!res.ok) {
      emit({
        status: state.projectId ? 'error' : 'local',
        lastError: res.message,
      });
      return res;
    }
    options.onQuotaUpdate?.(res.data.quota);
    attachCloudProject(res.data.project, sentFp);
    return { ok: true, data: { project: res.data.project } };
  }

  function dispose() {
    disposed = true;
    clearDebounce();
  }

  return {
    getState: () => ({ ...state }),
    attachCloudProject,
    detachToLocal,
    setLoading,
    notifyLocalEdit,
    flush,
    handleOnline,
    handleOffline,
    checkRemoteRevision,
    resolveConflict,
    saveAsNewCloudProject,
    dispose,
  };
}
