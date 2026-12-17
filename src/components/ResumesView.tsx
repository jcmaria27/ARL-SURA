import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileSearch,
  FolderArchive,
  FolderOpen,
  Loader2,
  LogOut,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  ResumeCandidate,
  ResumeRequestPerson,
  ResumeSearchRow,
  WorkerRecord,
} from '../types/arl';
import {
  formatBytes,
  normalizeDocType,
  sanitizeDocumentNumber,
  sanitizeHttpUrl,
  triggerBlobDownload,
} from '../utils/arlFormat';
import { postJsonSafe } from '../utils/apiClient';
import {
  buildExpectedResumeFilename,
  downloadAllMatchedResumesZip,
  downloadResumeCandidateBlob,
  getDriveAccessToken,
  initGoogleDriveAuth,
  listDriveFolders,
  searchDriveResumesForPerson,
  searchLocalResumesForPerson,
  signInGoogleDrive,
  signOutGoogleDrive,
} from '../utils/googleDriveService';
import type { DriveFolderItem } from '../utils/googleDriveService';

interface ResumesViewProps {
  workers: WorkerRecord[];
  onSaveHvToVault: (
    workerId: string,
    blob: Blob,
    fileName: string,
    sourceKind?: 'hv_search' | 'hv_manual',
  ) => Promise<void>;
  onEnsureWorkerForHv: (person: ResumeRequestPerson) => WorkerRecord | null;
  onLogEvent: (action: string, detail: string) => void;
  onShowNotice: (text: string, tone?: 'info' | 'error') => void;
}

type SearchScope = 'both' | 'drive' | 'local';

const STORAGE_RESUME_STATE_KEY = 'gestor_arl_sura_resumes_state_v1';

interface SavedResumeState {
  requestText: string;
  aiSummary: string;
  rows: ResumeSearchRow[];
}

function loadSavedResumeState(): SavedResumeState {
  try {
    const raw = localStorage.getItem(STORAGE_RESUME_STATE_KEY);
    if (!raw) return { requestText: '', aiSummary: '', rows: [] };
    const parsed = JSON.parse(raw) as Partial<SavedResumeState>;
    return {
      requestText: typeof parsed.requestText === 'string' ? parsed.requestText : '',
      aiSummary: typeof parsed.aiSummary === 'string' ? parsed.aiSummary : '',
      rows: Array.isArray(parsed.rows) ? parsed.rows : [],
    };
  } catch {
    return { requestText: '', aiSummary: '', rows: [] };
  }
}

export function ResumesView({
  workers,
  onSaveHvToVault,
  onEnsureWorkerForHv,
  onLogEvent,
  onShowNotice,
}: ResumesViewProps) {
  const initialSaved = useMemo(() => loadSavedResumeState(), []);
  const [driveUser, setDriveUser] = useState<User | null>(null);
  const [driveToken, setDriveToken] = useState<string | null>(() => getDriveAccessToken());
  const [isConnectingDrive, setIsConnectingDrive] = useState(false);
  const [driveFolders, setDriveFolders] = useState<DriveFolderItem[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [loadingFolders, setLoadingFolders] = useState(false);

  const [localPdfs, setLocalPdfs] = useState<File[]>([]);
  const [searchScope, setSearchScope] = useState<SearchScope>('both');

  const [requestText, setRequestText] = useState(initialSaved.requestText);
  const [aiSummary, setAiSummary] = useState<string>(initialSaved.aiSummary);
  const [isProcessing, setIsProcessing] = useState(false);
  const [rows, setRows] = useState<ResumeSearchRow[]>(initialSaved.rows);
  const [renameOnDownload, setRenameOnDownload] = useState(true);
  const [autoUpdatePersonFile, setAutoUpdatePersonFile] = useState(true);
  const [downloadingRowId, setDownloadingRowId] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [savingVault, setSavingVault] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const localFolderInputRef = useRef<HTMLInputElement>(null);
  const localFilesInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const serializableRows: ResumeSearchRow[] = rows.map((row) => ({
        ...row,
        candidates: row.candidates.map(({ localFile: _lf, ...rest }) => rest),
      }));
      localStorage.setItem(
        STORAGE_RESUME_STATE_KEY,
        JSON.stringify({
          requestText,
          aiSummary,
          rows: serializableRows,
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [requestText, aiSummary, rows]);

  useEffect(() => {
    const unsubscribe = initGoogleDriveAuth(
      (user, token) => {
        setDriveUser(user);
        setDriveToken(token);
      },
      () => {
        setDriveUser(null);
        setDriveToken(null);
        setDriveFolders([]);
      },
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!driveToken) return;
    let cancelled = false;
    setLoadingFolders(true);
    listDriveFolders(driveToken)
      .then((folders) => {
        if (!cancelled) setDriveFolders(folders);
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'No se pudieron cargar las carpetas de Drive.';
          setErrorBanner(msg);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFolders(false);
      });
    return () => {
      cancelled = true;
    };
  }, [driveToken]);

  const handleConnectDrive = async () => {
    setIsConnectingDrive(true);
    setErrorBanner(null);
    try {
      const { user, accessToken } = await signInGoogleDrive();
      setDriveUser(user);
      setDriveToken(accessToken);
      onShowNotice(`Google Drive conectado (${user.email ?? 'cuenta activa'}).`, 'info');
      onLogEvent('Google Drive conectado', user.email ?? 'Sesión iniciada');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo completar el inicio de sesión con Google Drive.';
      setErrorBanner(msg);
    } finally {
      setIsConnectingDrive(false);
    }
  };

  const handleDisconnectDrive = async () => {
    await signOutGoogleDrive();
    setDriveUser(null);
    setDriveToken(null);
    setDriveFolders([]);
    setSelectedFolderId('');
    onShowNotice('Sesión de Google Drive desconectada.', 'info');
  };

  const handleLocalFilesSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const pdfs = Array.from(fileList).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    if (pdfs.length === 0) {
      onShowNotice('No se encontraron archivos PDF en la selección.', 'error');
      return;
    }
    setLocalPdfs((prev) => {
      const map = new Map<string, File>();
      for (const f of prev) map.set(`${f.name}:${f.size}:${f.lastModified}`, f);
      for (const f of pdfs) map.set(`${f.name}:${f.size}:${f.lastModified}`, f);
      return Array.from(map.values());
    });
    onShowNotice(`Se indexaron ${pdfs.length} PDF(s) locales para búsqueda.`, 'info');
    onLogEvent('Repositorio local cargado', `${pdfs.length} archivo(s) PDF`);
  };

  const runSearchForPeople = async (people: ResumeRequestPerson[]) => {
    const canUseDrive = Boolean(driveToken) && (searchScope === 'both' || searchScope === 'drive');
    const canUseLocal = localPdfs.length > 0 && (searchScope === 'both' || searchScope === 'local');

    if (!canUseDrive && !canUseLocal) {
      setErrorBanner(
        'Conecta Google Drive o selecciona una carpeta local de PDFs para buscar las hojas de vida.',
      );
      setRows(
        people.map((person) => ({
          person,
          status: 'not_found',
          candidates: [],
          selectedCandidateId: null,
          errorMessage: 'Sin fuente conectada (Drive o carpeta local)',
        })),
      );
      return;
    }

    setErrorBanner(null);
    setRows(
      people.map((person) => ({
        person,
        status: 'searching',
        candidates: [],
        selectedCandidateId: null,
      })),
    );

    let foundCount = 0;
    let updatedVaultCount = 0;

    for (const person of people) {
      try {
        const mergedCandidates: ResumeCandidate[] = [];

        if (canUseDrive && driveToken) {
          const driveMatches = await searchDriveResumesForPerson(
            driveToken,
            person,
            selectedFolderId || undefined,
          );
          mergedCandidates.push(...driveMatches);
        }

        if (canUseLocal) {
          const localMatches = searchLocalResumesForPerson(localPdfs, person);
          mergedCandidates.push(...localMatches);
        }

        mergedCandidates.sort((a, b) => b.matchScore - a.matchScore);
        const best = mergedCandidates[0] ?? null;
        if (best) {
          foundCount += 1;
          // Automatically update this person's saved HV file in the vault
          if (autoUpdatePersonFile) {
            try {
              const targetWorker = onEnsureWorkerForHv(person);
              if (targetWorker) {
                const blob = await downloadResumeCandidateBlob(best, driveToken);
                const fileName = buildExpectedResumeFilename(
                  targetWorker.documento,
                  targetWorker.nombre,
                );
                await onSaveHvToVault(targetWorker.id, blob, fileName, 'hv_search');
                updatedVaultCount += 1;
              }
            } catch {
              // Keep search result even if auto-download to vault fails
            }
          }
        }

        setRows((prev) =>
          prev.map((row) =>
            row.person.id === person.id
              ? {
                  ...row,
                  status: best ? 'found' : 'not_found',
                  candidates: mergedCandidates,
                  selectedCandidateId: best?.id ?? null,
                }
              : row,
          ),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error durante la búsqueda.';
        setRows((prev) =>
          prev.map((row) =>
            row.person.id === person.id
              ? {
                  ...row,
                  status: 'error',
                  errorMessage: msg,
                }
              : row,
          ),
        );
      }
    }

    onLogEvent(
      'Búsqueda de hojas de vida',
      `${foundCount} encontrada(s) de ${people.length} · ${updatedVaultCount} archivo(s) actualizado(s)`,
    );
    const vaultSuffix =
      updatedVaultCount > 0
        ? ` y ${updatedVaultCount} archivo(s) de persona actualizado(s) automáticamente en la bóveda.`
        : '.';
    onShowNotice(
      `Búsqueda finalizada: ${foundCount} hoja(s) de vida encontrada(s) de ${people.length} solicitada(s)${vaultSuffix}`,
      foundCount > 0 ? 'info' : 'error',
    );
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = requestText.trim();
    if (!trimmed) {
      setErrorBanner('Escribe o pega los nombres y cédulas de las personas que necesitas buscar.');
      return;
    }

    setIsProcessing(true);
    setErrorBanner(null);

    try {
      const result = await postJsonSafe<{
        summary?: string;
        people?: Array<{
          nombre: string;
          tipoDoc: string;
          documento: string;
          terminosBusqueda: string[];
        }>;
      }>('/api/parse-resume-request', {
        prompt: trimmed,
        roster: workers.map((w) => ({
          nombre: w.nombre,
          tipoDoc: w.tipoDoc,
          documento: w.documento,
        })),
      });

      if (!result.ok || !result.data) {
        throw new Error(result.error || `Error al analizar la solicitud (HTTP ${result.status}).`);
      }

      const data = result.data;

      const extracted: ResumeRequestPerson[] = (data.people ?? []).map((p) => ({
        id: crypto.randomUUID(),
        nombre: p.nombre || `Documento ${p.documento}`,
        tipoDoc: normalizeDocType(p.tipoDoc),
        documento: sanitizeDocumentNumber(p.documento),
        terminosBusqueda: p.terminosBusqueda ?? [],
      }));

      if (extracted.length === 0) {
        setErrorBanner(
          'No se identificaron nombres ni números de documento en tu texto. Intenta incluir al menos un nombre o cédula.',
        );
        return;
      }

      setAiSummary(data.summary ?? `Se identificaron ${extracted.length} persona(s).`);
      await runSearchForPeople(extracted);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo procesar la solicitud.';
      setErrorBanner(msg);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSearchFromArlRoster = async () => {
    if (workers.length === 0) {
      onShowNotice('Primero carga tu listado en la pestaña Listado de Personal.', 'error');
      return;
    }
    const people: ResumeRequestPerson[] = workers.map((w) => ({
      id: w.id,
      nombre: w.nombre,
      tipoDoc: w.tipoDoc,
      documento: sanitizeDocumentNumber(w.documento),
      terminosBusqueda: [w.documento, ...w.nombre.split(/\s+/).slice(0, 2)],
    }));
    setAiSummary(`Buscando hojas de vida para los ${people.length} trabajadores del listado ARL actual.`);
    setIsProcessing(true);
    try {
      await runSearchForPeople(people);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRetryPerson = async (person: ResumeRequestPerson) => {
    const canUseDrive = Boolean(driveToken) && (searchScope === 'both' || searchScope === 'drive');
    const canUseLocal = localPdfs.length > 0 && (searchScope === 'both' || searchScope === 'local');
    if (!canUseDrive && !canUseLocal) {
      setErrorBanner('Conecta Google Drive o carga una carpeta local de PDFs para reintentar.');
      return;
    }

    setRows((prev) =>
      prev.map((r) => (r.person.id === person.id ? { ...r, status: 'searching', errorMessage: undefined } : r)),
    );

    try {
      const merged: ResumeCandidate[] = [];
      if (canUseDrive && driveToken) {
        merged.push(...(await searchDriveResumesForPerson(driveToken, person, selectedFolderId || undefined)));
      }
      if (canUseLocal) {
        merged.push(...searchLocalResumesForPerson(localPdfs, person));
      }
      merged.sort((a, b) => b.matchScore - a.matchScore);
      const best = merged[0] ?? null;

      setRows((prev) =>
        prev.map((r) =>
          r.person.id === person.id
            ? {
                ...r,
                status: best ? 'found' : 'not_found',
                candidates: merged,
                selectedCandidateId: best?.id ?? null,
              }
            : r,
        ),
      );
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.person.id === person.id
            ? {
                ...r,
                status: 'error',
                errorMessage: err instanceof Error ? err.message : 'Error en reintento.',
              }
            : r,
        ),
      );
    }
  };

  const handleDownloadSinglePdf = async (row: ResumeSearchRow) => {
    const candidate = row.candidates.find((c) => c.id === row.selectedCandidateId);
    if (!candidate) return;

    setDownloadingRowId(row.person.id);
    try {
      const blob = await downloadResumeCandidateBlob(candidate, driveToken);
      const targetName = renameOnDownload
        ? buildExpectedResumeFilename(row.person.documento, row.person.nombre)
        : candidate.fileName.toLowerCase().endsWith('.pdf')
          ? candidate.fileName
          : `${candidate.fileName}.pdf`;
      triggerBlobDownload(blob, targetName);
      onLogEvent('Hoja de vida descargada', targetName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo descargar el PDF.';
      onShowNotice(msg, 'error');
    } finally {
      setDownloadingRowId(null);
    }
  };

  const handleDownloadZip = async () => {
    setDownloadingZip(true);
    try {
      const { downloaded, failed } = await downloadAllMatchedResumesZip(
        rows,
        driveToken,
        renameOnDownload,
      );
      if (downloaded === 0) {
        onShowNotice('No hay hojas de vida encontradas para empaquetar en ZIP.', 'error');
        return;
      }
      const suffix = failed.length > 0 ? ` (${failed.length} fallaron)` : '';
      onShowNotice(
        `Se descargó Hojas_de_Vida_Solicitadas.zip con ${downloaded} PDF(s)${suffix}.`,
        'info',
      );
      onLogEvent('ZIP de hojas de vida', `${downloaded} PDF(s) empaquetados`);
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleSaveMatchedToVault = async () => {
    setSavingVault(true);
    let saved = 0;
    try {
      for (const row of rows) {
        if (row.status !== 'found' || !row.selectedCandidateId) continue;
        const candidate = row.candidates.find((c) => c.id === row.selectedCandidateId);
        if (!candidate) continue;

        const cleanDoc = sanitizeDocumentNumber(row.person.documento);
        const matchingWorker =
          workers.find((w) => w.id === row.person.id) ||
          (cleanDoc
            ? workers.find((w) => sanitizeDocumentNumber(w.documento) === cleanDoc)
            : undefined) ||
          workers.find(
            (w) => w.nombre.trim().toLowerCase() === row.person.nombre.trim().toLowerCase(),
          );

        if (!matchingWorker) continue;
        const blob = await downloadResumeCandidateBlob(candidate, driveToken);
        const fileName = buildExpectedResumeFilename(
          matchingWorker.documento,
          matchingWorker.nombre,
        );
        await onSaveHvToVault(matchingWorker.id, blob, fileName);
        saved += 1;
      }

      if (saved === 0) {
        onShowNotice(
          'Ninguna hoja de vida encontrada coincidió con un trabajador del listado ARL actual.',
          'error',
        );
      } else {
        onShowNotice(
          `Se guardaron ${saved} hoja(s) de vida en la bóveda mensual (ya disponibles en Empaquetar por Voz).`,
          'info',
        );
        onLogEvent('Hojas de vida en bóveda', `${saved} PDF(s) guardados`);
      }
    } catch (err) {
      onShowNotice(
        err instanceof Error ? err.message : 'Error al guardar hojas de vida en la bóveda.',
        'error',
      );
    } finally {
      setSavingVault(false);
    }
  };

  const summaryCounts = useMemo(() => {
    const found = rows.filter((r) => r.status === 'found').length;
    const notFound = rows.filter((r) => r.status === 'not_found').length;
    const errors = rows.filter((r) => r.status === 'error').length;
    return { total: rows.length, found, notFound, errors };
  }, [rows]);

  return (
    <div className="space-y-6">
      {/* Sources Strip: Google Drive + Local PDF Folder */}
      <section className="bg-white border border-slate-200 rounded-lg grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        {/* Source 1: Google Drive */}
        <div className="p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                1. Repositorio en Google Drive
              </h2>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Busca hojas de vida en PDF y Google Docs por nombre, cédula y texto interno del
                documento, incluso dentro de carpetas compartidas.
              </p>
            </div>
            {driveUser && driveToken && (
              <span className="text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
                Conectado
              </span>
            )}
          </div>

          {driveUser && driveToken ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span className="truncate font-medium text-slate-800">
                  {driveUser.email || driveUser.displayName}
                </span>
                <button
                  type="button"
                  onClick={handleDisconnectDrive}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-700 transition-colors whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Desconectar
                </button>
              </div>

              <div className="flex items-center gap-2">
                <label
                  htmlFor="drive-folder-select"
                  className="text-xs text-slate-500 whitespace-nowrap shrink-0"
                >
                  Carpeta:
                </label>
                <select
                  id="drive-folder-select"
                  value={selectedFolderId}
                  onChange={(e) => setSelectedFolderId(e.target.value)}
                  disabled={loadingFolders}
                  className="flex-1 h-9 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-800 focus:bg-white focus:outline-none focus:border-[#0033A0]"
                >
                  <option value="">Todo mi Google Drive (y unidades compartidas)</option>
                  {driveFolders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                disabled={isConnectingDrive}
                onClick={handleConnectDrive}
                className="inline-flex items-center gap-3 h-10 px-4 bg-white border border-slate-300 rounded-md text-sm font-medium text-slate-800 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-60 transition-colors shadow-2xs whitespace-nowrap"
              >
                {isConnectingDrive ? (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-600" />
                ) : (
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    className="w-4 h-4 shrink-0"
                    aria-hidden="true"
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                    <path fill="none" d="M0 0h48v48H0z" />
                  </svg>
                )}
                <span>Iniciar sesión con Google</span>
              </button>
            </div>
          )}
        </div>

        {/* Source 2: Local Folder */}
        <div className="p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                2. Carpeta local de Hojas de Vida (opcional)
              </h2>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Si guardas las hojas de vida en tu PC, OneDrive sincronizado o disco compartido,
                selecciona la carpeta completa y buscaremos coincidencias al instante sin subir nada
                a servidores externos.
              </p>
            </div>
            {localPdfs.length > 0 && (
              <span className="text-xs font-mono tabular-nums text-emerald-700 font-medium whitespace-nowrap shrink-0">
                {localPdfs.length} PDF(s)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={localFolderInputRef}
              type="file"
              multiple
              webkitdirectory=""
              className="hidden"
              onChange={(e) => {
                handleLocalFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={localFilesInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                handleLocalFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => localFolderInputRef.current?.click()}
              className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <FolderOpen className="w-4 h-4" />
              Seleccionar carpeta local
            </button>

            <button
              type="button"
              onClick={() => localFilesInputRef.current?.click()}
              className="inline-flex items-center gap-2 h-10 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Elegir PDFs sueltos
            </button>

            {localPdfs.length > 0 && (
              <button
                type="button"
                onClick={() => setLocalPdfs([])}
                className="inline-flex items-center gap-1 h-10 px-2.5 text-xs text-slate-500 hover:text-red-700 transition-colors"
                title="Limpiar PDFs locales"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Limpiar
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Request Prompt Box */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Solicitar Hojas de Vida por listado de nombres y cédulas
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Pega un mensaje, una lista separada por líneas o escribe en lenguaje natural qué
              personas necesitas. Extraeremos cada nombre y cédula automáticamente y buscaremos sus
              PDF.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Dónde buscar"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-md"
          >
            {[
              { id: 'both' as const, label: 'Drive + Local' },
              { id: 'drive' as const, label: 'Solo Drive' },
              { id: 'local' as const, label: 'Solo Local' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={searchScope === opt.id}
                onClick={() => setSearchScope(opt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  searchScope === opt.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmitRequest} className="space-y-3">
          <textarea
            rows={4}
            value={requestText}
            onChange={(e) => setRequestText(e.target.value)}
            placeholder={
              'Ejemplo:\nNecesito las hojas de vida de:\n- Camila Andrea Restrepo Gómez, CC 1037612485\n- Andrés Felipe Montoya Salazar - 71.384.920\n- Valentina Ospina Cardona'
            }
            className="w-full p-3.5 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15 resize-y"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {workers.length > 0 && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleSearchFromArlRoster}
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <Users className="w-3.5 h-3.5" />
                  Buscar las del listado ARL ({workers.length})
                </button>
              )}

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none px-1">
                <input
                  type="checkbox"
                  checked={renameOnDownload}
                  onChange={(e) => setRenameOnDownload(e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Renombrar como <span className="font-mono">HV_Cedula_Nombre.pdf</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none px-1">
                <input
                  type="checkbox"
                  checked={autoUpdatePersonFile}
                  onChange={(e) => setAutoUpdatePersonFile(e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Actualizar automáticamente la HV de cada persona al buscar
              </label>
            </div>

            <button
              type="submit"
              disabled={isProcessing || !requestText.trim()}
              className="inline-flex items-center gap-2 h-10 px-5 text-sm font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] disabled:bg-slate-300 disabled:text-slate-500 transition-colors whitespace-nowrap shrink-0"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Buscando PDFs...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  Buscar Hojas de Vida
                </>
              )}
            </button>
          </div>
        </form>

        {errorBanner && (
          <div className="flex items-start gap-2.5 px-4 py-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorBanner}</span>
          </div>
        )}
      </section>

      {/* Results Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <h3 className="font-semibold text-slate-900">Resultados de Hojas de Vida</h3>
              {rows.length > 0 && (
                <>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-xs font-mono tabular-nums text-emerald-700 font-medium">
                    {summaryCounts.found} encontrada(s)
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {summaryCounts.notFound} sin coincidencia
                  </span>
                </>
              )}
            </div>
            {aiSummary && <p className="text-xs text-slate-500">{aiSummary}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={summaryCounts.found === 0 || savingVault || workers.length === 0}
              onClick={handleSaveMatchedToVault}
              className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
              title="Guarda las hojas de vida encontradas en la bóveda para pedirlas por voz junto con la ARL"
            >
              {savingVault ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              Guardar en bóveda
            </button>

            <button
              type="button"
              disabled={summaryCounts.found === 0 || downloadingZip}
              onClick={handleDownloadZip}
              className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-white bg-[#0033A0] hover:bg-[#00267A] disabled:bg-slate-200 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {downloadingZip ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FolderArchive className="w-4 h-4" />
              )}
              Descargar todos los PDF (.zip) ({summaryCounts.found})
            </button>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto w-11 h-11 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500">
              <FileSearch className="w-5 h-5" />
            </div>
            <h4 className="mt-3 text-sm font-semibold text-slate-900">
              Aún no has realizado una búsqueda de hojas de vida
            </h4>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              Conecta Google Drive o elige tu carpeta local de PDFs arriba, escribe el listado de
              nombres y cédulas y presiona <strong>Buscar Hojas de Vida</strong> para traer cada
              archivo listo para descargar.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="px-4 py-3 whitespace-nowrap">Documento</th>
                  <th className="px-3 py-3 whitespace-nowrap">Persona solicitada</th>
                  <th className="px-3 py-3 whitespace-nowrap">Estado</th>
                  <th className="px-3 py-3 whitespace-nowrap">PDF encontrado</th>
                  <th className="px-4 py-3 text-right whitespace-nowrap">Descarga</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {rows.map((row) => {
                  const selected =
                    row.candidates.find((c) => c.id === row.selectedCandidateId) ?? null;

                  return (
                    <tr key={row.person.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        {row.person.documento ? (
                          <span className="font-mono tabular-nums text-slate-900 text-xs">
                            <span className="text-slate-500">{row.person.tipoDoc}</span>
                            <span className="mx-1.5 text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-medium">{row.person.documento}</span>
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">Sin cédula</span>
                        )}
                      </td>

                      <td className="px-3 py-3.5 align-middle">
                        <p className="font-medium text-slate-900">{row.person.nombre}</p>
                        {row.person.terminosBusqueda.length > 0 && (
                          <p className="text-[11px] text-slate-400 mt-0.5 truncate max-w-[220px]">
                            Términos: {row.person.terminosBusqueda.join(', ')}
                          </p>
                        )}
                      </td>

                      <td className="px-3 py-3.5 align-middle whitespace-nowrap text-xs">
                        {row.status === 'searching' && (
                          <span className="inline-flex items-center gap-1.5 text-slate-600">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Buscando...
                          </span>
                        )}
                        {row.status === 'found' && (
                          <span className="text-emerald-700 font-medium">
                            Encontrada ({row.candidates.length})
                          </span>
                        )}
                        {row.status === 'not_found' && (
                          <span className="text-amber-700 font-medium">Sin coincidencia</span>
                        )}
                        {row.status === 'error' && (
                          <span className="text-red-700 font-medium">Error</span>
                        )}
                      </td>

                      <td className="px-3 py-3.5 align-middle">
                        {selected ? (
                          <div className="space-y-1 max-w-md">
                            {row.candidates.length > 1 ? (
                              <select
                                aria-label={`Seleccionar archivo PDF para ${row.person.nombre}`}
                                value={selected.id}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((r) =>
                                      r.person.id === row.person.id
                                        ? { ...r, selectedCandidateId: e.target.value }
                                        : r,
                                    ),
                                  )
                                }
                                className="w-full h-8 px-2 text-xs font-mono bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-[#0033A0]"
                              >
                                {row.candidates.map((cand) => (
                                  <option key={cand.id} value={cand.id}>
                                    [{cand.source === 'drive' ? 'Drive' : 'Local'}] {cand.fileName}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <p className="text-xs font-mono text-slate-900 truncate">
                                {selected.fileName}
                              </p>
                            )}
                            <p className="text-[11px] text-slate-500">
                              <span>{selected.source === 'drive' ? 'Google Drive' : 'Carpeta local'}</span>
                              <span className="mx-1.5 text-slate-300" aria-hidden="true">
                                ·
                              </span>
                              <span>{selected.matchReason}</span>
                              {selected.size ? (
                                <>
                                  <span className="mx-1.5 text-slate-300" aria-hidden="true">
                                    ·
                                  </span>
                                  <span className="font-mono tabular-nums">
                                    {formatBytes(selected.size)}
                                  </span>
                                </>
                              ) : null}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">
                            {row.errorMessage || 'No se encontró un PDF coincidente en las fuentes activas.'}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {selected ? (
                            <>
                              <button
                                type="button"
                                disabled={downloadingRowId === row.person.id}
                                onClick={() => handleDownloadSinglePdf(row)}
                                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#0033A0] hover:bg-[#00267A] disabled:opacity-60 rounded transition-colors whitespace-nowrap"
                              >
                                {downloadingRowId === row.person.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                                Descargar PDF
                              </button>
                              {selected.webViewLink && (
                                <a
                                  href={sanitizeHttpUrl(
                                    selected.webViewLink,
                                    'https://drive.google.com',
                                  )}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="p-1.5 text-slate-400 hover:text-[#0033A0] transition-colors"
                                  title="Ver en Google Drive"
                                  aria-label={`Abrir ${selected.fileName} en Google Drive`}
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={row.status === 'searching'}
                              onClick={() => handleRetryPerson(row.person)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#0033A0] disabled:opacity-50"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              Reintentar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
