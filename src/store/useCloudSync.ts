import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildProjectSearchUrl,
  CloudAppType,
  CloudProjectMeta,
  CloudQuota,
  CloudSyncState,
  CloudUser,
  ConflictResolutionChoice,
  createCloudApiClient,
  createSyncController,
  parseProjectIdFromSearch,
  SyncController,
} from '../core/cloudSync';

export interface UseCloudSyncOptions<T> {
  appType: CloudAppType;
  project: T;
  projectName: string;
  onApplyRemoteProject: (data: T, meta: CloudProjectMeta) => void;
  onNotify: (msg: string) => void;
}

export interface UseCloudSyncReturn {
  authChecked: boolean;
  user: CloudUser | null;
  quota: CloudQuota | null;
  syncState: CloudSyncState;
  cloudProjects: CloudProjectMeta[];
  loadingCloudList: boolean;
  busyAction: boolean;
  refreshCloudProjects: () => Promise<void>;
  saveToCloudNow: () => Promise<boolean>;
  saveAsNewCloudProject: (nameOverride?: string) => Promise<void>;
  openCloudProject: (projectId: string) => Promise<void>;
  resolveConflict: (choice: ConflictResolutionChoice, newName?: string) => Promise<void>;
  detachToLocal: () => void;
  signOut: () => Promise<void>;
}

const INITIAL_SYNC_STATE: CloudSyncState = {
  status: 'local',
  projectId: null,
  projectName: null,
  revision: null,
  dirty: false,
  lastSyncedAt: null,
  lastError: null,
  conflict: null,
};

function replaceBrowserProjectUrl(projectId: string | null) {
  if (typeof window === 'undefined') return;
  try {
    const nextUrl = buildProjectSearchUrl(
      window.location.pathname,
      window.location.search,
      window.location.hash,
      projectId,
    );
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // ignore history restrictions
  }
}

export function useCloudSync<T>({
  appType,
  project,
  projectName,
  onApplyRemoteProject,
  onNotify,
}: UseCloudSyncOptions<T>): UseCloudSyncReturn {
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<CloudUser | null>(null);
  const [quota, setQuota] = useState<CloudQuota | null>(null);
  const [syncState, setSyncState] = useState<CloudSyncState>(INITIAL_SYNC_STATE);
  const [cloudProjects, setCloudProjects] = useState<CloudProjectMeta[]>([]);
  const [loadingCloudList, setLoadingCloudList] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const projectRef = useRef(project);
  projectRef.current = project;
  const projectNameRef = useRef(projectName);
  projectNameRef.current = projectName;
  const applyRemoteRef = useRef(onApplyRemoteProject);
  applyRemoteRef.current = onApplyRemoteProject;
  const notifyRef = useRef(onNotify);
  notifyRef.current = onNotify;
  const suppressNextEditRef = useRef(false);
  const mountedRef = useRef(true);

  const apiRef = useRef(createCloudApiClient());
  const controllerRef = useRef<SyncController<T> | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = createSyncController<T>({
      appType,
      api: apiRef.current,
      debounceMs: 2500,
      getCurrentPayload: () => ({
        name: projectNameRef.current || 'Untitled Project',
        data: projectRef.current,
      }),
      isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
      onStateChange: (next) => {
        if (mountedRef.current) setSyncState(next);
      },
      onApplyRemote: (data, meta) => {
        suppressNextEditRef.current = true;
        applyRemoteRef.current(data, meta);
        replaceBrowserProjectUrl(meta.id);
        notifyRef.current(`クラウド最新版 (rev ${meta.revision}) を読み込みました`);
      },
      onQuotaUpdate: (q) => {
        if (mountedRef.current && q) setQuota(q);
      },
    });
  }

  const refreshCloudProjects = useCallback(async () => {
    setLoadingCloudList(true);
    const res = await apiRef.current.listProjects(appType);
    if (!mountedRef.current) return;
    setLoadingCloudList(false);
    if (res.ok) {
      setCloudProjects(res.data.projects);
      if (res.data.quota) setQuota(res.data.quota);
    }
  }, [appType]);

  const loadCloudProjectById = useCallback(async (projectId: string, silentError = false) => {
    const controller = controllerRef.current!;
    controller.setLoading(projectId);
    const res = await apiRef.current.getProject<T>(projectId);
    if (!mountedRef.current) return false;
    if (!res.ok) {
      controller.detachToLocal();
      if (!silentError) {
        notifyRef.current(`クラウドプロジェクトの読込に失敗しました: ${res.message}`);
      }
      return false;
    }
    suppressNextEditRef.current = true;
    applyRemoteRef.current(res.data.data, res.data.project);
    controller.attachCloudProject(res.data.project, JSON.stringify(res.data.data));
    replaceBrowserProjectUrl(res.data.project.id);
    notifyRef.current(`クラウドプロジェクト「${res.data.project.name}」を開きました`);
    return true;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controller = controllerRef.current!;

    void (async () => {
      const urlProjectId =
        typeof window !== 'undefined' ? parseProjectIdFromSearch(window.location.search) : null;

      const meRes = await apiRef.current.fetchMe();
      if (!mountedRef.current) return;

      if (!meRes.ok) {
        setAuthChecked(true);
        if (urlProjectId) {
          notifyRef.current('オフラインのためローカル保存データで起動しました');
        }
        return;
      }

      const currentUser = meRes.data.user;
      setUser(currentUser);
      setQuota(meRes.data.quota);
      setAuthChecked(true);

      if (!currentUser) {
        if (urlProjectId) {
          notifyRef.current(
            'クラウドプロジェクトを開くにはダッシュボード (/) からサインインしてください',
          );
        }
        return;
      }

      if (urlProjectId) {
        await loadCloudProjectById(urlProjectId);
      }
    })();

    const onOnline = () => {
      void controller.handleOnline();
    };
    const onOffline = () => {
      controller.handleOffline();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void controller.checkRemoteRevision();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      mountedRef.current = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      controller.dispose();
    };
  }, [loadCloudProjectById]);

  const isFirstRenderRef = useRef(true);
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    if (suppressNextEditRef.current) {
      suppressNextEditRef.current = false;
      return;
    }
    controllerRef.current?.notifyLocalEdit(JSON.stringify(project));
  }, [project]);

  const saveToCloudNow = useCallback(async (): Promise<boolean> => {
    if (!user) {
      notifyRef.current('クラウド保存するにはダッシュボード (/) からサインインしてください');
      return false;
    }
    const controller = controllerRef.current!;
    setBusyAction(true);
    try {
      if (controller.getState().projectId) {
        const res = await controller.flush();
        if (res.ok) {
          notifyRef.current(`クラウドへ保存しました (rev ${res.data.project.revision})`);
          return true;
        }
        if (res.kind !== 'conflict') {
          notifyRef.current(res.message);
        }
        return false;
      } else {
        const res = await controller.saveAsNewCloudProject();
        if (res.ok) {
          replaceBrowserProjectUrl(res.data.project.id);
          notifyRef.current(`「${res.data.project.name}」をクラウドへ保存しました`);
          return true;
        }
        notifyRef.current(res.message);
        return false;
      }
    } finally {
      if (mountedRef.current) setBusyAction(false);
    }
  }, [user]);

  const saveAsNewCloudProject = useCallback(
    async (nameOverride?: string) => {
      if (!user) {
        notifyRef.current('クラウド保存するにはダッシュボード (/) からサインインしてください');
        return;
      }
      setBusyAction(true);
      try {
        const res = await controllerRef.current!.saveAsNewCloudProject(nameOverride);
        if (res.ok) {
          replaceBrowserProjectUrl(res.data.project.id);
          notifyRef.current(`別名「${res.data.project.name}」でクラウドへ新規保存しました`);
        } else {
          notifyRef.current(res.message);
        }
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [user],
  );

  const openCloudProject = useCallback(
    async (projectId: string) => {
      setBusyAction(true);
      try {
        await loadCloudProjectById(projectId);
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [loadCloudProjectById],
  );

  const resolveConflict = useCallback(
    async (choice: ConflictResolutionChoice, newName?: string) => {
      setBusyAction(true);
      try {
        const res = await controllerRef.current!.resolveConflict(choice, newName);
        if (res.ok) {
          if (choice === 'save_as_new') {
            replaceBrowserProjectUrl(res.data.project.id);
            notifyRef.current(`「${res.data.project.name}」としてクラウドへ新規保存しました`);
          } else if (choice === 'overwrite_cloud') {
            notifyRef.current(
              `この端末の内容でクラウドを上書きしました (rev ${res.data.project.revision})`,
            );
          }
        } else {
          notifyRef.current(res.message);
        }
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [],
  );

  const detachToLocal = useCallback(() => {
    controllerRef.current?.detachToLocal();
    replaceBrowserProjectUrl(null);
  }, []);

  const signOut = useCallback(async () => {
    setBusyAction(true);
    try {
      await apiRef.current.signOut();
      if (!mountedRef.current) return;
      setUser(null);
      setQuota(null);
      setCloudProjects([]);
      controllerRef.current?.detachToLocal();
      replaceBrowserProjectUrl(null);
      notifyRef.current('ログアウトしました（ローカル編集はそのまま継続できます）');
    } finally {
      if (mountedRef.current) setBusyAction(false);
    }
  }, []);

  return {
    authChecked,
    user,
    quota,
    syncState,
    cloudProjects,
    loadingCloudList,
    busyAction,
    refreshCloudProjects,
    saveToCloudNow,
    saveAsNewCloudProject,
    openCloudProject,
    resolveConflict,
    detachToLocal,
    signOut,
  };
}
