import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  FileText,
  History,
  Loader2,
  RefreshCw,
  Save,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type {
  ConsultationRecord,
  DocumentType,
  WorkerRecord,
  WorkerStatus,
} from '../types/arl';
import { DOCUMENT_TYPE_LABELS, STATUS_LABELS } from '../types/arl';
import {
  buildExpectedPdfFilename,
  formatBytes,
  formatShortDate,
  sanitizeDocumentNumber,
  triggerBlobDownload,
} from '../utils/arlFormat';
import { buildExpectedResumeFilename } from '../utils/googleDriveService';
import { formatPeriodLabel } from '../utils/pdfVaultDb';

interface PersonDetailDrawerProps {
  worker: WorkerRecord | null;
  arlFile?: File;
  hvFile?: File;
  consultations: ConsultationRecord[];
  existingLists: string[];
  autoRunning: boolean;
  isDownloadingThis: boolean;
  isLoadingCloudPdf?: boolean;
  onClose: () => void;
  onUpdateWorker: (id: string, patch: Partial<WorkerRecord>) => void;
  onAutoDownloadSingle: (workerId: string) => Promise<void>;
  onAttachArlPdf: (workerId: string, file: File) => void;
  onAttachHvPdf: (workerId: string, file: File) => Promise<void>;
}

const KIND_LABELS: Record<ConsultationRecord['kind'], string> = {
  arl_sura: 'Búsqueda ARL SURA',
  arl_manual: 'ARL cargada manualmente',
  hv_search: 'Búsqueda Hoja de Vida',
  hv_manual: 'Hoja de Vida cargada',
  datos_actualizados: 'Datos actualizados',
};

export function PersonDetailDrawer({
  worker,
  arlFile,
  hvFile,
  consultations,
  existingLists,
  autoRunning,
  isDownloadingThis,
  isLoadingCloudPdf = false,
  onClose,
  onUpdateWorker,
  onAutoDownloadSingle,
  onAttachArlPdf,
  onAttachHvPdf,
}: PersonDetailDrawerProps) {
  const [nombre, setNombre] = useState('');
  const [tipoDoc, setTipoDoc] = useState<DocumentType>('CC');
  const [lista, setLista] = useState('');
  const [estado, setEstado] = useState<WorkerStatus>('pendiente');
  const [observacion, setObservacion] = useState('');
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [previewKind, setPreviewKind] = useState<'arl' | 'hv' | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!worker) return;
    setNombre(worker.nombre);
    setTipoDoc(worker.tipoDoc);
    setLista(worker.lista ?? '');
    setEstado(worker.estado);
    setObservacion(worker.observacion ?? '');
    setPreviewKind(null);
  }, [worker?.id, worker?.updatedAt]);

  useEffect(() => {
    const file = previewKind === 'arl' ? arlFile : previewKind === 'hv' ? hvFile : undefined;
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [previewKind, arlFile, hvFile]);

  const personHistory = useMemo(() => {
    if (!worker) return [];
    const cleanDoc = sanitizeDocumentNumber(worker.documento);
    return consultations.filter(
      (c) =>
        (cleanDoc && sanitizeDocumentNumber(c.documento) === cleanDoc) ||
        c.workerId === worker.id,
    );
  }, [consultations, worker]);

  if (!worker) return null;

  const expectedArlName = buildExpectedPdfFilename(worker.documento, worker.nombre);
  const expectedHvName = buildExpectedResumeFilename(worker.documento, worker.nombre);

  const hasChanges =
    nombre.trim() !== worker.nombre ||
    tipoDoc !== worker.tipoDoc ||
    lista.trim() !== (worker.lista ?? '') ||
    estado !== worker.estado ||
    observacion.trim() !== (worker.observacion ?? '');

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = nombre.trim().replace(/\s+/g, ' ');
    if (!cleanName) return;
    onUpdateWorker(worker.id, {
      nombre: cleanName,
      tipoDoc,
      lista: lista.trim() || undefined,
      estado,
      observacion: observacion.trim(),
    });
    setSavedFeedback(true);
    window.setTimeout(() => setSavedFeedback(false), 1800);
  };

  const handleCopyDoc = async () => {
    try {
      await navigator.clipboard.writeText(worker.documento);
      setCopiedDoc(true);
      window.setTimeout(() => setCopiedDoc(false), 1500);
    } catch {
      // Ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45"
      role="dialog"
      aria-modal="true"
      aria-labelledby="person-drawer-title"
    >
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />

      <aside className="relative z-10 w-full max-w-xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>Expediente guardado</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-800 font-medium">
                {worker.tipoDoc} {worker.documento}
              </span>
              <button
                type="button"
                onClick={handleCopyDoc}
                className="p-0.5 text-slate-400 hover:text-[#0033A0]"
                title="Copiar número de documento"
                aria-label="Copiar documento"
              >
                {copiedDoc ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            <h2
              id="person-drawer-title"
              className="mt-1 text-lg font-semibold text-slate-900 truncate"
            >
              {worker.nombre}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 flex flex-wrap items-center gap-2">
              <span
                className={
                  worker.estado === 'descargado'
                    ? 'text-emerald-700 font-medium'
                    : worker.estado === 'sin_afiliacion'
                      ? 'text-amber-700 font-medium'
                      : worker.estado === 'error'
                        ? 'text-red-700 font-medium'
                        : 'text-slate-600'
                }
              >
                {STATUS_LABELS[worker.estado]}
              </span>
              {worker.lastSearchedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Última búsqueda: {formatShortDate(worker.lastSearchedAt)}</span>
                </>
              )}
              {worker.arlVersion && worker.arlVersion > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-slate-700">Versión archivo v{worker.arlVersion}</span>
                </>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar expediente"
            className="p-1.5 text-slate-400 hover:text-slate-800 rounded-md hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Section 1: ARL Certificate File */}
          <section className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/50">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <FileCheck2
                  className={`w-5 h-5 shrink-0 mt-0.5 ${
                    arlFile ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Certificado ARL SURA
                  </h3>
                  {arlFile ? (
                    <p className="text-xs font-mono text-slate-700 truncate mt-0.5">
                      {worker.pdfFileName || expectedArlName}
                    </p>
                  ) : isLoadingCloudPdf ? (
                    <p className="text-xs text-[#0033A0] mt-0.5 inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Recuperando PDF guardado en Firestore...
                    </p>
                  ) : worker.pdfFileName ? (
                    <p className="text-xs text-slate-600 mt-0.5">
                      Registro guardado (<span className="font-mono">{worker.pdfFileName}</span>).
                      Pulsa Actualizar para traer una versión nueva desde ARL SURA.
                    </p>
                  ) : (
                    <p className="text-xs text-slate-500 mt-0.5">
                      Sin PDF guardado todavía. Ejecuta una búsqueda en ARL SURA para generarlo.
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                    {worker.arlPeriod && <span>Periodo: {formatPeriodLabel(worker.arlPeriod)}</span>}
                    {(arlFile?.size || worker.pdfSize) && (
                      <span>· {formatBytes(arlFile?.size ?? worker.pdfSize ?? 0)}</span>
                    )}
                    {worker.arlVersion && worker.arlVersion > 0 && (
                      <span>· Act. #{worker.arlVersion}</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={autoRunning || isDownloadingThis}
                onClick={() => void onAutoDownloadSingle(worker.id)}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold text-white bg-[#0033A0] hover:bg-[#00267A] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                {isDownloadingThis ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Consultando SURA...
                  </>
                ) : arlFile ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    Nueva búsqueda (Actualizar PDF)
                  </>
                ) : (
                  <>
                    <Zap className="w-3.5 h-3.5" />
                    Consultar ARL SURA y guardar
                  </>
                )}
              </button>

              {arlFile && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewKind((prev) => (prev === 'arl' ? null : 'arl'))
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                  >
                    {previewKind === 'arl' ? (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        Ocultar vista
                      </>
                    ) : (
                      <>
                        <Eye className="w-3.5 h-3.5" />
                        Ver PDF
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      triggerBlobDownload(arlFile, worker.pdfFileName || expectedArlName)
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Descargar
                  </button>
                </>
              )}

              <label className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer transition-colors whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                {arlFile ? 'Reemplazar manual' : 'Subir PDF'}
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      onAttachArlPdf(worker.id, file);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
            </div>
          </section>

          {/* Section 2: Hoja de Vida (HV) File */}
          <section className="border border-slate-200 rounded-lg p-4 space-y-3 bg-white">
            <div className="flex items-start gap-2.5">
              <FileText
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  hvFile ? 'text-emerald-700' : 'text-slate-400'
                }`}
              />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-slate-900">Hoja de Vida (HV)</h3>
                {hvFile ? (
                  <p className="text-xs font-mono text-slate-700 truncate mt-0.5">
                    {worker.hvFileName || expectedHvName}
                  </p>
                ) : worker.hvFileName ? (
                  <p className="text-xs text-slate-600 mt-0.5">
                    Último archivo registrado: <span className="font-mono">{worker.hvFileName}</span>
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sin hoja de vida guardada. Se actualiza automáticamente al buscar en Hojas de
                    Vida o al subirla aquí.
                  </p>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                  {(hvFile?.size || worker.hvSize) && (
                    <span>{formatBytes(hvFile?.size ?? worker.hvSize ?? 0)}</span>
                  )}
                  {worker.hvUpdatedAt && (
                    <span>· Actualizada: {formatShortDate(worker.hvUpdatedAt)}</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {hvFile && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewKind((prev) => (prev === 'hv' ? null : 'hv'))
                    }
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                  >
                    {previewKind === 'hv' ? (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        Ocultar HV
                      </>
                    ) : (
                      <>
                        <Eye className="w-3.5 h-3.5" />
                        Ver HV
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      triggerBlobDownload(hvFile, worker.hvFileName || expectedHvName)
                    }
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Descargar HV
                  </button>
                </>
              )}

              <label className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer transition-colors whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                {hvFile ? 'Actualizar HV (PDF)' : 'Subir HV (PDF)'}
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      void onAttachHvPdf(worker.id, file);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
            </div>
          </section>

          {/* Inline PDF Preview */}
          {previewKind && previewUrl && (
            <section className="border border-slate-200 rounded-lg overflow-hidden bg-slate-900">
              <div className="px-3.5 py-2 bg-slate-800 text-white text-xs flex items-center justify-between">
                <span className="font-medium">
                  Vista previa — {previewKind === 'arl' ? 'Certificado ARL SURA' : 'Hoja de Vida'}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewKind(null)}
                  className="text-slate-300 hover:text-white"
                >
                  Cerrar vista
                </button>
              </div>
              <iframe
                title={previewKind === 'arl' ? 'Vista previa ARL PDF' : 'Vista previa HV PDF'}
                src={previewUrl}
                className="w-full h-[380px] bg-white"
              />
            </section>
          )}

          {/* Section 3: Editable Saved Data */}
          <form
            onSubmit={handleSaveProfile}
            className="border border-slate-200 rounded-lg p-4 space-y-3.5 bg-white"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Datos guardados de la persona
              </h3>
              {savedFeedback && (
                <span className="text-xs font-medium text-emerald-700">Guardado</span>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Nombre completo
                </label>
                <input
                  type="text"
                  required
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Tipo de documento
                  </label>
                  <select
                    value={tipoDoc}
                    onChange={(e) => setTipoDoc(e.target.value as DocumentType)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                  >
                    {(Object.keys(DOCUMENT_TYPE_LABELS) as DocumentType[]).map((key) => (
                      <option key={key} value={key}>
                        {key} — {DOCUMENT_TYPE_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Estado ARL
                  </label>
                  <select
                    value={estado}
                    onChange={(e) => setEstado(e.target.value as WorkerStatus)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                  >
                    {(Object.keys(STATUS_LABELS) as WorkerStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Planta / Lista / Sede
                </label>
                <input
                  type="text"
                  list="drawer-existing-lists"
                  value={lista}
                  onChange={(e) => setLista(e.target.value)}
                  placeholder="Ej. Planta Principal, Contratistas..."
                  className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
                {existingLists.length > 0 && (
                  <datalist id="drawer-existing-lists">
                    {existingLists.map((item) => (
                      <option key={item} value={item} />
                    ))}
                  </datalist>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Observación / Nota
                </label>
                <textarea
                  rows={2}
                  value={observacion}
                  onChange={(e) => setObservacion(e.target.value)}
                  placeholder="Notas de afiliación, novedades o fecha de ingreso..."
                  className="w-full p-2.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0] resize-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-slate-400">
                Última modificación: {formatShortDate(worker.updatedAt)}
              </span>
              <button
                type="submit"
                disabled={!hasChanges}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#0033A0] hover:bg-[#00267A] disabled:bg-slate-200 disabled:text-slate-500 rounded-md transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                Guardar cambios
              </button>
            </div>
          </form>

          {/* Section 4: Per-person Consultation & Update History */}
          <section className="border border-slate-200 rounded-lg overflow-hidden bg-white">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Historial de búsquedas y archivos ({personHistory.length})
                </h3>
              </div>
            </div>

            {personHistory.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                Aún no hay búsquedas registradas para esta persona. Cada consulta o actualización de
                archivo quedará guardada aquí.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {personHistory.slice(0, 20).map((entry) => (
                  <li key={entry.id} className="px-4 py-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">
                        {KIND_LABELS[entry.kind]}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-slate-400">
                        <Clock className="w-3 h-3" />
                        {formatShortDate(entry.timestamp)}
                      </span>
                    </div>
                    <p className="text-slate-600">{entry.summary}</p>
                    {entry.fileName && (
                      <p className="text-[11px] font-mono text-[#0033A0] truncate">
                        {entry.fileName}
                        {entry.fileSize > 0 ? ` · ${formatBytes(entry.fileSize)}` : ''}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
