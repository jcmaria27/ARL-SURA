/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInAnonymously } from 'firebase/auth';
import type { User } from 'firebase/auth';
import {
  Check,
  Cloud,
  CloudOff,
  Copy,
  Database,
  Download,
  FileSearch,
  FileSpreadsheet,
  FolderKey,
  Layers,
  Link2,
  ListChecks,
  Loader2,
  Menu,
  Mic,
  PlaySquare,
  Plus,
  RefreshCw,
  Square,
  Terminal,
  UserPlus,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { auth, testConnection } from './firebase';
import type {
  ActiveView,
  AutomationConfig,
  ConsultationKind,
  ConsultationRecord,
  ConsultationResultStatus,
  DocumentType,
  ResumeRequestPerson,
  SessionEvent,
  WorkerRecord,
} from './types/arl';
import { DEFAULT_AUTOMATION_CONFIG } from './types/arl';
import {
  buildExpectedPdfFilename,
  createSampleRoster,
  sanitizeDocumentNumber,
  sanitizeHttpUrl,
} from './utils/arlFormat';
import {
  downloadControlReportExcel,
  downloadPersonalTemplateExcel,
  mergeWorkerLists,
  parseExcelRosterFile,
} from './utils/excelService';
import {
  DEFAULT_WORKSPACE_ID,
  buildWorkspaceShareUrl,
  clearCloudCache,
  deleteWorkersFromCloud,
  generatePrivateWorkspaceId,
  getWorkerDocId,
  loadArlFileFromCloud,
  loadWorkspaceCloudData,
  persistActiveWorkspaceId,
  replaceWorkersInCloud,
  resolveInitialWorkspaceId,
  sanitizeWorkspaceId,
  saveArlFileToCloud,
  saveWorkerAndConsultationInCloud,
  subscribeToWorkspaceWorkers,
  syncWorkersBatchToCloud,
  upsertWorkerInCloud,
} from './utils/firestoreService';
import { buildExpectedResumeFilename } from './utils/googleDriveService';
import {
  downloadAutomationBundleZip,
  downloadCertificatesZip,
  saveIndividualPdfsToFolderOrDownloads,
} from './utils/playwrightGenerator';
import {
  deleteWorkerVaultPdfs,
  formatPeriodLabel,
  getCurrentPeriod,
  loadAllVaultPdfs,
  savePdfToVault,
} from './utils/pdfVaultDb';
import {
  INITIAL_AUTO_DOWNLOAD_PROGRESS,
  requestSuraCertificateForWorker,
  type AutoDownloadProgress,
} from './utils/suraAutoDownload';
import { RosterView } from './components/RosterView';
import { AssistedQueueView } from './components/AssistedQueueView';
import { ResumesView } from './components/ResumesView';
import { VoiceZipView } from './components/VoiceZipView';
import { AutomationStudioView } from './components/AutomationStudioView';
import { ReportsView } from './components/ReportsView';
import { PersonSearchBar } from './components/PersonSearchBar';
import { AddWorkerModal } from './components/AddWorkerModal';
import { ImportListModal } from './components/ImportListModal';
import { MergePdfView } from './components/MergePdfView';
import { PersonDetailDrawer } from './components/PersonDetailDrawer';

const STORAGE_ROSTER_KEY = 'gestor_arl_sura_roster_v1';
const STORAGE_CONFIG_KEY = 'gestor_arl_sura_config_v1';
const STORAGE_EVENTS_KEY = 'gestor_arl_sura_events_v1';
const STORAGE_CONSULTATIONS_KEY = 'gestor_arl_sura_consultations_v1';

function getRosterStorageKey(workspaceId: string): string {
  return `gestor_arl_sura_roster_v2_${workspaceId}`;
}

function getConsultationsStorageKey(workspaceId: string): string {
  return `gestor_arl_sura_consultations_v2_${workspaceId}`;
}

const VIEW_META: Record<ActiveView, { label: string; breadcrumb: string }> = {
  roster: { label: 'Listado de Personal', breadcrumb: 'Listado de Personal' },
  queue: { label: 'Cola Asistida SURA', breadcrumb: 'Cola Asistida SURA' },
  merge_pdf: { label: 'Unir PDF', breadcrumb: 'Unir PDF (Estudio de Combinación)' },
  resumes: { label: 'Hojas de Vida', breadcrumb: 'Buscador de Hojas de Vida' },
  voice_zip: { label: 'Empaquetar por Voz', breadcrumb: 'Empaquetar por Voz (Bóveda Mensual)' },
  automation: { label: 'Script Playwright', breadcrumb: 'Automatización Playwright' },
  reports: { label: 'Reportes y ZIP', breadcrumb: 'Reportes y Exportación' },
};

function loadSavedRoster(workspaceId: string): WorkerRecord[] {
  try {
    const scopedRaw = localStorage.getItem(getRosterStorageKey(workspaceId));
    const raw =
      scopedRaw ?? (workspaceId === DEFAULT_WORKSPACE_ID ? localStorage.getItem(STORAGE_ROSTER_KEY) : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WorkerRecord[]) : [];
  } catch {
    return [];
  }
}

function loadSavedConfig(): AutomationConfig {
  try {
    const raw = localStorage.getItem(STORAGE_CONFIG_KEY);
    if (!raw) return DEFAULT_AUTOMATION_CONFIG;
    const parsed = JSON.parse(raw) as Partial<AutomationConfig>;
    return {
      ...DEFAULT_AUTOMATION_CONFIG,
      ...parsed,
      selectors: {
        ...DEFAULT_AUTOMATION_CONFIG.selectors,
        ...(parsed.selectors ?? {}),
      },
    };
  } catch {
    return DEFAULT_AUTOMATION_CONFIG;
  }
}

function loadSavedEvents(): SessionEvent[] {
  try {
    const raw = localStorage.getItem(STORAGE_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SessionEvent[]) : [];
  } catch {
    return [];
  }
}

function loadSavedConsultations(workspaceId: string): ConsultationRecord[] {
  try {
    const scopedRaw = localStorage.getItem(getConsultationsStorageKey(workspaceId));
    const raw =
      scopedRaw ??
      (workspaceId === DEFAULT_WORKSPACE_ID ? localStorage.getItem(STORAGE_CONSULTATIONS_KEY) : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ConsultationRecord[]) : [];
  } catch {
    return [];
  }
}

function mergeLocalAndCloudWorkers(
  localWorkers: WorkerRecord[],
  cloudWorkers: WorkerRecord[],
): { merged: WorkerRecord[]; toPushToCloud: WorkerRecord[] } {
  const byDoc = new Map<string, WorkerRecord>();
  const cloudDocs = new Set<string>();

  for (const cw of cloudWorkers) {
    const key = sanitizeDocumentNumber(cw.documento) || cw.id;
    byDoc.set(key, cw);
    cloudDocs.add(key);
  }

  const toPushToCloud: WorkerRecord[] = [];

  for (const lw of localWorkers) {
    const key = sanitizeDocumentNumber(lw.documento) || lw.id;
    const existingCloud = byDoc.get(key);
    if (!existingCloud) {
      byDoc.set(key, lw);
      toPushToCloud.push(lw);
      continue;
    }

    const localTime = new Date(lw.updatedAt || 0).getTime();
    const cloudTime = new Date(existingCloud.updatedAt || 0).getTime();
    if (localTime > cloudTime) {
      const winner: WorkerRecord = {
        ...existingCloud,
        ...lw,
        id: existingCloud.id,
        arlVersion: Math.max(lw.arlVersion ?? 0, existingCloud.arlVersion ?? 0) || undefined,
      };
      byDoc.set(key, winner);
      toPushToCloud.push(winner);
    }
  }

  const merged = Array.from(byDoc.values()).sort(
    (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  );

  return { merged, toPushToCloud };
}

export default function App() {
  const [workspaceId, setWorkspaceId] = useState<string>(() => resolveInitialWorkspaceId());
  const [activeView, setActiveView] = useState<ActiveView>('roster');
  const [workers, setWorkers] = useState<WorkerRecord[]>(() =>
    loadSavedRoster(resolveInitialWorkspaceId()),
  );
  const [config, setConfig] = useState<AutomationConfig>(() => loadSavedConfig());
  const [activeWorkerId, setActiveWorkerId] = useState<string | null>(null);
  const [consultedWorkerId, setConsultedWorkerId] = useState<string | null>(null);
  const [pdfFiles, setPdfFiles] = useState<Map<string, File>>(() => new Map());
  const [hvFiles, setHvFiles] = useState<Map<string, File>>(() => new Map());
  const [events, setEvents] = useState<SessionEvent[]>(() => loadSavedEvents());
  const [consultations, setConsultations] = useState<ConsultationRecord[]>(() =>
    loadSavedConsultations(resolveInitialWorkspaceId()),
  );
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [autoProgress, setAutoProgress] = useState<AutoDownloadProgress>(
    INITIAL_AUTO_DOWNLOAD_PROGRESS,
  );
  const [includeNonAffiliatedPdf, setIncludeNonAffiliatedPdf] = useState(false);
  const [singleDownloadingId, setSingleDownloadingId] = useState<string | null>(null);
  const [rosterSearch, setRosterSearch] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addModalInitialQuery, setAddModalInitialQuery] = useState('');
  const [importModalOpen, setImportModalOpen] = useState(false);

  // Firebase Anonymous Auth + Shared Workspace Sync State
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isInitialCloudLoading, setIsInitialCloudLoading] = useState(false);
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [isConnectingCloud, setIsConnectingCloud] = useState(false);
  const [cloudAuthError, setCloudAuthError] = useState<string | null>(null);
  const [loadingCloudPdfId, setLoadingCloudPdfId] = useState<string | null>(null);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const [showWorkspaceSwitcher, setShowWorkspaceSwitcher] = useState(false);
  const [workspaceInput, setWorkspaceInput] = useState('');

  const cancelAutoRef = useRef(false);
  const workersRef = useRef<WorkerRecord[]>(workers);
  workersRef.current = workers;
  const pdfFilesRef = useRef<Map<string, File>>(pdfFiles);
  pdfFilesRef.current = pdfFiles;
  const cloudUserRef = useRef<User | null>(cloudUser);
  cloudUserRef.current = cloudUser;
  const workspaceIdRef = useRef<string>(workspaceId);
  workspaceIdRef.current = workspaceId;
  const hydratingDocsRef = useRef<Set<string>>(new Set());
  const anonAttemptedRef = useRef(false);

  const existingLists = useMemo(() => {
    const set = new Set<string>();
    for (const w of workers) {
      if (w.lista?.trim()) set.add(w.lista.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [workers]);

  const consultedWorker = useMemo(
    () => (consultedWorkerId ? workers.find((w) => w.id === consultedWorkerId) ?? null : null),
    [consultedWorkerId, workers],
  );

  const showNotice = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setNotice({ tone, text });
  }, []);

  const reportCloudError = useCallback(
    (context: string, err: unknown) => {
      const raw = err instanceof Error ? err.message : String(err ?? '');
      let detail = 'Error de conexión o permisos al guardar en Firestore.';
      if (raw.includes('Quota exceeded') || raw.includes('resource-exhausted')) {
        detail = 'Se alcanzó el límite diario de cuota de Firestore. Intenta nuevamente mañana.';
      } else if (
        raw.includes('operation-not-allowed') ||
        raw.includes('admin-restricted-operation')
      ) {
        detail =
          'El inicio de sesión anónimo está desactivado en Firebase Console. Habilítalo en Authentication → Sign-in method → Anónimo.';
      } else if (raw.includes('permission-denied') || raw.includes('PERMISSION_DENIED')) {
        detail =
          'Permiso denegado en Firestore. Verifica que las reglas actualizadas estén publicadas y el acceso anónimo habilitado.';
      } else if (raw && !raw.startsWith('{')) {
        detail = raw;
      }
      showNotice(`${context}: ${detail}`, 'error');
    },
    [showNotice],
  );

  const logEvent = useCallback((action: string, detail: string) => {
    setEvents((prev) => [
      {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        action,
        detail,
      },
      ...prev.slice(0, 99),
    ]);
  }, []);

  const rehydrateVaultForWorkers = useCallback(async (targetWorkers: WorkerRecord[]) => {
    const { arlFiles, hvFiles: storedHv, periods } = await loadAllVaultPdfs(targetWorkers);
    const mergedArl = new Map(pdfFilesRef.current);
    for (const [id, file] of arlFiles.entries()) {
      if (!mergedArl.has(id)) {
        mergedArl.set(id, file);
      }
    }
    setPdfFiles(mergedArl);
    setHvFiles((prev) => {
      const next = new Map(prev);
      for (const [id, file] of storedHv.entries()) {
        if (!next.has(id)) {
          next.set(id, file);
        }
      }
      return next;
    });
    if (arlFiles.size > 0 || storedHv.size > 0) {
      setWorkers((prev) =>
        prev.map((w) => {
          const arl = arlFiles.get(w.id);
          const hv = storedHv.get(w.id);
          const period = periods.get(w.id);
          if (!arl && !hv) return w;
          return {
            ...w,
            pdfFileName: w.pdfFileName || (arl ? arl.name : undefined),
            pdfSize: w.pdfSize || (arl ? arl.size : undefined),
            arlPeriod: w.arlPeriod || period,
            hvFileName: w.hvFileName || (hv ? hv.name : undefined),
            hvSize: w.hvSize || (hv ? hv.size : undefined),
          };
        }),
      );
    }
    return mergedArl;
  }, []);

  const hydrateMissingArlPdfsFromCloud = useCallback(
    async (
      activeWorkspaceId: string,
      targetWorkers: WorkerRecord[],
      existingMap?: Map<string, File>,
    ): Promise<Map<string, File>> => {
      const currentMap = new Map(existingMap ?? pdfFilesRef.current);
      const missing = targetWorkers.filter(
        (w) => Boolean(w.pdfFileName) && !currentMap.has(w.id),
      );
      if (missing.length === 0) return currentMap;

      const batchConcurrency = 4;
      for (let i = 0; i < missing.length; i += batchConcurrency) {
        const slice = missing.slice(i, i + batchConcurrency);
        await Promise.all(
          slice.map(async (worker) => {
            const docKey = `${activeWorkspaceId}:${getWorkerDocId(worker.documento, worker.id)}`;
            if (hydratingDocsRef.current.has(docKey)) return;
            hydratingDocsRef.current.add(docKey);
            try {
              const cloudPdf = await loadArlFileFromCloud(activeWorkspaceId, worker);
              if (cloudPdf) {
                currentMap.set(worker.id, cloudPdf.file);
                setPdfFiles((prev) => {
                  const next = new Map(prev);
                  next.set(worker.id, cloudPdf.file);
                  return next;
                });
                await savePdfToVault(
                  worker.id,
                  'arl',
                  cloudPdf.file,
                  cloudPdf.fileName,
                  cloudPdf.period || worker.arlPeriod || getCurrentPeriod(),
                  worker.documento,
                );
              }
            } catch {
              // Individual missing/unreachable PDF does not block others
            } finally {
              hydratingDocsRef.current.delete(docKey);
            }
          }),
        );
      }

      return currentMap;
    },
    [],
  );

  const connectAnonymousCloud = useCallback(async () => {
    setIsConnectingCloud(true);
    setCloudAuthError(null);
    try {
      await signInAnonymously(auth);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err ?? '');
      if (raw.includes('operation-not-allowed') || raw.includes('admin-restricted-operation')) {
        setCloudAuthError(
          'Activa el proveedor "Anónimo" en Firebase Console → Authentication → Sign-in method para habilitar el guardado online sin cuenta de Google.',
        );
      } else {
        setCloudAuthError(
          'No se pudo iniciar la sesión anónima en Firestore. Revisa la conexión e intenta de nuevo.',
        );
      }
      setAuthReady(true);
      setIsInitialCloudLoading(false);
    } finally {
      setIsConnectingCloud(false);
    }
  }, []);

  // Validate Firestore connection on startup & automatically establish anonymous Firebase session
  useEffect(() => {
    void testConnection();
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (user) {
        setCloudUser(user);
        setCloudAuthError(null);
        setAuthReady(true);
        return;
      }

      setCloudUser(null);
      clearCloudCache();

      if (!anonAttemptedRef.current) {
        anonAttemptedRef.current = true;
        void connectAnonymousCloud();
      } else {
        setAuthReady(true);
        setIsInitialCloudLoading(false);
      }
    });
    return unsubscribe;
  }, [connectAnonymousCloud]);

  // Rehydrate saved monthly ARL & HV PDFs from IndexedDB vault on startup
  useEffect(() => {
    void rehydrateVaultForWorkers(workersRef.current);
  }, [rehydrateVaultForWorkers]);

  // Sync with shared Firestore workspace automatically (no Google login required)
  const syncWithCloudNow = useCallback(
    async (user: User, activeWorkspaceId: string, silent = false) => {
      setIsCloudSyncing(true);
      try {
        const cloudData = await loadWorkspaceCloudData(activeWorkspaceId, user.uid);
        const { merged, toPushToCloud } = mergeLocalAndCloudWorkers(
          workersRef.current,
          cloudData.workers,
        );

        if (toPushToCloud.length > 0) {
          await syncWorkersBatchToCloud(activeWorkspaceId, user.uid, toPushToCloud);
        }

        setWorkers(merged);
        const localArlFiles = await rehydrateVaultForWorkers(merged);

        // Also upload any locally-downloaded ARL PDFs for workers just pushed to Firestore
        if (toPushToCloud.length > 0 && localArlFiles.size > 0) {
          const toUploadPdfs = toPushToCloud.filter((w) => localArlFiles.has(w.id));
          if (toUploadPdfs.length > 0) {
            void (async () => {
              const concurrency = 3;
              for (let i = 0; i < toUploadPdfs.length; i += concurrency) {
                const slice = toUploadPdfs.slice(i, i + concurrency);
                await Promise.all(
                  slice.map(async (w) => {
                    const localFile = localArlFiles.get(w.id);
                    if (!localFile) return;
                    try {
                      await saveArlFileToCloud(
                        activeWorkspaceId,
                        user.uid,
                        w,
                        localFile,
                        w.pdfFileName || localFile.name,
                        w.arlPeriod || getCurrentPeriod(),
                        w.arlVersion || 1,
                      );
                    } catch {
                      // Individual PDF upload failure does not block others
                    }
                  }),
                );
              }
            })();
          }
        }

        void hydrateMissingArlPdfsFromCloud(activeWorkspaceId, merged, localArlFiles);

        setConsultations((prev) => {
          const byId = new Map<string, ConsultationRecord>();
          for (const c of cloudData.consultations) byId.set(c.id, c);
          for (const c of prev) {
            if (!byId.has(c.id)) byId.set(c.id, c);
          }
          return Array.from(byId.values())
            .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
            .slice(0, 250);
        });

        if (!silent) {
          showNotice(
            `Espacio "${activeWorkspaceId}" sincronizado online (${merged.length} personas y ${cloudData.consultations.length} consultas).`,
            'info',
          );
        }
      } catch (err) {
        reportCloudError('No se pudo sincronizar con Firestore', err);
      } finally {
        setIsCloudSyncing(false);
      }
    },
    [hydrateMissingArlPdfsFromCloud, rehydrateVaultForWorkers, reportCloudError, showNotice],
  );

  // Real-time online Firestore subscription so any device opening the link stays in sync
  useEffect(() => {
    if (!authReady || !cloudUser) return;
    const activeWorkspaceId = workspaceId;
    let active = true;
    let unsubscribeWorkers: (() => void) | null = null;

    setIsInitialCloudLoading(true);
    void syncWithCloudNow(cloudUser, activeWorkspaceId, true).finally(() => {
      if (!active) return;
      setIsInitialCloudLoading(false);
      unsubscribeWorkers = subscribeToWorkspaceWorkers(
        activeWorkspaceId,
        (liveWorkers) => {
          if (!active) return;
          setWorkers(liveWorkers);
          void rehydrateVaultForWorkers(liveWorkers).then((localArlFiles) => {
            if (!active) return;
            void hydrateMissingArlPdfsFromCloud(activeWorkspaceId, liveWorkers, localArlFiles);
          });
        },
        (err) => {
          if (!active) return;
          reportCloudError('Error de sincronización en tiempo real', err);
        },
      );
    });

    return () => {
      active = false;
      if (unsubscribeWorkers) unsubscribeWorkers();
    };
  }, [
    authReady,
    cloudUser,
    workspaceId,
    hydrateMissingArlPdfsFromCloud,
    rehydrateVaultForWorkers,
    reportCloudError,
    syncWithCloudNow,
  ]);

  // On-demand fetch of saved ARL PDF from Firestore when opening a person's detail drawer
  useEffect(() => {
    if (!consultedWorker || !cloudUser) return;
    if (!consultedWorker.pdfFileName || pdfFilesRef.current.has(consultedWorker.id)) return;

    const activeWorkspaceId = workspaceIdRef.current;
    let active = true;
    setLoadingCloudPdfId(consultedWorker.id);
    loadArlFileFromCloud(activeWorkspaceId, consultedWorker)
      .then(async (cloudPdf) => {
        if (!active || !cloudPdf) return;
        setPdfFiles((prev) => {
          const next = new Map(prev);
          next.set(consultedWorker.id, cloudPdf.file);
          return next;
        });
        await savePdfToVault(
          consultedWorker.id,
          'arl',
          cloudPdf.file,
          cloudPdf.fileName,
          cloudPdf.period || consultedWorker.arlPeriod || getCurrentPeriod(),
          consultedWorker.documento,
        );
      })
      .catch((err) => {
        if (active) reportCloudError('No se pudo recuperar el PDF desde Firestore', err);
      })
      .finally(() => {
        if (active) setLoadingCloudPdfId((prev) => (prev === consultedWorker.id ? null : prev));
      });

    return () => {
      active = false;
    };
  }, [cloudUser, consultedWorker, reportCloudError]);

  const handleCopyShareLink = useCallback(async () => {
    const shareUrl = buildWorkspaceShareUrl(workspaceIdRef.current);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedShareLink(true);
      showNotice(
        `Enlace compartido copiado (${workspaceIdRef.current}). Ábrelo desde cualquier equipo para acceder sin iniciar sesión.`,
        'info',
      );
      window.setTimeout(() => setCopiedShareLink(false), 2200);
    } catch {
      showNotice(`Enlace del espacio: ${shareUrl}`, 'info');
    }
  }, [showNotice]);

  const handleSwitchWorkspace = useCallback(
    (nextRawId: string) => {
      const clean = persistActiveWorkspaceId(sanitizeWorkspaceId(nextRawId));
      if (clean === workspaceIdRef.current) {
        setShowWorkspaceSwitcher(false);
        return;
      }
      clearCloudCache();
      setConsultedWorkerId(null);
      setActiveWorkerId(null);
      setPdfFiles(new Map());
      setHvFiles(new Map());
      setWorkers(loadSavedRoster(clean));
      setConsultations(loadSavedConsultations(clean));
      setWorkspaceId(clean);
      setWorkspaceInput('');
      setShowWorkspaceSwitcher(false);
      showNotice(
        `Espacio activo cambiado a "${clean}". Puedes copiar el enlace para abrirlo en otros equipos.`,
        'info',
      );
      logEvent('Espacio compartido cambiado', clean);
    },
    [logEvent, showNotice],
  );

  const handleCreatePrivateWorkspace = useCallback(() => {
    const privateId = generatePrivateWorkspaceId();
    handleSwitchWorkspace(privateId);
  }, [handleSwitchWorkspace]);

  // Persist local caches automatically (scoped per workspace)
  useEffect(() => {
    try {
      localStorage.setItem(getRosterStorageKey(workspaceId), JSON.stringify(workers));
    } catch {
      // Ignore storage quota errors
    }
  }, [workers, workspaceId]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }, [config]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_EVENTS_KEY, JSON.stringify(events));
    } catch {
      // Ignore storage quota errors
    }
  }, [events]);

  useEffect(() => {
    try {
      localStorage.setItem(getConsultationsStorageKey(workspaceId), JSON.stringify(consultations));
    } catch {
      // Ignore storage quota errors
    }
  }, [consultations, workspaceId]);

  const persistWorkerAndConsultation = useCallback(
    (
      updatedWorker: WorkerRecord,
      consultation?: {
        kind: ConsultationKind;
        resultStatus: ConsultationResultStatus;
        fileName: string;
        fileSize: number;
        summary: string;
      },
      arlPdfFile?: File,
    ) => {
      const nowIso = new Date().toISOString();
      const workerDocId = getWorkerDocId(updatedWorker.documento, updatedWorker.id);

      if (consultation) {
        const localRecord: ConsultationRecord = {
          id: crypto.randomUUID(),
          workerDocId,
          workerId: updatedWorker.id,
          workerName: updatedWorker.nombre,
          documento: sanitizeDocumentNumber(updatedWorker.documento) || updatedWorker.documento,
          kind: consultation.kind,
          resultStatus: consultation.resultStatus,
          fileName: consultation.fileName,
          fileSize: consultation.fileSize,
          summary: consultation.summary,
          timestamp: nowIso,
        };
        setConsultations((prev) => [localRecord, ...prev.slice(0, 249)]);
      }

      const activeUser = cloudUserRef.current;
      const activeWorkspaceId = workspaceIdRef.current;
      if (activeUser) {
        if (consultation) {
          void saveWorkerAndConsultationInCloud(
            activeWorkspaceId,
            activeUser.uid,
            updatedWorker,
            {
              workerName: updatedWorker.nombre,
              documento: updatedWorker.documento,
              kind: consultation.kind,
              resultStatus: consultation.resultStatus,
              fileName: consultation.fileName,
              fileSize: consultation.fileSize,
              summary: consultation.summary,
            },
            arlPdfFile,
          ).catch((err) => {
            reportCloudError(`No se pudo guardar ${updatedWorker.nombre} en Firestore`, err);
          });
        } else {
          void upsertWorkerInCloud(activeWorkspaceId, activeUser.uid, updatedWorker).catch(
            (err) => {
              reportCloudError(`No se pudo actualizar ${updatedWorker.nombre} en Firestore`, err);
            },
          );
        }
      }
    },
    [reportCloudError],
  );

  const handleImportExcel = useCallback(
    async (file: File) => {
      try {
        const result = await parseExcelRosterFile(file);
        const hadExisting = workersRef.current.length > 0;
        const { merged, added, updatedExisting, matchedTargets } = mergeWorkerLists(
          workersRef.current,
          result.workers,
        );
        setWorkers(merged);
        void rehydrateVaultForWorkers(merged);
        if (added[0]) setActiveWorkerId(added[0].id);

        const activeUser = cloudUserRef.current;
        const activeWorkspaceId = workspaceIdRef.current;
        if (activeUser && matchedTargets.length > 0) {
          setIsCloudSyncing(true);
          try {
            await syncWorkersBatchToCloud(activeWorkspaceId, activeUser.uid, matchedTargets);
            const msg = !hadExisting
              ? `Lista guardada online de forma anónima: ${added.length} trabajador(es) desde ${file.name}.`
              : `Lista guardada online desde ${file.name}: +${added.length} nuevo(s), ${updatedExisting.length} existente(s) conservado(s). Total: ${merged.length}.`;
            showNotice(msg, 'info');
          } catch (err) {
            reportCloudError('Error al guardar la lista en Firestore', err);
          } finally {
            setIsCloudSyncing(false);
          }
        } else {
          const msg = !hadExisting
            ? `Se cargaron ${added.length} trabajador(es) desde ${file.name}. Se sincronizarán online automáticamente al conectar.`
            : `Base cargada desde ${file.name}: +${added.length} nuevo(s), ${updatedExisting.length} existente(s).`;
          showNotice(msg, 'info');
        }

        logEvent(
          'Lista sumada a base',
          `${file.name} · +${added.length} nuevos, ${updatedExisting.length} actualizados (${merged.length} total)`,
        );
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'No se pudo leer el archivo Excel seleccionado.';
        showNotice(message, 'error');
      }
    },
    [logEvent, rehydrateVaultForWorkers, reportCloudError, showNotice],
  );

  const handleDownloadTemplate = useCallback(async () => {
    await downloadPersonalTemplateExcel(workers, config.excelInputName || 'personal_arl.xlsx');
    showNotice(`Archivo ${config.excelInputName} descargado.`, 'info');
    logEvent('Excel exportado', config.excelInputName);
  }, [config.excelInputName, logEvent, showNotice, workers]);

  const handleExportReport = useCallback(async () => {
    if (workers.length === 0) {
      showNotice('Agrega o importa trabajadores antes de exportar el reporte.', 'error');
      return;
    }
    await downloadControlReportExcel(workers, config.reportOutputName || 'Reporte_Estado_ARL.xlsx');
    showNotice(`Reporte ${config.reportOutputName} descargado.`, 'info');
    logEvent('Reporte de control', `${config.reportOutputName} · ${workers.length} registros`);
  }, [config.reportOutputName, logEvent, showNotice, workers]);

  const handleLoadSample = useCallback(() => {
    const sample = createSampleRoster();
    const { merged, matchedTargets } = mergeWorkerLists(workersRef.current, sample);
    setWorkers(merged);
    if (cloudUserRef.current && matchedTargets.length > 0) {
      void syncWorkersBatchToCloud(
        workspaceIdRef.current,
        cloudUserRef.current.uid,
        matchedTargets,
      ).catch((err) => {
        reportCloudError('No se pudo guardar el listado de ejemplo en Firestore', err);
      });
    }
    setActiveWorkerId(merged[0]?.id ?? null);
    showNotice('Se cargaron 5 registros de ejemplo para probar el flujo.', 'info');
    logEvent('Listado de ejemplo', '5 trabajadores de prueba cargados');
  }, [logEvent, reportCloudError, showNotice]);

  const handleAddWorker = useCallback(
    (input: { nombre: string; tipoDoc: DocumentType; documento: string; lista?: string }) => {
      const cleanDoc = sanitizeDocumentNumber(input.documento);
      const existing = workersRef.current.find(
        (w) => sanitizeDocumentNumber(w.documento) === cleanDoc,
      );
      if (existing) {
        const updated: WorkerRecord = {
          ...existing,
          nombre: input.nombre,
          tipoDoc: input.tipoDoc,
          lista: input.lista || existing.lista,
          updatedAt: new Date().toISOString(),
        };
        setWorkers((prev) => prev.map((w) => (w.id === existing.id ? updated : w)));
        persistWorkerAndConsultation(updated, {
          kind: 'datos_actualizados',
          resultStatus: 'actualizado',
          fileName: updated.pdfFileName ?? '',
          fileSize: updated.pdfSize ?? 0,
          summary: 'Datos del trabajador actualizados conservando su archivo y estado.',
        });
        showNotice(`Registro actualizado en la base de datos: ${updated.nombre}.`, 'info');
        logEvent(
          'Trabajador actualizado',
          `${updated.tipoDoc} ${updated.documento} · ${updated.nombre}`,
        );
        return updated;
      }

      const record: WorkerRecord = {
        id: crypto.randomUUID(),
        nombre: input.nombre,
        tipoDoc: input.tipoDoc,
        documento: cleanDoc,
        estado: 'pendiente',
        observacion: '',
        lista: input.lista || undefined,
        updatedAt: new Date().toISOString(),
      };
      setWorkers((prev) => [record, ...prev]);
      persistWorkerAndConsultation(record);
      showNotice(`Nuevo ingreso guardado en planta: ${record.nombre}.`, 'info');
      logEvent(
        'Nuevo ingreso a planta',
        `${record.tipoDoc} ${record.documento} · ${record.nombre}`,
      );
      return record;
    },
    [logEvent, persistWorkerAndConsultation, showNotice],
  );

  const handleEnsureWorkerForHv = useCallback(
    (person: ResumeRequestPerson): WorkerRecord | null => {
      const cleanDoc = sanitizeDocumentNumber(person.documento);
      const existing =
        workersRef.current.find((w) => w.id === person.id) ||
        (cleanDoc
          ? workersRef.current.find((w) => sanitizeDocumentNumber(w.documento) === cleanDoc)
          : undefined) ||
        workersRef.current.find(
          (w) => w.nombre.trim().toLowerCase() === person.nombre.trim().toLowerCase(),
        );

      if (existing) return existing;
      if (!cleanDoc && !person.nombre.trim()) return null;

      const created: WorkerRecord = {
        id: crypto.randomUUID(),
        nombre: person.nombre.trim() || `Trabajador ${cleanDoc}`,
        tipoDoc: person.tipoDoc || 'CC',
        documento: cleanDoc || `HV${Date.now().toString().slice(-6)}`,
        estado: 'pendiente',
        observacion: 'Registrado automáticamente desde búsqueda de Hoja de Vida',
        updatedAt: new Date().toISOString(),
      };
      setWorkers((prev) => [created, ...prev]);
      persistWorkerAndConsultation(created);
      return created;
    },
    [persistWorkerAndConsultation],
  );

  const handleUpdateWorker = useCallback(
    (id: string, patch: Partial<WorkerRecord>) => {
      const target = workersRef.current.find((w) => w.id === id);
      if (!target) return;
      const updated: WorkerRecord = {
        ...target,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      setWorkers((prev) => prev.map((w) => (w.id === id ? updated : w)));
      persistWorkerAndConsultation(updated);
    },
    [persistWorkerAndConsultation],
  );

  const handleDeleteWorkers = useCallback(
    (ids: string[]) => {
      const idSet = new Set(ids);
      const targets = workersRef.current.filter((w) => idSet.has(w.id));
      setWorkers((prev) => prev.filter((w) => !idSet.has(w.id)));
      if (consultedWorkerId && idSet.has(consultedWorkerId)) {
        setConsultedWorkerId(null);
      }
      setPdfFiles((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      setHvFiles((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      void deleteWorkerVaultPdfs(targets.map((w) => ({ id: w.id, documento: w.documento })));
      if (cloudUserRef.current && targets.length > 0) {
        void deleteWorkersFromCloud(workspaceIdRef.current, targets).catch((err) => {
          reportCloudError('No se pudieron eliminar registros en Firestore', err);
        });
      }
      showNotice(`Se eliminaron ${ids.length} registro(s).`, 'info');
      logEvent('Registros eliminados', `${ids.length} trabajador(es)`);
    },
    [consultedWorkerId, logEvent, reportCloudError, showNotice],
  );

  const handleNormalizeDocuments = useCallback(() => {
    const changedRecords: WorkerRecord[] = [];
    setWorkers((prev) =>
      prev.map((w) => {
        const cleanDoc = sanitizeDocumentNumber(w.documento);
        const cleanName = w.nombre.trim().replace(/\s+/g, ' ');
        if (cleanDoc !== w.documento || cleanName !== w.nombre) {
          const updated: WorkerRecord = {
            ...w,
            documento: cleanDoc,
            nombre: cleanName,
            updatedAt: new Date().toISOString(),
          };
          changedRecords.push(updated);
          return updated;
        }
        return w;
      }),
    );
    if (cloudUserRef.current && changedRecords.length > 0) {
      void syncWorkersBatchToCloud(
        workspaceIdRef.current,
        cloudUserRef.current.uid,
        changedRecords,
      ).catch((err) => {
        reportCloudError('No se pudo guardar la normalización en Firestore', err);
      });
    }
    showNotice(
      changedRecords.length > 0
        ? `Se normalizaron ${changedRecords.length} registro(s) sin puntos ni espacios.`
        : 'Todos los documentos ya están normalizados.',
      'info',
    );
    if (changedRecords.length > 0) {
      logEvent('Normalización de cédulas', `${changedRecords.length} registro(s) limpiados`);
    }
  }, [logEvent, reportCloudError, showNotice]);

  const handleAttachPdf = useCallback(
    (workerId: string, file: File) => {
      const worker = workersRef.current.find((w) => w.id === workerId);
      if (!worker) return;
      const expectedName = buildExpectedPdfFilename(worker.documento, worker.nombre);
      const period = getCurrentPeriod();
      const nowIso = new Date().toISOString();
      const nextVersion = (worker.arlVersion ?? 0) + 1;

      const updatedWorker: WorkerRecord = {
        ...worker,
        estado: 'descargado',
        pdfFileName: expectedName,
        pdfSize: file.size,
        arlPeriod: period,
        arlVersion: nextVersion,
        lastSearchedAt: nowIso,
        updatedAt: nowIso,
      };

      setPdfFiles((prev) => {
        const next = new Map(prev);
        next.set(workerId, file);
        return next;
      });

      setWorkers((prev) => prev.map((w) => (w.id === workerId ? updatedWorker : w)));

      void savePdfToVault(workerId, 'arl', file, expectedName, period, worker.documento);
      persistWorkerAndConsultation(
        updatedWorker,
        {
          kind: 'arl_manual',
          resultStatus: 'descargado',
          fileName: expectedName,
          fileSize: file.size,
          summary: `Archivo ARL actualizado manualmente (v${nextVersion} · ${formatPeriodLabel(period)}).`,
        },
        file,
      );
      showNotice(
        cloudUserRef.current
          ? `Certificado actualizado y guardado online como ${expectedName}.`
          : `Certificado actualizado y guardado localmente como ${expectedName}.`,
        'info',
      );
      logEvent('PDF guardado en bóveda', `${expectedName} (${formatPeriodLabel(period)})`);
    },
    [logEvent, persistWorkerAndConsultation, showNotice],
  );

  const handleBulkMatchPdfs = useCallback(
    (files: FileList) => {
      const fileArray = Array.from(files);
      const period = getCurrentPeriod();
      const nowIso = new Date().toISOString();
      let matched = 0;
      const updates = new Map<string, { file: File; expectedName: string; worker: WorkerRecord }>();

      for (const file of fileArray) {
        const cleanFileName = file.name.replace(/[\s._-]/g, '').toUpperCase();
        const found = workersRef.current.find((w) => {
          const doc = sanitizeDocumentNumber(w.documento);
          return doc.length >= 4 && cleanFileName.includes(doc);
        });
        if (found) {
          updates.set(found.id, {
            file,
            expectedName: buildExpectedPdfFilename(found.documento, found.nombre),
            worker: found,
          });
          matched += 1;
        }
      }

      if (matched === 0) {
        showNotice(
          'Ningún archivo PDF contenía un número de documento presente en tu listado.',
          'error',
        );
        return;
      }

      setPdfFiles((prev) => {
        const next = new Map(prev);
        for (const [id, item] of updates.entries()) {
          next.set(id, item.file);
          void savePdfToVault(
            id,
            'arl',
            item.file,
            item.expectedName,
            period,
            item.worker.documento,
          );
        }
        return next;
      });

      const updatedWorkersForCloud: WorkerRecord[] = [];
      setWorkers((prev) =>
        prev.map((w) => {
          const item = updates.get(w.id);
          if (!item) return w;
          const nextVersion = (w.arlVersion ?? 0) + 1;
          const updated: WorkerRecord = {
            ...w,
            estado: 'descargado',
            pdfFileName: item.expectedName,
            pdfSize: item.file.size,
            arlPeriod: period,
            arlVersion: nextVersion,
            lastSearchedAt: nowIso,
            updatedAt: nowIso,
          };
          updatedWorkersForCloud.push(updated);
          return updated;
        }),
      );

      for (const uw of updatedWorkersForCloud) {
        const matchedItem = updates.get(uw.id);
        persistWorkerAndConsultation(
          uw,
          {
            kind: 'arl_manual',
            resultStatus: 'descargado',
            fileName: uw.pdfFileName ?? '',
            fileSize: uw.pdfSize ?? 0,
            summary: `Certificado ARL actualizado por emparejamiento masivo (v${uw.arlVersion ?? 1}).`,
          },
          matchedItem?.file,
        );
      }

      showNotice(
        `Se actualizaron y guardaron ${matched} de ${fileArray.length} PDF(s) en la bóveda mensual (${formatPeriodLabel(period)}).`,
        'info',
      );
      logEvent('Emparejamiento masivo PDF', `${matched} actualizados en bóveda (${period})`);
    },
    [logEvent, persistWorkerAndConsultation, showNotice],
  );

  const handleSaveHvToVault = useCallback(
    async (
      workerId: string,
      blob: Blob,
      fileName: string,
      sourceKind: 'hv_search' | 'hv_manual' = 'hv_search',
    ) => {
      const worker = workersRef.current.find((w) => w.id === workerId);
      const file = new File([blob], fileName, { type: blob.type || 'application/pdf' });
      const period = getCurrentPeriod();
      const nowIso = new Date().toISOString();

      await savePdfToVault(workerId, 'hv', file, fileName, period, worker?.documento);

      setHvFiles((prev) => {
        const next = new Map(prev);
        next.set(workerId, file);
        return next;
      });

      if (worker) {
        const updatedWorker: WorkerRecord = {
          ...worker,
          hvFileName: fileName,
          hvSize: file.size,
          hvUpdatedAt: nowIso,
          updatedAt: nowIso,
        };
        setWorkers((prev) => prev.map((w) => (w.id === workerId ? updatedWorker : w)));
        persistWorkerAndConsultation(updatedWorker, {
          kind: sourceKind,
          resultStatus: 'descargado',
          fileName,
          fileSize: file.size,
          summary:
            sourceKind === 'hv_search'
              ? 'Hoja de Vida actualizada automáticamente desde nueva búsqueda.'
              : 'Hoja de Vida actualizada manualmente en el expediente.',
        });
      }
    },
    [persistWorkerAndConsultation],
  );

  const handleAttachHvFromDrawer = useCallback(
    async (workerId: string, file: File) => {
      const worker = workersRef.current.find((w) => w.id === workerId);
      if (!worker) return;
      const expectedHv = buildExpectedResumeFilename(worker.documento, worker.nombre);
      await handleSaveHvToVault(workerId, file, expectedHv, 'hv_manual');
      showNotice(`Hoja de vida actualizada y guardada como ${expectedHv}.`, 'info');
      logEvent('Hoja de vida actualizada', expectedHv);
    },
    [handleSaveHvToVault, logEvent, showNotice],
  );

  const handleStartMonthlyRenewal = useCallback(() => {
    const period = getCurrentPeriod();
    const nowIso = new Date().toISOString();
    const renewed = workersRef.current.map((w) => ({
      ...w,
      estado: 'pendiente' as const,
      updatedAt: nowIso,
    }));
    setWorkers(renewed);
    if (cloudUserRef.current && renewed.length > 0) {
      void syncWorkersBatchToCloud(
        workspaceIdRef.current,
        cloudUserRef.current.uid,
        renewed,
      ).catch((err) => {
        reportCloudError('No se pudo guardar la renovación mensual en Firestore', err);
      });
    }
    showNotice(
      `Renovación mensual (${formatPeriodLabel(period)}) iniciada: todos pasaron a Pendiente conservando los PDFs anteriores hasta reemplazarlos.`,
      'info',
    );
    logEvent('Renovación mensual', `Ciclo ${period} reiniciado a Pendiente`);
  }, [logEvent, reportCloudError, showNotice]);

  const handleSaveIndividualPdfs = useCallback(async () => {
    let activeMap = pdfFilesRef.current;
    if (cloudUserRef.current) {
      activeMap = await hydrateMissingArlPdfsFromCloud(
        workspaceIdRef.current,
        workers,
        activeMap,
      );
    }
    const result = await saveIndividualPdfsToFolderOrDownloads(workers, activeMap, {
      documentScope: 'arl',
      useWorkerSubfolders: config.organizeByWorkerSubfolder,
    });
    if (result.savedCount === 0) {
      if (activeMap.size === 0) {
        showNotice('Adjunta al menos un certificado PDF para guardarlo individualmente.', 'error');
      }
      return;
    }
    const msg =
      result.method === 'directory_picker'
        ? `Se guardaron ${result.savedCount} certificado(s) PDF individuales en tu carpeta seleccionada.`
        : `Se descargaron ${result.savedCount} certificado(s) PDF de forma individual.`;
    showNotice(msg, 'info');
    logEvent('Guardado individual ARL', `${result.savedCount} PDF(s) guardados`);
  }, [config.organizeByWorkerSubfolder, hydrateMissingArlPdfsFromCloud, logEvent, showNotice, workers]);

  const handleDownloadCertificatesZip = useCallback(async () => {
    let activeMap = pdfFilesRef.current;
    if (cloudUserRef.current) {
      activeMap = await hydrateMissingArlPdfsFromCloud(
        workspaceIdRef.current,
        workers,
        activeMap,
      );
    }
    const count = await downloadCertificatesZip(workers, activeMap, config.outputFolder, {
      useWorkerSubfolders: config.organizeByWorkerSubfolder,
    });
    if (count === 0) {
      showNotice('Adjunta al menos un certificado PDF para generar el ZIP.', 'error');
      return;
    }
    showNotice(`Se descargó ${config.outputFolder}.zip con ${count} PDF(s) renombrados.`, 'info');
    logEvent('ZIP de certificados', `${config.outputFolder}.zip · ${count} PDF(s)`);
  }, [config.organizeByWorkerSubfolder, config.outputFolder, hydrateMissingArlPdfsFromCloud, logEvent, showNotice, workers]);

  const handleDownloadAutomationZip = useCallback(async () => {
    await downloadAutomationBundleZip(config, workers);
    showNotice('Paquete Automatizacion_ARL_SURA.zip descargado.', 'info');
    logEvent('Paquete Playwright exportado', `Automatizacion_ARL_SURA.zip (${workers.length} filas)`);
  }, [config, logEvent, showNotice, workers]);

  const applySuraResultForWorker = useCallback(
    async (
      worker: WorkerRecord,
      result: Awaited<ReturnType<typeof requestSuraCertificateForWorker>>,
    ) => {
      const period = getCurrentPeriod();
      const nowIso = new Date().toISOString();
      const latestWorker = workersRef.current.find((w) => w.id === worker.id) ?? worker;
      const hadPreviousFile = Boolean(latestWorker.pdfFileName);

      if (result.file) {
        await savePdfToVault(
          latestWorker.id,
          'arl',
          result.file,
          result.expectedName,
          period,
          latestWorker.documento,
        );
        setPdfFiles((prev) => {
          const next = new Map(prev);
          next.set(latestWorker.id, result.file!);
          return next;
        });
      }

      let updatedWorker: WorkerRecord;
      let consultResult: ConsultationResultStatus;
      let consultSummary: string;

      if (result.status === 'afiliado' && result.file) {
        const nextVersion = (latestWorker.arlVersion ?? 0) + 1;
        updatedWorker = {
          ...latestWorker,
          estado: 'descargado',
          observacion: hadPreviousFile
            ? `Archivo ARL actualizado desde SURA (v${nextVersion})`
            : 'Descargado automáticamente desde ARL SURA',
          pdfFileName: result.expectedName,
          pdfSize: result.file.size,
          arlPeriod: period,
          arlVersion: nextVersion,
          lastSearchedAt: nowIso,
          updatedAt: nowIso,
        };
        consultResult = 'descargado';
        consultSummary = hadPreviousFile
          ? `Nueva búsqueda en ARL SURA: archivo PDF reemplazado y actualizado (v${nextVersion} · ${formatPeriodLabel(period)}).`
          : `Certificado ARL SURA descargado y guardado en bóveda (${formatPeriodLabel(period)}).`;
      } else if (result.status === ('no_afiliacion' as string) || result.status === 'no_afiliado') {
        const nextVersion = result.file
          ? (latestWorker.arlVersion ?? 0) + 1
          : latestWorker.arlVersion;
        updatedWorker = {
          ...latestWorker,
          estado: 'sin_afiliacion',
          observacion: result.message,
          pdfFileName: result.file ? result.expectedName : latestWorker.pdfFileName,
          pdfSize: result.file ? result.file.size : latestWorker.pdfSize,
          arlPeriod: result.file ? period : latestWorker.arlPeriod,
          arlVersion: nextVersion,
          lastSearchedAt: nowIso,
          updatedAt: nowIso,
        };
        consultResult = 'sin_afiliacion';
        consultSummary = result.file
          ? `Sin afiliación en ARL SURA (constancia PDF actualizada v${nextVersion ?? 1}).`
          : result.message || 'Sin afiliación activa en ARL SURA.';
      } else {
        updatedWorker = {
          ...latestWorker,
          estado: 'error',
          observacion: result.message,
          lastSearchedAt: nowIso,
          updatedAt: nowIso,
        };
        consultResult = 'error';
        consultSummary = result.message || 'No se pudo completar la consulta en ARL SURA.';
      }

      setWorkers((prev) => prev.map((w) => (w.id === latestWorker.id ? updatedWorker : w)));

      persistWorkerAndConsultation(
        updatedWorker,
        {
          kind: 'arl_sura',
          resultStatus: consultResult,
          fileName: result.file ? result.expectedName : latestWorker.pdfFileName ?? '',
          fileSize: result.file ? result.file.size : latestWorker.pdfSize ?? 0,
          summary: consultSummary,
        },
        result.file,
      );
    },
    [persistWorkerAndConsultation],
  );

  const handleAutoDownloadSingle = useCallback(
    async (workerId: string, directWorker?: WorkerRecord) => {
      const worker = directWorker ?? workersRef.current.find((w) => w.id === workerId);
      if (!worker || autoProgress.running || singleDownloadingId) return;
      setSingleDownloadingId(worker.id);
      try {
        const result = await requestSuraCertificateForWorker(worker, {
          downloadIfNotAffiliated: includeNonAffiliatedPdf,
        });
        await applySuraResultForWorker(worker, result);
        if (result.file && result.affiliated) {
          showNotice(
            `Archivo ARL actualizado y guardado para ${worker.nombre}: ${result.expectedName}`,
            'info',
          );
          logEvent('Archivo ARL actualizado', `${result.expectedName} · OK`);
        } else if (result.status === 'no_afiliado') {
          showNotice(
            result.file
              ? `${worker.nombre}: sin afiliación (constancia PDF actualizada).`
              : `${worker.nombre}: no se encuentra afiliado a ARL SURA.`,
            'info',
          );
          logEvent('Consulta automática ARL', `${worker.nombre} · Sin afiliación`);
        } else {
          showNotice(`${worker.nombre}: ${result.message}`, 'error');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error al consultar ARL SURA.';
        handleUpdateWorker(worker.id, {
          estado: 'error',
          observacion: msg,
          lastSearchedAt: new Date().toISOString(),
        });
        showNotice(`${worker.nombre}: ${msg}`, 'error');
      } finally {
        setSingleDownloadingId(null);
      }
    },
    [
      applySuraResultForWorker,
      autoProgress.running,
      handleUpdateWorker,
      includeNonAffiliatedPdf,
      logEvent,
      showNotice,
      singleDownloadingId,
    ],
  );

  const handleStopAutoDownload = useCallback(() => {
    cancelAutoRef.current = true;
    showNotice('Deteniendo descarga automática al finalizar la consulta en curso...', 'info');
  }, [showNotice]);

  const handleAutoDownloadBatch = useCallback(
    async (options?: {
      mode?: 'all' | 'pending' | 'selected';
      workerIds?: string[];
      directWorkers?: WorkerRecord[];
    }) => {
      if (autoProgress.running) return;
      const currentWorkers = workersRef.current;
      if (!options?.directWorkers?.length && currentWorkers.length === 0) {
        showNotice('Primero ingresa una lista o agrega al menos un trabajador.', 'error');
        return;
      }

      const mode = options?.mode ?? 'all';
      let targets: WorkerRecord[] = [];
      if (options?.directWorkers?.length) {
        targets = options.directWorkers;
      } else if (mode === 'selected' && options?.workerIds?.length) {
        const idSet = new Set(options.workerIds);
        targets = currentWorkers.filter((w) => idSet.has(w.id));
      } else if (mode === 'pending') {
        targets = currentWorkers.filter((w) => w.estado !== 'descargado' || !pdfFiles.has(w.id));
      } else {
        targets = [...currentWorkers];
      }

      if (targets.length === 0) {
        showNotice(
          'Todos los trabajadores ya tienen su ARL descargada. Usa "Descargar todas las ARL" si deseas actualizarlos.',
          'info',
        );
        return;
      }

      cancelAutoRef.current = false;
      let downloaded = 0;
      let notAffiliated = 0;
      let errors = 0;

      setAutoProgress({
        running: true,
        total: targets.length,
        processed: 0,
        downloaded: 0,
        notAffiliated: 0,
        errors: 0,
        currentWorkerName: targets[0].nombre,
        currentWorkerDoc: targets[0].documento,
        currentWorkerId: targets[0].id,
        lastMessage: `Consultando ${targets[0].nombre} en ARL SURA...`,
      });

      logEvent('Actualización masiva ARL iniciada', `${targets.length} trabajador(es)`);

      for (let i = 0; i < targets.length; i += 1) {
        if (cancelAutoRef.current) break;
        const worker = targets[i];

        setAutoProgress((prev) => ({
          ...prev,
          currentWorkerName: worker.nombre,
          currentWorkerDoc: worker.documento,
          currentWorkerId: worker.id,
          lastMessage: `Consultando ${i + 1} de ${targets.length}: ${worker.nombre} (${worker.documento})...`,
        }));

        try {
          const result = await requestSuraCertificateForWorker(worker, {
            downloadIfNotAffiliated: includeNonAffiliatedPdf,
          });
          await applySuraResultForWorker(worker, result);

          let outcomeText = result.message;
          if (result.status === 'afiliado' && result.file) {
            downloaded += 1;
            outcomeText = `Actualizado · ${result.expectedName}`;
          } else if (result.status === 'no_afiliado') {
            notAffiliated += 1;
            outcomeText = result.file
              ? `Sin afiliación (constancia guardada) · ${worker.nombre}`
              : `Sin afiliación en ARL SURA · ${worker.nombre}`;
          } else {
            errors += 1;
            outcomeText = `Revisar · ${worker.nombre}: ${result.message}`;
          }

          setAutoProgress({
            running: true,
            total: targets.length,
            processed: i + 1,
            downloaded,
            notAffiliated,
            errors,
            currentWorkerName: worker.nombre,
            currentWorkerDoc: worker.documento,
            currentWorkerId: worker.id,
            lastMessage: outcomeText,
          });
        } catch (err) {
          errors += 1;
          const msg = err instanceof Error ? err.message : 'Error de red con ARL SURA';
          handleUpdateWorker(worker.id, {
            estado: 'error',
            observacion: msg,
            lastSearchedAt: new Date().toISOString(),
          });
          setAutoProgress({
            running: true,
            total: targets.length,
            processed: i + 1,
            downloaded,
            notAffiliated,
            errors,
            currentWorkerName: worker.nombre,
            currentWorkerDoc: worker.documento,
            currentWorkerId: worker.id,
            lastMessage: `Error en ${worker.nombre}: ${msg}`,
          });
        }

        // Polite pause between SURA lookups to avoid WAF rate-limiting
        if (i < targets.length - 1 && !cancelAutoRef.current) {
          await new Promise((resolve) => window.setTimeout(resolve, 900));
        }
      }

      const wasCancelled = cancelAutoRef.current;
      setAutoProgress((prev) => ({
        ...prev,
        running: false,
        currentWorkerId: null,
        lastMessage: wasCancelled
          ? `Descarga detenida: ${downloaded} actualizado(s), ${notAffiliated} sin afiliación, ${errors} por revisar.`
          : `Finalizado: ${downloaded} archivo(s) actualizado(s) y guardados en bóveda, ${notAffiliated} sin afiliación, ${errors} por revisar.`,
      }));

      const summaryMsg = wasCancelled
        ? `Descarga detenida: ${downloaded} PDF(s) actualizados en bóveda.`
        : `Búsqueda completa: ${downloaded} archivo(s) ARL actualizado(s) y guardado(s) por persona (${notAffiliated} sin afiliación, ${errors} por revisar).`;

      showNotice(summaryMsg, downloaded > 0 || !errors ? 'info' : 'error');
      logEvent(
        'Actualización masiva finalizada',
        `${downloaded} actualizados · ${notAffiliated} sin afiliación · ${errors} revisar`,
      );
    },
    [
      applySuraResultForWorker,
      autoProgress.running,
      handleUpdateWorker,
      includeNonAffiliatedPdf,
      logEvent,
      pdfFiles,
      showNotice,
    ],
  );

  const pendingCount = workers.filter((w) => w.estado === 'pendiente').length;
  const doneCount = workers.filter((w) => w.estado === 'descargado').length;

  const navItems: Array<{
    id: ActiveView;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    meta?: string;
  }> = [
    {
      id: 'roster',
      label: 'Listado de Personal',
      icon: Users,
      meta: workers.length > 0 ? String(workers.length) : undefined,
    },
    {
      id: 'queue',
      label: 'Cola Asistida SURA',
      icon: PlaySquare,
      meta: pendingCount > 0 ? `${pendingCount}` : undefined,
    },
    {
      id: 'merge_pdf',
      label: 'Unir PDF',
      icon: Layers,
      meta: pdfFiles.size > 0 ? `${pdfFiles.size}` : undefined,
    },
    {
      id: 'resumes',
      label: 'Hojas de Vida',
      icon: FileSearch,
    },
    {
      id: 'voice_zip',
      label: 'Empaquetar por Voz',
      icon: Mic,
      meta: pdfFiles.size > 0 ? `${pdfFiles.size}` : undefined,
    },
    {
      id: 'automation',
      label: 'Script Playwright',
      icon: Terminal,
    },
    {
      id: 'reports',
      label: 'Reportes y ZIP',
      icon: ListChecks,
      meta: doneCount > 0 ? `${doneCount}/${workers.length}` : undefined,
    },
  ];

  const handleNavigate = (view: ActiveView) => {
    setActiveView(view);
    setMobileMenuOpen(false);
  };

  const renderCloudPanel = () => (
    <div className="p-4 border-t border-slate-200 space-y-2.5 text-xs text-slate-500">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
          {cloudUser ? (
            <Cloud className="w-3.5 h-3.5 text-emerald-600" />
          ) : (
            <CloudOff className="w-3.5 h-3.5 text-amber-600" />
          )}
          Acceso anónimo online
        </span>
        {(isCloudSyncing || isInitialCloudLoading || isConnectingCloud) && (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0033A0]" />
        )}
      </div>

      {cloudUser ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-1.5 bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
            <div className="min-w-0">
              <p className="text-[10px] text-slate-500 leading-none">Espacio activo</p>
              <p
                className="text-[11px] text-slate-800 font-semibold truncate mt-0.5"
                title={workspaceId}
              >
                {workspaceId}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowWorkspaceSwitcher((prev) => !prev)}
              title="Cambiar o crear otro espacio compartido"
              className="inline-flex items-center justify-center h-6 px-1.5 text-[10px] font-medium text-slate-600 hover:text-[#0033A0] bg-white border border-slate-200 rounded transition-colors shrink-0"
            >
              <FolderKey className="w-3 h-3 mr-1" />
              Cambiar
            </button>
          </div>

          {showWorkspaceSwitcher && (
            <div className="p-2 bg-slate-50 border border-slate-200 rounded space-y-1.5">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (workspaceInput.trim().length >= 3) {
                    handleSwitchWorkspace(workspaceInput.trim());
                  }
                }}
                className="flex items-center gap-1"
              >
                <input
                  type="text"
                  value={workspaceInput}
                  onChange={(e) => setWorkspaceInput(e.target.value)}
                  placeholder="Código de espacio..."
                  className="flex-1 min-w-0 h-7 px-2 text-[11px] bg-white border border-slate-200 rounded text-slate-800 focus:outline-none focus:border-[#0033A0]"
                />
                <button
                  type="submit"
                  disabled={workspaceInput.trim().length < 3}
                  className="h-7 px-2 text-[10px] font-semibold text-white bg-[#0033A0] hover:bg-[#00267A] disabled:opacity-40 rounded"
                >
                  Ir
                </button>
              </form>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleCreatePrivateWorkspace}
                  className="flex-1 inline-flex items-center justify-center gap-1 h-7 px-2 text-[10px] font-medium text-[#0033A0] bg-white border border-slate-200 hover:bg-slate-100 rounded transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  Nuevo enlace privado
                </button>
                {workspaceId !== DEFAULT_WORKSPACE_ID && (
                  <button
                    type="button"
                    onClick={() => handleSwitchWorkspace(DEFAULT_WORKSPACE_ID)}
                    className="h-7 px-2 text-[10px] font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded transition-colors"
                  >
                    Principal
                  </button>
                )}
              </div>
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-emerald-700">
            Guardado online activo sin cuenta de Google. Abre este enlace en cualquier equipo.
          </p>

          <div className="flex items-center gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-2.5 text-[11px] font-semibold text-white bg-[#0033A0] hover:bg-[#00267A] rounded transition-colors"
            >
              {copiedShareLink ? (
                <>
                  <Check className="w-3 h-3" />
                  Copiado
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copiar enlace
                </>
              )}
            </button>
            <button
              type="button"
              disabled={isCloudSyncing}
              onClick={() => void syncWithCloudNow(cloudUser, workspaceId, false)}
              title="Sincronizar ahora con Firestore"
              aria-label="Sincronizar ahora con Firestore"
              className="inline-flex items-center justify-center h-8 px-2 text-[#0033A0] bg-[#0033A0]/8 hover:bg-[#0033A0]/15 rounded transition-colors disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-[11px] leading-relaxed text-amber-800">
            {cloudAuthError ||
              'Conectando automáticamente de forma anónima a la base de datos online...'}
          </p>
          <button
            type="button"
            disabled={isConnectingCloud}
            onClick={() => void connectAnonymousCloud()}
            className="w-full inline-flex items-center justify-center gap-2 h-8 px-3 text-[11px] font-semibold text-white bg-[#0033A0] hover:bg-[#00267A] rounded transition-colors disabled:opacity-60"
          >
            {isConnectingCloud ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Cloud className="w-3.5 h-3.5" />
            )}
            Reintentar conexión anónima
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:flex-col w-64 shrink-0 bg-white border-r border-slate-200">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Gestor ARL SURA
          </span>
        </div>

        <nav aria-label="Navegación principal" className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full h-10 px-3 rounded-md flex items-center justify-between text-sm transition-colors ${
                  active
                    ? 'bg-[#0033A0]/8 text-[#0033A0] font-semibold'
                    : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 font-medium'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.meta && (
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {item.meta}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {renderCloudPanel()}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[80vw] bg-white h-full flex flex-col border-r border-slate-200">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold tracking-tight text-slate-900">
                Gestor ARL SURA
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
                aria-label="Cerrar menú"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`w-full h-11 px-3 rounded-md flex items-center justify-between text-sm ${
                      active
                        ? 'bg-[#0033A0]/8 text-[#0033A0] font-semibold'
                        : 'text-slate-600 hover:bg-slate-100 font-medium'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </span>
                    {item.meta && (
                      <span className="text-xs font-mono tabular-nums text-slate-500">
                        {item.meta}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            {renderCloudPanel()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 min-h-14 py-2 bg-white border-b border-slate-200 px-4 sm:px-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-1.5 -ml-1.5 text-slate-600 hover:text-slate-900"
              aria-label="Abrir menú"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-semibold text-sm text-slate-900 truncate hidden lg:block whitespace-nowrap">
              {VIEW_META[activeView].breadcrumb}
            </h1>
          </div>

          {/* Global Person Search Bar */}
          <PersonSearchBar
            workers={workers}
            pdfFiles={pdfFiles}
            hvFiles={hvFiles}
            autoRunning={autoProgress.running}
            singleDownloadingId={singleDownloadingId}
            onAutoDownloadSingle={(id) => handleAutoDownloadSingle(id)}
            onConsultPerson={(worker) => setConsultedWorkerId(worker.id)}
            onSelectPersonInRoster={(worker) => {
              setRosterSearch(worker.documento || worker.nombre);
              setActiveView('roster');
            }}
            onQuickAddFromQuery={(q) => {
              setAddModalInitialQuery(q);
              setAddModalOpen(true);
            }}
          />

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setAddModalInitialQuery('');
                setAddModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5 text-[#0033A0]" />
              <span className="hidden sm:inline">Nueva persona</span>
              <span className="sm:hidden">Persona</span>
            </button>

            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Database className="w-3.5 h-3.5 text-[#0033A0]" />
              <span className="hidden sm:inline">Ingresar lista</span>
              <span className="sm:hidden">Lista</span>
            </button>

            {autoProgress.running ? (
              <button
                type="button"
                onClick={handleStopAutoDownload}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                <span>
                  Detener ({autoProgress.processed}/{autoProgress.total})
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={workers.length === 0}
                onClick={() => handleAutoDownloadBatch({ mode: 'all' })}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] disabled:bg-slate-200 disabled:text-slate-500 transition-colors whitespace-nowrap shrink-0"
              >
                <Zap className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Actualizar todas las ARL</span>
                <span className="xl:hidden">Actualizar ARL</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              title={`Copiar enlace compartido (${workspaceId}) para abrir desde cualquier equipo`}
              className="hidden lg:inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              {copiedShareLink ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Link2 className="w-3.5 h-3.5 text-[#0033A0]" />
              )}
              <span>{copiedShareLink ? 'Enlace copiado' : 'Compartir enlace'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportReport}
              title="Exportar reporte de estado en Excel"
              className="hidden 2xl:inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Reporte</span>
            </button>
          </div>
        </header>

        {/* Anonymous Cloud Auth Error Banner (only shown if Anonymous Auth is disabled in Firebase Console) */}
        {authReady && !cloudUser && cloudAuthError && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2.5">
            <div className="max-w-[1280px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
              <div className="flex items-center gap-2 min-w-0">
                <CloudOff className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  <strong>Acceso anónimo pendiente de activar en Firebase:</strong> {cloudAuthError}
                </span>
              </div>
              <button
                type="button"
                disabled={isConnectingCloud}
                onClick={() => void connectAnonymousCloud()}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-white bg-[#0033A0] hover:bg-[#00267A] rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                {isConnectingCloud ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Cloud className="w-3.5 h-3.5" />
                )}
                Reintentar conexión
              </button>
            </div>
          </div>
        )}

        {isInitialCloudLoading && (
          <div className="bg-[#0033A0]/5 border-b border-[#0033A0]/15 px-4 sm:px-6 py-2 text-xs text-[#0033A0]">
            <div className="max-w-[1280px] mx-auto flex items-center gap-2 font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Cargando listas y certificados guardados desde Firestore online...</span>
            </div>
          </div>
        )}

        {/* Live Automatic Download Progress Bar (visible across all tabs while running) */}
        {autoProgress.running && (
          <div className="bg-[#0033A0]/5 border-b border-[#0033A0]/20 px-4 sm:px-6 py-3">
            <div className="max-w-[1280px] mx-auto flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-[#0033A0] font-medium min-w-0">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">{autoProgress.lastMessage}</span>
                </div>
                <div className="flex items-center gap-3 font-mono tabular-nums text-slate-700 shrink-0">
                  <span>
                    {autoProgress.processed}/{autoProgress.total}
                  </span>
                  <span className="text-emerald-700">{autoProgress.downloaded} OK</span>
                  {autoProgress.notAffiliated > 0 && (
                    <span className="text-amber-700">
                      {autoProgress.notAffiliated} sin afiliación
                    </span>
                  )}
                  {autoProgress.errors > 0 && (
                    <span className="text-red-700">{autoProgress.errors} revisar</span>
                  )}
                </div>
              </div>
              <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#0033A0] transition-all duration-300"
                  style={{
                    width: `${
                      autoProgress.total > 0
                        ? Math.round((autoProgress.processed / autoProgress.total) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className={`px-4 sm:px-6 py-2.5 border-b text-xs flex items-center justify-between gap-4 ${
              notice.tone === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-slate-100 border-slate-200 text-slate-800'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{notice.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-slate-500 hover:text-slate-900 shrink-0"
              aria-label="Cerrar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1280px] w-full mx-auto">
          {activeView === 'roster' && (
            <RosterView
              workers={workers}
              pdfFiles={pdfFiles}
              hvFiles={hvFiles}
              searchQuery={rosterSearch}
              onChangeSearchQuery={setRosterSearch}
              existingLists={existingLists}
              autoProgress={autoProgress}
              singleDownloadingId={singleDownloadingId}
              includeNonAffiliatedPdf={includeNonAffiliatedPdf}
              onToggleIncludeNonAffiliated={setIncludeNonAffiliatedPdf}
              onAutoDownloadBatch={handleAutoDownloadBatch}
              onAutoDownloadSingle={(id) => handleAutoDownloadSingle(id)}
              onStopAutoDownload={handleStopAutoDownload}
              onSaveIndividualPdfs={handleSaveIndividualPdfs}
              onDownloadCertificatesZip={handleDownloadCertificatesZip}
              onGoToVoiceZip={() => setActiveView('voice_zip')}
              onGoToMergePdf={() => setActiveView('merge_pdf')}
              onOpenAddWorkerModal={() => {
                setAddModalInitialQuery('');
                setAddModalOpen(true);
              }}
              onOpenImportListModal={() => setImportModalOpen(true)}
              onImportExcel={handleImportExcel}
              onDownloadTemplate={handleDownloadTemplate}
              onLoadSample={handleLoadSample}
              onAddWorker={(input) => {
                handleAddWorker(input);
              }}
              onUpdateWorker={handleUpdateWorker}
              onDeleteWorkers={handleDeleteWorkers}
              onNormalizeDocuments={handleNormalizeDocuments}
              onAttachPdf={handleAttachPdf}
              onBulkMatchPdfs={handleBulkMatchPdfs}
              onConsultPerson={(worker) => setConsultedWorkerId(worker.id)}
              onGoToQueue={(id) => {
                if (id) setActiveWorkerId(id);
                setActiveView('queue');
              }}
            />
          )}

          {activeView === 'queue' && (
            <AssistedQueueView
              workers={workers}
              activeWorkerId={activeWorkerId}
              portalUrl={sanitizeHttpUrl(
                config.portalUrl,
                DEFAULT_AUTOMATION_CONFIG.portalUrl,
              )}
              pdfFiles={pdfFiles}
              autoRunning={autoProgress.running}
              singleDownloadingId={singleDownloadingId}
              onAutoDownloadSingle={(id) => handleAutoDownloadSingle(id)}
              onAutoDownloadAll={() => handleAutoDownloadBatch({ mode: 'pending' })}
              onSelectWorker={(id) => setActiveWorkerId(id)}
              onUpdateWorker={handleUpdateWorker}
              onAttachPdf={handleAttachPdf}
              onBulkMatchPdfs={handleBulkMatchPdfs}
              onDownloadCertificatesZip={handleDownloadCertificatesZip}
              onSaveIndividualPdfs={handleSaveIndividualPdfs}
              onGoToRoster={() => setActiveView('roster')}
            />
          )}

          {activeView === 'merge_pdf' && (
            <MergePdfView
              workers={workers}
              arlFiles={pdfFiles}
              hvFiles={hvFiles}
              existingLists={existingLists}
              onGoToRoster={() => setActiveView('roster')}
              onLogEvent={logEvent}
              onShowNotice={showNotice}
            />
          )}

          {activeView === 'resumes' && (
            <ResumesView
              workers={workers}
              onSaveHvToVault={handleSaveHvToVault}
              onEnsureWorkerForHv={handleEnsureWorkerForHv}
              onLogEvent={logEvent}
              onShowNotice={showNotice}
            />
          )}

          {activeView === 'voice_zip' && (
            <VoiceZipView
              workers={workers}
              arlFiles={pdfFiles}
              hvFiles={hvFiles}
              onBulkMatchArlPdfs={handleBulkMatchPdfs}
              onStartMonthlyRenewal={handleStartMonthlyRenewal}
              onLogEvent={logEvent}
              onShowNotice={showNotice}
            />
          )}

          {activeView === 'automation' && (
            <AutomationStudioView
              config={config}
              workers={workers}
              onChangeConfig={setConfig}
              onLogEvent={logEvent}
            />
          )}

          {activeView === 'reports' && (
            <ReportsView
              workers={workers}
              pdfFiles={pdfFiles}
              config={config}
              events={events}
              onExportControlReport={handleExportReport}
              onExportPersonalExcel={handleDownloadTemplate}
              onExportCertificatesZip={handleDownloadCertificatesZip}
              onSaveIndividualPdfs={handleSaveIndividualPdfs}
              onExportAutomationZip={handleDownloadAutomationZip}
            />
          )}
        </main>
      </div>

      {/* Slide-over Person Consultation & File Update Drawer */}
      <PersonDetailDrawer
        worker={consultedWorker}
        arlFile={consultedWorker ? pdfFiles.get(consultedWorker.id) : undefined}
        hvFile={consultedWorker ? hvFiles.get(consultedWorker.id) : undefined}
        consultations={consultations}
        existingLists={existingLists}
        autoRunning={autoProgress.running}
        isDownloadingThis={
          consultedWorker !== null &&
          (singleDownloadingId === consultedWorker.id ||
            autoProgress.currentWorkerId === consultedWorker.id)
        }
        isLoadingCloudPdf={consultedWorker !== null && loadingCloudPdfId === consultedWorker.id}
        onClose={() => setConsultedWorkerId(null)}
        onUpdateWorker={handleUpdateWorker}
        onAutoDownloadSingle={(id) => handleAutoDownloadSingle(id)}
        onAttachArlPdf={handleAttachPdf}
        onAttachHvPdf={handleAttachHvFromDrawer}
      />

      {/* Modal: Ingresar nueva persona a la planta + descarga ARL automática */}
      <AddWorkerModal
        open={addModalOpen}
        initialQuery={addModalInitialQuery}
        existingWorkers={workers}
        existingLists={existingLists}
        onClose={() => {
          setAddModalOpen(false);
          setAddModalInitialQuery('');
        }}
        onSubmit={({ nombre, tipoDoc, documento, lista, downloadNow }) => {
          const savedRecord = handleAddWorker({ nombre, tipoDoc, documento, lista });
          setActiveView('roster');
          if (downloadNow && savedRecord) {
            void handleAutoDownloadSingle(savedRecord.id, savedRecord);
          }
        }}
      />

      {/* Modal: Ingresar lista completa a la base de datos (conservar/actualizar o reemplazar) */}
      <ImportListModal
        open={importModalOpen}
        existingWorkers={workers}
        existingLists={existingLists}
        onClose={() => setImportModalOpen(false)}
        onConfirmImport={async ({ incoming, mode, listTag, sourceLabel, downloadNewNow }) => {
          const activeUser = cloudUserRef.current;

          if (mode === 'append') {
            const { merged, added, updatedExisting, matchedTargets } = mergeWorkerLists(
              workersRef.current,
              incoming,
              { listTag },
            );
            setWorkers(merged);
            void rehydrateVaultForWorkers(merged);
            if (matchedTargets[0]) setActiveWorkerId(matchedTargets[0].id);
            setActiveView('roster');

            const existingNote =
              updatedExisting.length > 0
                ? `, ${updatedExisting.length} ya guardado(s) actualizado(s)`
                : '';

            const activeWorkspaceId = workspaceIdRef.current;

            if (activeUser && matchedTargets.length > 0) {
              setIsCloudSyncing(true);
              try {
                await syncWorkersBatchToCloud(activeWorkspaceId, activeUser.uid, matchedTargets);
                showNotice(
                  `Lista guardada online desde ${sourceLabel}: +${added.length} nuevo(s)${existingNote}. Total guardado: ${merged.length}.`,
                  'info',
                );
              } catch (err) {
                reportCloudError('No se pudo guardar la lista en Firestore', err);
              } finally {
                setIsCloudSyncing(false);
              }
            } else {
              showNotice(
                `Lista cargada desde ${sourceLabel}: +${added.length} nuevo(s)${existingNote}. Se sincronizará online al establecer la conexión anónima.`,
                'info',
              );
            }

            logEvent(
              'Base de datos actualizada',
              `${sourceLabel} · +${added.length} nuevos, ${updatedExisting.length} existentes (${merged.length} total)`,
            );
            if (downloadNewNow && matchedTargets.length > 0) {
              void handleAutoDownloadBatch({ directWorkers: matchedTargets });
            }
          } else {
            const previousWorkers = workersRef.current;
            const tagged = listTag
              ? incoming.map((w) => ({ ...w, lista: listTag }))
              : incoming;
            setWorkers(tagged);
            void rehydrateVaultForWorkers(tagged);
            setActiveWorkerId(tagged[0]?.id ?? null);
            setActiveView('roster');

            const activeWorkspaceId = workspaceIdRef.current;
            if (activeUser) {
              setIsCloudSyncing(true);
              try {
                await replaceWorkersInCloud(
                  activeWorkspaceId,
                  activeUser.uid,
                  previousWorkers,
                  tagged,
                );
                showNotice(
                  `Lista guardada y sincronizada online (${tagged.length} trabajadores desde ${sourceLabel}).`,
                  'info',
                );
              } catch (err) {
                reportCloudError('No se pudo reemplazar la lista en Firestore', err);
              } finally {
                setIsCloudSyncing(false);
              }
            } else {
              showNotice(
                `Listado cargado con ${tagged.length} trabajador(es) desde ${sourceLabel}. Se sincronizará online al establecer la conexión anónima.`,
                'info',
              );
            }

            logEvent('Lista completa cargada', `${sourceLabel} · ${tagged.length} registros`);
            if (downloadNewNow && tagged.length > 0) {
              void handleAutoDownloadBatch({ directWorkers: tagged });
            }
          }
        }}
      />
    </div>
  );
}
