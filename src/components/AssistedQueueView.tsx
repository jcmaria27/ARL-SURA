import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCheck2,
  FileUp,
  FolderArchive,
  FolderDown,
  Loader2,
  Upload,
  Zap,
} from 'lucide-react';
import type { WorkerRecord, WorkerStatus } from '../types/arl';
import { DOCUMENT_TYPE_LABELS, STATUS_LABELS } from '../types/arl';
import { buildExpectedPdfFilename, formatBytes, triggerBlobDownload } from '../utils/arlFormat';

interface AssistedQueueViewProps {
  workers: WorkerRecord[];
  activeWorkerId: string | null;
  portalUrl: string;
  pdfFiles: Map<string, File>;
  autoRunning: boolean;
  singleDownloadingId: string | null;
  onAutoDownloadSingle: (workerId: string) => Promise<void>;
  onAutoDownloadAll: () => Promise<void>;
  onSelectWorker: (id: string) => void;
  onUpdateWorker: (id: string, patch: Partial<WorkerRecord>) => void;
  onAttachPdf: (workerId: string, file: File) => void;
  onBulkMatchPdfs: (files: FileList) => void;
  onDownloadCertificatesZip: () => Promise<void>;
  onSaveIndividualPdfs: () => Promise<void>;
  onGoToRoster: () => void;
}

export function AssistedQueueView({
  workers,
  activeWorkerId,
  portalUrl,
  pdfFiles,
  autoRunning,
  singleDownloadingId,
  onAutoDownloadSingle,
  onAutoDownloadAll,
  onSelectWorker,
  onUpdateWorker,
  onAttachPdf,
  onBulkMatchPdfs,
  onDownloadCertificatesZip,
  onSaveIndividualPdfs,
  onGoToRoster,
}: AssistedQueueViewProps) {
  const [onlyPending, setOnlyPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isDraggingSingle, setIsDraggingSingle] = useState(false);
  const [isDraggingBulk, setIsDraggingBulk] = useState(false);

  const visibleQueue = useMemo(() => {
    if (!onlyPending) return workers;
    return workers.filter((w) => w.estado === 'pendiente');
  }, [workers, onlyPending]);

  const currentWorker = useMemo(() => {
    if (workers.length === 0) return null;
    if (activeWorkerId) {
      const found = workers.find((w) => w.id === activeWorkerId);
      if (found) return found;
    }
    return workers.find((w) => w.estado === 'pendiente') ?? workers[0];
  }, [workers, activeWorkerId]);

  const currentIndex = currentWorker
    ? workers.findIndex((w) => w.id === currentWorker.id)
    : -1;

  const attachedCount = pdfFiles.size;
  const completedCount = workers.filter((w) => w.estado === 'descargado').length;

  const moveRelative = (delta: number) => {
    if (workers.length === 0 || currentIndex < 0) return;
    const nextIdx = (currentIndex + delta + workers.length) % workers.length;
    onSelectWorker(workers[nextIdx].id);
  };

  const advanceToNextPending = (excludeId: string) => {
    const start = currentIndex >= 0 ? currentIndex + 1 : 0;
    for (let offset = 0; offset < workers.length; offset += 1) {
      const candidate = workers[(start + offset) % workers.length];
      if (candidate.id !== excludeId && candidate.estado === 'pendiente') {
        onSelectWorker(candidate.id);
        return;
      }
    }
  };

  const handleMarkOutcome = (estado: WorkerStatus) => {
    if (!currentWorker) return;
    onUpdateWorker(currentWorker.id, { estado });
    advanceToNextPending(currentWorker.id);
  };

  const handleCopyNumber = async () => {
    if (!currentWorker) return;
    try {
      await navigator.clipboard.writeText(currentWorker.documento);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore if clipboard permission denied
    }
  };

  if (workers.length === 0 || !currentWorker) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg px-6 py-16 text-center">
        <h2 className="text-lg font-semibold text-slate-900">
          No hay personal en cola todavía
        </h2>
        <p className="mt-2 text-sm text-slate-600 max-w-md mx-auto">
          Importa tu archivo <span className="font-mono text-xs">personal_arl.xlsx</span> o agrega
          trabajadores manualmente para iniciar la descarga asistida desde el portal de ARL SURA.
        </p>
        <button
          type="button"
          onClick={onGoToRoster}
          className="mt-5 inline-flex items-center gap-2 h-10 px-5 text-sm font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors"
        >
          Ir al listado de personal
        </button>
      </div>
    );
  }

  const currentPdf = pdfFiles.get(currentWorker.id);
  const expectedFilename = buildExpectedPdfFilename(currentWorker.documento, currentWorker.nombre);

  return (
    <div className="space-y-6">
      {/* Progress & ZIP Bar */}
      <div className="bg-white border border-slate-200 rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>Progreso de la jornada</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-900 font-medium">
              {completedCount} de {workers.length} descargados
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {attachedCount} PDF listo(s) para empaquetar
            </span>
          </div>
          <div className="w-64 sm:w-80 h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#0033A0] transition-all duration-200"
              style={{
                width: `${workers.length > 0 ? Math.round((completedCount / workers.length) * 100) : 0}%`,
              }}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={autoRunning}
            onClick={onAutoDownloadAll}
            className="inline-flex items-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {autoRunning ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Zap className="w-4 h-4" />
            )}
            Descargar pendientes auto
          </button>

          <button
            type="button"
            disabled={attachedCount === 0}
            onClick={onSaveIndividualPdfs}
            className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderDown className="w-4 h-4" />
            Guardar individuales ({attachedCount})
          </button>

          <button
            type="button"
            disabled={attachedCount === 0}
            onClick={onDownloadCertificatesZip}
            className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderArchive className="w-4 h-4" />
            Descargar ZIP ({attachedCount})
          </button>
        </div>
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Active Worker Processing Panel */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
          <div className="px-6 py-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                Registro {currentIndex + 1} de {workers.length} · {STATUS_LABELS[currentWorker.estado]}
              </p>
              <h2 className="mt-1 text-xl font-semibold text-slate-900">
                {currentWorker.nombre}
              </h2>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => moveRelative(-1)}
                className="h-9 w-9 inline-flex items-center justify-center border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                aria-label="Trabajador anterior"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => moveRelative(1)}
                className="h-9 w-9 inline-flex items-center justify-center border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                aria-label="Siguiente trabajador"
              >
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Step 1: Copy Document & Open SURA */}
          <div className="px-6 py-5 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500">
                  1. Copia el documento ({currentWorker.tipoDoc} —{' '}
                  {DOCUMENT_TYPE_LABELS[currentWorker.tipoDoc]})
                </p>
                <p className="mt-1 text-3xl font-semibold font-mono tabular-nums tracking-tight text-slate-900">
                  {currentWorker.documento}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={autoRunning || singleDownloadingId !== null}
                  onClick={() => onAutoDownloadSingle(currentWorker.id)}
                  className="inline-flex items-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-[#0033A0] hover:bg-[#00267A] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                >
                  {singleDownloadingId === currentWorker.id ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Descargando desde SURA...
                    </>
                  ) : (
                    <>
                      <Zap className="w-4 h-4" />
                      Descargar ARL automática
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCopyNumber}
                  className="inline-flex items-center gap-2 h-10 px-3.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap"
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-700" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      Copiar documento
                    </>
                  )}
                </button>

                <a
                  href={portalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                >
                  Abrir SURA manual
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            <p className="text-xs text-slate-500">
              Pulsa <span className="font-medium text-slate-700">Descargar ARL automática</span>{' '}
              para consultar directamente a ARL SURA y guardar el PDF en la bóveda, o abre el portal
              manualmente si prefieres adjuntarlo tú mismo.
            </p>
          </div>

          {/* Step 2: Drop / Attach Downloaded PDF */}
          <div className="px-6 py-5 space-y-3">
            <p className="text-xs text-slate-500">
              2. Arrastra aquí el PDF descargado — se renombrará automáticamente como{' '}
              <span className="font-mono text-slate-800">{expectedFilename}</span>
            </p>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingSingle(true);
              }}
              onDragLeave={() => setIsDraggingSingle(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingSingle(false);
                const file = e.dataTransfer.files?.[0];
                if (file) onAttachPdf(currentWorker.id, file);
              }}
              className={`border border-dashed rounded-md px-5 py-6 text-center transition-colors ${
                isDraggingSingle
                  ? 'border-[#0033A0] bg-[#0033A0]/5'
                  : currentPdf
                    ? 'border-emerald-300 bg-emerald-50/40'
                    : 'border-slate-300 bg-slate-50/60'
              }`}
            >
              {currentPdf ? (
                <div className="flex flex-wrap items-center justify-between gap-3 text-left">
                  <div className="flex items-center gap-3 min-w-0">
                    <FileCheck2 className="w-5 h-5 text-emerald-700 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-mono font-medium text-slate-900 truncate">
                        {expectedFilename}
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        Archivo original: {currentPdf.name} · {formatBytes(currentPdf.size)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => triggerBlobDownload(currentPdf, expectedFilename)}
                      className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0033A0] bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Guardar renombrado
                    </button>
                    <label className="inline-flex items-center h-9 px-3 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer">
                      Reemplazar
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            onAttachPdf(currentWorker.id, file);
                            e.target.value = '';
                          }
                        }}
                      />
                    </label>
                  </div>
                </div>
              ) : (
                <label className="cursor-pointer flex flex-col items-center gap-2">
                  <Upload className="w-5 h-5 text-slate-400" />
                  <span className="text-sm font-medium text-slate-700">
                    Arrastra el certificado PDF o haz clic para seleccionarlo
                  </span>
                  <span className="text-xs text-slate-500">
                    Al adjuntarlo, el registro se marcará como Descargado OK
                  </span>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        onAttachPdf(currentWorker.id, file);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>
              )}
            </div>
          </div>

          {/* Step 3: Notes & Outcome */}
          <div className="px-6 py-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Observación para el reporte Excel (opcional)
              </label>
              <input
                type="text"
                value={currentWorker.observacion}
                onChange={(e) =>
                  onUpdateWorker(currentWorker.id, { observacion: e.target.value })
                }
                placeholder="Ej. Afiliación inactiva desde noviembre / Pendiente ingreso por RRHH"
                className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleMarkOutcome('descargado')}
                className="h-10 px-4 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors whitespace-nowrap"
              >
                Marcar Descargado OK y siguiente
              </button>
              <button
                type="button"
                onClick={() => handleMarkOutcome('sin_afiliacion')}
                className="h-10 px-4 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100/70 rounded-md transition-colors whitespace-nowrap"
              >
                Sin afiliación
              </button>
              <button
                type="button"
                onClick={() => handleMarkOutcome('error')}
                className="h-10 px-4 text-xs font-medium text-red-700 bg-white border border-slate-200 hover:bg-red-50 rounded-md transition-colors whitespace-nowrap"
              >
                Error / Revisar
              </button>
            </div>
          </div>
        </section>

        {/* Right Column: Queue List + Bulk PDF Auto-Matcher */}
        <aside className="lg:col-span-5 space-y-5">
          {/* Bulk Auto-Match Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingBulk(true);
            }}
            onDragLeave={() => setIsDraggingBulk(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingBulk(false);
              if (e.dataTransfer.files?.length) {
                onBulkMatchPdfs(e.dataTransfer.files);
              }
            }}
            className={`bg-white border border-slate-200 rounded-lg px-5 py-4 transition-colors ${
              isDraggingBulk ? 'border-[#0033A0] bg-[#0033A0]/5' : ''
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Emparejamiento masivo de PDFs
                </h3>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Si ya descargaste varios certificados de SURA en tu carpeta, arrástralos aquí:
                  buscaremos el número de documento en cada nombre de archivo y los renombraremos
                  automáticamente.
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md cursor-pointer whitespace-nowrap shrink-0">
                <FileUp className="w-3.5 h-3.5" />
                Elegir PDFs
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      onBulkMatchPdfs(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {/* Queue Selector List */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700">
                Cola de trabajadores ({visibleQueue.length})
              </h3>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyPending}
                  onChange={(e) => setOnlyPending(e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Solo pendientes
              </label>
            </div>

            <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100">
              {visibleQueue.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-500">
                  Todos los registros ya fueron gestionados.
                </div>
              ) : (
                visibleQueue.map((w) => {
                  const isActive = w.id === currentWorker.id;
                  const hasPdf = pdfFiles.has(w.id);
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => onSelectWorker(w.id)}
                      className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors ${
                        isActive ? 'bg-[#0033A0]/5' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <p
                          className={`text-sm truncate ${
                            isActive ? 'font-semibold text-[#0033A0]' : 'font-medium text-slate-900'
                          }`}
                        >
                          {w.nombre}
                        </p>
                        <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                          {w.tipoDoc} · {w.documento}
                          {hasPdf ? ' · PDF adjunto' : ''}
                        </p>
                      </div>
                      <span
                        className={`text-xs whitespace-nowrap shrink-0 ${
                          w.estado === 'descargado'
                            ? 'text-emerald-700 font-medium'
                            : w.estado === 'sin_afiliacion'
                              ? 'text-amber-700 font-medium'
                              : w.estado === 'error'
                                ? 'text-red-700 font-medium'
                                : 'text-slate-500'
                        }`}
                      >
                        {STATUS_LABELS[w.estado]}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
