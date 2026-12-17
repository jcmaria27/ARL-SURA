import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Download,
  Eye,
  FileSpreadsheet,
  FileUp,
  FolderArchive,
  FolderDown,
  Layers,
  Loader2,
  Mic,
  Paperclip,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserPlus,
  X,
  Zap,
} from 'lucide-react';
import type { DocumentType, WorkerRecord, WorkerStatus } from '../types/arl';
import { DOCUMENT_TYPE_LABELS, STATUS_LABELS } from '../types/arl';
import {
  buildExpectedPdfFilename,
  formatBytes,
  formatShortDate,
  sanitizeDocumentNumber,
  triggerBlobDownload,
} from '../utils/arlFormat';
import type { AutoDownloadProgress } from '../utils/suraAutoDownload';

interface RosterViewProps {
  workers: WorkerRecord[];
  pdfFiles: Map<string, File>;
  hvFiles: Map<string, File>;
  searchQuery: string;
  onChangeSearchQuery: (value: string) => void;
  existingLists: string[];
  autoProgress: AutoDownloadProgress;
  singleDownloadingId: string | null;
  includeNonAffiliatedPdf: boolean;
  onToggleIncludeNonAffiliated: (value: boolean) => void;
  onAutoDownloadBatch: (options?: {
    mode?: 'all' | 'pending' | 'selected';
    workerIds?: string[];
  }) => Promise<void>;
  onAutoDownloadSingle: (workerId: string) => Promise<void>;
  onStopAutoDownload: () => void;
  onSaveIndividualPdfs: () => Promise<void>;
  onDownloadCertificatesZip: () => Promise<void>;
  onGoToVoiceZip: () => void;
  onGoToMergePdf: () => void;
  onOpenAddWorkerModal: () => void;
  onOpenImportListModal: () => void;
  onImportExcel: (file: File) => Promise<void>;
  onDownloadTemplate: () => void;
  onLoadSample: () => void;
  onAddWorker: (worker: { nombre: string; tipoDoc: DocumentType; documento: string }) => void;
  onUpdateWorker: (id: string, patch: Partial<WorkerRecord>) => void;
  onDeleteWorkers: (ids: string[]) => void;
  onNormalizeDocuments: () => void;
  onAttachPdf: (workerId: string, file: File) => void;
  onBulkMatchPdfs: (files: FileList) => void;
  onConsultPerson: (worker: WorkerRecord) => void;
  onGoToQueue: (workerId?: string) => void;
}

type FilterMode = 'all' | WorkerStatus;

function getStatusTextClass(status: WorkerStatus): string {
  switch (status) {
    case 'descargado':
      return 'text-emerald-700 font-medium';
    case 'sin_afiliacion':
      return 'text-amber-700 font-medium';
    case 'error':
      return 'text-red-700 font-medium';
    default:
      return 'text-slate-600';
  }
}

export function RosterView({
  workers,
  pdfFiles,
  hvFiles,
  searchQuery,
  onChangeSearchQuery,
  existingLists,
  autoProgress,
  singleDownloadingId,
  includeNonAffiliatedPdf,
  onToggleIncludeNonAffiliated,
  onAutoDownloadBatch,
  onAutoDownloadSingle,
  onStopAutoDownload,
  onSaveIndividualPdfs,
  onDownloadCertificatesZip,
  onGoToVoiceZip,
  onGoToMergePdf,
  onOpenAddWorkerModal,
  onOpenImportListModal,
  onImportExcel,
  onDownloadTemplate,
  onLoadSample,
  onAddWorker,
  onUpdateWorker,
  onDeleteWorkers,
  onNormalizeDocuments,
  onAttachPdf,
  onBulkMatchPdfs,
  onConsultPerson,
  onGoToQueue,
}: RosterViewProps) {
  const [statusFilter, setStatusFilter] = useState<FilterMode>('all');
  const [listFilter, setListFilter] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newNombre, setNewNombre] = useState('');
  const [newTipoDoc, setNewTipoDoc] = useState<DocumentType>('CC');
  const [newDocumento, setNewDocumento] = useState('');
  const [isDraggingExcel, setIsDraggingExcel] = useState(false);

  const excelInputRef = useRef<HTMLInputElement>(null);
  const bulkPdfInputRef = useRef<HTMLInputElement>(null);
  const topScrollRef = useRef<HTMLDivElement>(null);
  const topScrollSpacerRef = useRef<HTMLDivElement>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [hasHorizontalOverflow, setHasHorizontalOverflow] = useState(false);

  const counts = useMemo(() => {
    let descargado = 0;
    let pendiente = 0;
    let revisar = 0;
    for (const w of workers) {
      if (w.estado === 'descargado') descargado += 1;
      else if (w.estado === 'pendiente') pendiente += 1;
      else revisar += 1;
    }
    return {
      total: workers.length,
      descargado,
      pendiente,
      revisar,
    };
  }, [workers]);

  const duplicateDocs = useMemo(() => {
    const freq = new Map<string, number>();
    for (const w of workers) {
      const doc = sanitizeDocumentNumber(w.documento);
      if (!doc) continue;
      freq.set(doc, (freq.get(doc) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [doc, count] of freq.entries()) {
      if (count > 1) dups.add(doc);
    }
    return dups;
  }, [workers]);

  const filteredWorkers = useMemo(() => {
    const query = searchQuery
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
    return workers.filter((w) => {
      if (statusFilter !== 'all') {
        if (statusFilter === 'error') {
          if (w.estado !== 'error' && w.estado !== 'sin_afiliacion') return false;
        } else if (w.estado !== statusFilter) {
          return false;
        }
      }
      if (listFilter !== 'all' && (w.lista ?? '') !== listFilter) {
        return false;
      }
      if (tokens.length === 0) return true;
      const haystack = `${w.nombre} ${w.documento} ${w.tipoDoc} ${w.lista ?? ''}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [workers, searchQuery, statusFilter, listFilter]);

  const allFilteredSelected =
    filteredWorkers.length > 0 && filteredWorkers.every((w) => selectedIds.has(w.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredWorkers.map((w) => w.id)));
    }
  };

  const toggleRowSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyDoc = async (worker: WorkerRecord) => {
    try {
      await navigator.clipboard.writeText(worker.documento);
      setCopiedId(worker.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === worker.id ? null : prev)), 1500);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanDoc = sanitizeDocumentNumber(newDocumento);
    const cleanName = newNombre.trim();
    if (!cleanDoc || !cleanName) return;
    onAddWorker({ nombre: cleanName, tipoDoc: newTipoDoc, documento: cleanDoc });
    setNewNombre('');
    setNewDocumento('');
    setShowAddForm(false);
  };

  const handleExcelDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingExcel(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await onImportExcel(file);
    }
  };

  const handleBulkDelete = () => {
    if (selectedIds.size === 0) return;
    onDeleteWorkers(Array.from(selectedIds));
    setSelectedIds(new Set());
  };

  const handleBulkMarkStatus = (estado: WorkerStatus) => {
    for (const id of selectedIds) {
      onUpdateWorker(id, { estado });
    }
    setSelectedIds(new Set());
  };

  const syncTableScrollMetrics = useCallback(() => {
    const tableScroll = tableScrollRef.current;
    const spacer = topScrollSpacerRef.current;
    if (!tableScroll || !spacer) return;

    const { scrollWidth, clientWidth } = tableScroll;
    spacer.style.width = `${scrollWidth}px`;
    const overflows = scrollWidth > clientWidth + 1;
    setHasHorizontalOverflow(overflows);

    if (overflows && topScrollRef.current && topScrollRef.current.scrollLeft !== tableScroll.scrollLeft) {
      topScrollRef.current.scrollLeft = tableScroll.scrollLeft;
    }
  }, []);

  useEffect(() => {
    syncTableScrollMetrics();
    const tableScroll = tableScrollRef.current;
    const tableEl = tableRef.current;
    if (!tableScroll) return;

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncTableScrollMetrics);
      return () => window.removeEventListener('resize', syncTableScrollMetrics);
    }

    const observer = new ResizeObserver(() => {
      syncTableScrollMetrics();
    });
    observer.observe(tableScroll);
    if (tableEl) observer.observe(tableEl);
    window.addEventListener('resize', syncTableScrollMetrics);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncTableScrollMetrics);
    };
  }, [syncTableScrollMetrics, filteredWorkers.length, pdfFiles.size, hvFiles.size]);

  const handleTopScroll = useCallback(() => {
    const topEl = topScrollRef.current;
    const tableEl = tableScrollRef.current;
    if (!topEl || !tableEl) return;
    if (tableEl.scrollLeft !== topEl.scrollLeft) {
      tableEl.scrollLeft = topEl.scrollLeft;
    }
  }, []);

  const handleTableScroll = useCallback(() => {
    const topEl = topScrollRef.current;
    const tableEl = tableScrollRef.current;
    if (!topEl || !tableEl) return;
    if (topEl.scrollLeft !== tableEl.scrollLeft) {
      topEl.scrollLeft = tableEl.scrollLeft;
    }
  }, []);

  return (
    <div className="space-y-6">
      {/* Summary KPI Strip — flat surface with vertical hairline dividers */}
      <section
        aria-label="Resumen del listado"
        className="bg-white border border-slate-200 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
      >
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Total personal</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {counts.total}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {duplicateDocs.size > 0
              ? `${duplicateDocs.size} documento(s) repetidos`
              : 'Sin documentos duplicados'}
          </p>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Descargados OK</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700 font-mono tabular-nums">
            {counts.descargado}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {counts.total > 0 ? `${Math.round((counts.descargado / counts.total) * 100)}%` : '0%'}{' '}
            completado · {pdfFiles.size} PDF adjunto(s)
          </p>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Pendientes</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {counts.pendiente}
          </p>
          <p className="mt-1 text-xs text-slate-500">Listos para consulta en ARL SURA</p>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Sin afiliación / Revisar</p>
          <p className="mt-1 text-2xl font-semibold text-amber-700 font-mono tabular-nums">
            {counts.revisar}
          </p>
          <p className="mt-1 text-xs text-slate-500">Requieren verificación manual</p>
        </div>
      </section>

      {/* One-Click Direct Automatic ARL SURA Download Panel */}
      {workers.length > 0 && (
        <section
          aria-label="Descarga automática ARL SURA"
          className="bg-white border border-slate-200 border-l-4 border-l-[#0033A0] rounded-lg px-5 py-4 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <h2 className="text-sm font-semibold text-slate-900">
                Descarga automática directa desde ARL SURA
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Pulsa un botón para consultar automáticamente todo tu listado en el portal oficial
                de ARL SURA, descargar el PDF de cada afiliado y guardarlo individualmente en la
                bóveda mensual.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {autoProgress.running ? (
                <button
                  type="button"
                  onClick={onStopAutoDownload}
                  className="inline-flex items-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5" />
                  Detener ({autoProgress.processed}/{autoProgress.total})
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onAutoDownloadBatch({ mode: 'all' })}
                    className="inline-flex items-center gap-2 h-10 px-4 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors whitespace-nowrap"
                  >
                    <Zap className="w-4 h-4" />
                    Descargar todas las ARL ({counts.total})
                  </button>

                  {counts.pendiente > 0 && counts.pendiente < counts.total && (
                    <button
                      type="button"
                      onClick={() => onAutoDownloadBatch({ mode: 'pending' })}
                      className="inline-flex items-center gap-2 h-10 px-3.5 text-xs font-medium text-[#0033A0] bg-[#0033A0]/8 border border-[#0033A0]/20 rounded-md hover:bg-[#0033A0]/15 transition-colors whitespace-nowrap"
                    >
                      Solo pendientes ({counts.pendiente})
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={includeNonAffiliatedPdf}
                disabled={autoProgress.running}
                onChange={(e) => onToggleIncludeNonAffiliated(e.target.checked)}
                className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
              />
              <span>Descargar también constancia PDF de No Afiliado</span>
            </label>

            {pdfFiles.size > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onSaveIndividualPdfs}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  <FolderDown className="w-3.5 h-3.5" />
                  Guardar PDFs individuales ({pdfFiles.size})
                </button>
                <button
                  type="button"
                  onClick={onDownloadCertificatesZip}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  <FolderArchive className="w-3.5 h-3.5" />
                  Descargar ZIP ({pdfFiles.size})
                </button>
                <button
                  type="button"
                  onClick={onGoToMergePdf}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Unir PDFs ({pdfFiles.size})
                </button>
                <button
                  type="button"
                  onClick={onGoToVoiceZip}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0033A0] bg-[#0033A0]/8 rounded-md hover:bg-[#0033A0]/15 transition-colors whitespace-nowrap"
                >
                  <Mic className="w-3.5 h-3.5" />
                  Pedir ZIP por voz
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Main Table Surface */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {/* Toolbar */}
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onChangeSearchQuery(e.target.value)}
                placeholder="Filtrar tabla por persona, cédula o planta..."
                className="w-full h-10 pl-9 pr-8 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15 transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onChangeSearchQuery('')}
                  aria-label="Limpiar filtro"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Filtrar por estado"
              className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md"
            >
              {[
                { key: 'all' as const, label: `Todos (${counts.total})` },
                { key: 'pendiente' as const, label: `Pendientes (${counts.pendiente})` },
                { key: 'descargado' as const, label: `Descargados (${counts.descargado})` },
                { key: 'error' as const, label: `Revisar (${counts.revisar})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.key}
                  onClick={() => setStatusFilter(tab.key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === tab.key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {existingLists.length > 0 && (
              <select
                aria-label="Filtrar por lista o planta"
                value={listFilter}
                onChange={(e) => setListFilter(e.target.value)}
                className="h-10 px-3 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:border-[#0033A0]"
              >
                <option value="all">Todas las listas ({existingLists.length})</option>
                {existingLists.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
              <input
                ref={excelInputRef}
                type="file"
                accept=".xlsx,.csv"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    await onImportExcel(file);
                    e.target.value = '';
                  }
                }}
              />
              <input
                ref={bulkPdfInputRef}
                type="file"
                accept="application/pdf,.pdf"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onBulkMatchPdfs(e.target.files);
                    e.target.value = '';
                  }
                }}
              />

              <button
                type="button"
                onClick={onOpenAddWorkerModal}
                className="inline-flex items-center gap-1.5 h-10 px-3.5 text-xs font-semibold text-[#0033A0] bg-[#0033A0]/8 border border-[#0033A0]/20 rounded-md hover:bg-[#0033A0]/15 transition-colors whitespace-nowrap shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Ingresar persona a planta
              </button>

              <button
                type="button"
                onClick={onOpenImportListModal}
                className="inline-flex items-center gap-1.5 h-10 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Database className="w-3.5 h-3.5 text-[#0033A0]" />
                Ingresar lista completa
              </button>

              {workers.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => bulkPdfInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 h-10 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    Emparejar PDFs
                  </button>

                  <button
                    type="button"
                    onClick={onNormalizeDocuments}
                    className="inline-flex items-center gap-1.5 h-10 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                    title="Elimina puntos, espacios y guiones de los documentos"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Limpiar cédulas
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={onDownloadTemplate}
                className="inline-flex items-center gap-1.5 h-10 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Plantilla Excel
              </button>
            </div>

          {/* Inline Add Worker Form */}
          {showAddForm && (
            <form
              onSubmit={handleAddSubmit}
              className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
            >
              <div className="sm:col-span-5">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Nombre completo
                </label>
                <input
                  type="text"
                  required
                  value={newNombre}
                  onChange={(e) => setNewNombre(e.target.value)}
                  placeholder="Ej. María Fernanda López"
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Tipo Doc
                </label>
                <select
                  value={newTipoDoc}
                  onChange={(e) => setNewTipoDoc(e.target.value as DocumentType)}
                  className="w-full h-10 px-2.5 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0]"
                >
                  {(Object.keys(DOCUMENT_TYPE_LABELS) as DocumentType[]).map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Número de documento
                </label>
                <input
                  type="text"
                  required
                  value={newDocumento}
                  onChange={(e) => setNewDocumento(e.target.value)}
                  placeholder="Ej. 1037612485"
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
                />
              </div>
              <div className="sm:col-span-2 flex items-center gap-2">
                <button
                  type="submit"
                  className="flex-1 h-10 px-4 text-xs font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors whitespace-nowrap"
                >
                  Guardar
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="h-10 px-3 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {/* Bulk Selection Actions Bar */}
          {selectedIds.size > 0 && (
            <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-slate-700 font-mono tabular-nums">
                {selectedIds.size} registro(s) seleccionado(s)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={autoProgress.running}
                  onClick={() => {
                    const ids = Array.from(selectedIds);
                    setSelectedIds(new Set());
                    void onAutoDownloadBatch({ mode: 'selected', workerIds: ids });
                  }}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-white bg-[#0033A0] rounded hover:bg-[#00267A] disabled:opacity-50 whitespace-nowrap"
                >
                  <Zap className="w-3.5 h-3.5" />
                  Descargar ARL seleccionadas ({selectedIds.size})
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkMarkStatus('descargado')}
                  className="h-8 px-3 text-xs font-medium text-emerald-700 border border-slate-200 rounded hover:bg-slate-50 whitespace-nowrap"
                >
                  Marcar Descargado OK
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkMarkStatus('pendiente')}
                  className="h-8 px-3 text-xs font-medium text-slate-700 border border-slate-200 rounded hover:bg-slate-50 whitespace-nowrap"
                >
                  Volver a Pendiente
                </button>
                <button
                  type="button"
                  onClick={handleBulkDelete}
                  className="h-8 px-3 text-xs font-medium text-red-700 border border-slate-200 rounded hover:bg-red-50 whitespace-nowrap"
                >
                  Eliminar seleccionados
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Empty State (No Workers Yet) */}
        {workers.length === 0 ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingExcel(true);
            }}
            onDragLeave={() => setIsDraggingExcel(false)}
            onDrop={handleExcelDrop}
            className={`px-6 py-16 text-center transition-colors ${
              isDraggingExcel ? 'bg-[#0033A0]/5' : 'bg-white'
            }`}
          >
            <div className="mx-auto max-w-lg space-y-4">
              <div className="mx-auto w-11 h-11 rounded-lg bg-slate-100 flex items-center justify-center text-slate-600">
                <Upload className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-lg font-semibold text-slate-900">
                  Carga tu archivo personal_arl.xlsx para empezar
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Arrastra un archivo Excel (.xlsx, .xls) o CSV con las columnas{' '}
                  <span className="font-mono text-xs text-slate-800">Nombre</span>,{' '}
                  <span className="font-mono text-xs text-slate-800">Tipo_Doc</span> y{' '}
                  <span className="font-mono text-xs text-slate-800">Documento</span>. Luego podrás
                  procesar las descargas en cola asistida o exportar el paquete Playwright listo.
                </p>
              </div>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onOpenImportListModal}
                  className="inline-flex items-center gap-2 h-10 px-5 text-sm font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors whitespace-nowrap"
                >
                  <Database className="w-4 h-4" />
                  Ingresar lista completa
                </button>
                <button
                  type="button"
                  onClick={onOpenAddWorkerModal}
                  className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-[#0033A0] bg-[#0033A0]/8 border border-[#0033A0]/20 rounded-md hover:bg-[#0033A0]/15 transition-colors whitespace-nowrap"
                >
                  <UserPlus className="w-4 h-4" />
                  Ingresar persona a planta
                </button>
                <button
                  type="button"
                  onClick={onLoadSample}
                  className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  Cargar 5 ejemplos
                </button>
              </div>
            </div>
          </div>
        ) : filteredWorkers.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm text-slate-600">
              Ningún trabajador coincide con el filtro actual.
            </p>
            <button
              type="button"
              onClick={() => {
                onChangeSearchQuery('');
                setStatusFilter('all');
                setListFilter('all');
              }}
              className="mt-3 text-xs font-medium text-[#0033A0] hover:underline"
            >
              Limpiar búsqueda y filtros
            </button>
          </div>
        ) : (
          /* High-Density Spreadsheet Table with synchronized top + bottom horizontal scrollbars */
          <div>
            <div
              ref={topScrollRef}
              onScroll={handleTopScroll}
              aria-label="Desplazamiento horizontal superior de la tabla"
              className={`overflow-x-auto overflow-y-hidden border-b border-slate-200 bg-slate-50/80 min-h-4 ${
                hasHorizontalOverflow ? 'block' : 'hidden'
              }`}
            >
              <div ref={topScrollSpacerRef} className="h-px" />
            </div>
            <div
              ref={tableScrollRef}
              onScroll={handleTableScroll}
              className="overflow-x-auto"
            >
              <table ref={tableRef} className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAll}
                      aria-label="Seleccionar todos los registros visibles"
                      className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                    />
                  </th>
                  <th className="px-3 py-3 whitespace-nowrap">Documento</th>
                  <th className="px-3 py-3 whitespace-nowrap">Trabajador</th>
                  <th className="px-3 py-3 whitespace-nowrap">Estado ARL</th>
                  <th className="px-3 py-3 whitespace-nowrap">Certificado PDF</th>
                  <th className="px-4 py-3 text-right whitespace-nowrap">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredWorkers.map((worker) => {
                  const pdf = pdfFiles.get(worker.id);
                  const hasHv = hvFiles.has(worker.id) || Boolean(worker.hvFileName);
                  const expectedName = buildExpectedPdfFilename(worker.documento, worker.nombre);
                  const isDup = duplicateDocs.has(sanitizeDocumentNumber(worker.documento));

                  return (
                    <tr
                      key={worker.id}
                      className="hover:bg-slate-50/80 transition-colors group"
                    >
                      <td className="px-4 py-3 align-middle">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(worker.id)}
                          onChange={() => toggleRowSelection(worker.id)}
                          aria-label={`Seleccionar a ${worker.nombre}`}
                          className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                        />
                      </td>

                      <td className="px-3 py-3 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-500 font-mono">
                            {worker.tipoDoc}
                          </span>
                          <span className="text-slate-300" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono tabular-nums text-slate-900 font-medium">
                            {worker.documento}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyDoc(worker)}
                            className="p-1 text-slate-400 hover:text-[#0033A0] transition-colors"
                            title="Copiar número de documento"
                            aria-label={`Copiar documento de ${worker.nombre}`}
                          >
                            {copiedId === worker.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                        {isDup && (
                          <p className="text-[11px] text-amber-700 mt-0.5">
                            Documento repetido en listado
                          </p>
                        )}
                      </td>

                      <td className="px-3 py-3 align-middle">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onConsultPerson(worker)}
                            className="text-left font-medium text-slate-900 hover:text-[#0033A0] transition-colors"
                            title="Abrir expediente guardado de esta persona"
                          >
                            {worker.nombre}
                          </button>
                          {worker.lista && (
                            <span className="text-[11px] font-medium text-slate-600 bg-slate-100 border border-slate-200 rounded px-1.5 py-0.5">
                              {worker.lista}
                            </span>
                          )}
                          {hasHv && (
                            <span className="text-[10px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">
                              HV
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate max-w-sm mt-0.5">
                          {worker.observacion ? (
                            <>
                              {worker.observacion}
                              <span className="mx-1.5 text-slate-300" aria-hidden="true">
                                ·
                              </span>
                            </>
                          ) : null}
                          <span className="text-slate-400 font-mono tabular-nums">
                            {worker.lastSearchedAt
                              ? `Act. ${formatShortDate(worker.lastSearchedAt)}`
                              : `Guardado ${formatShortDate(worker.updatedAt)}`}
                            {worker.arlVersion ? ` · v${worker.arlVersion}` : ''}
                          </span>
                        </p>
                      </td>

                      <td className="px-3 py-3 align-middle whitespace-nowrap">
                        <select
                          aria-label={`Estado de ${worker.nombre}`}
                          value={worker.estado}
                          onChange={(e) =>
                            onUpdateWorker(worker.id, {
                              estado: e.target.value as WorkerStatus,
                            })
                          }
                          className={`text-xs bg-transparent border border-transparent hover:border-slate-200 focus:border-[#0033A0] focus:bg-white rounded px-2 py-1 focus:outline-none cursor-pointer ${getStatusTextClass(
                            worker.estado,
                          )}`}
                        >
                          {(Object.keys(STATUS_LABELS) as WorkerStatus[]).map((st) => (
                            <option key={st} value={st} className="text-slate-900 font-normal">
                              {STATUS_LABELS[st]}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="px-3 py-3 align-middle">
                        {pdf ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => triggerBlobDownload(pdf, expectedName)}
                              className="inline-flex items-center gap-1.5 text-xs font-mono text-[#0033A0] hover:underline truncate max-w-[230px]"
                              title={`Descargar ${expectedName}`}
                            >
                              <Download className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">{expectedName}</span>
                            </button>
                            <span className="text-[11px] text-slate-400 font-mono tabular-nums whitespace-nowrap">
                              {formatBytes(pdf.size)}
                            </span>
                          </div>
                        ) : (
                          <label className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-[#0033A0] cursor-pointer transition-colors whitespace-nowrap">
                            <Paperclip className="w-3.5 h-3.5" />
                            <span>Adjuntar PDF</span>
                            <input
                              type="file"
                              accept="application/pdf,.pdf"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) {
                                  onAttachPdf(worker.id, file);
                                  e.target.value = '';
                                }
                              }}
                            />
                          </label>
                        )}
                      </td>

                      <td className="px-4 py-3 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onConsultPerson(worker)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#0033A0]"
                            title="Consultar expediente, archivos e historial"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Consultar
                          </button>
                          <span className="text-slate-200" aria-hidden="true">
                            |
                          </span>
                          <button
                            type="button"
                            disabled={autoProgress.running || singleDownloadingId !== null}
                            onClick={() => onAutoDownloadSingle(worker.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#0033A0] hover:underline disabled:opacity-50"
                            title={
                              pdf
                                ? 'Ejecutar nueva búsqueda en ARL SURA y actualizar el PDF guardado'
                                : 'Consultar y descargar ARL automáticamente desde SURA'
                            }
                          >
                            {singleDownloadingId === worker.id ||
                            autoProgress.currentWorkerId === worker.id ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                Consultando...
                              </>
                            ) : pdf ? (
                              <>
                                <RefreshCw className="w-3.5 h-3.5" />
                                Actualizar ARL
                              </>
                            ) : (
                              <>
                                <Zap className="w-3.5 h-3.5" />
                                Descargar ARL
                              </>
                            )}
                          </button>
                          <span className="text-slate-200" aria-hidden="true">
                            |
                          </span>
                          <button
                            type="button"
                            onClick={() => onGoToQueue(worker.id)}
                            className="text-xs text-slate-500 hover:text-slate-900"
                          >
                            Cola
                          </button>
                          <span className="text-slate-200" aria-hidden="true">
                            |
                          </span>
                          <button
                            type="button"
                            onClick={() => onDeleteWorkers([worker.id])}
                            className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                            aria-label={`Eliminar a ${worker.nombre}`}
                            title="Eliminar registro"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
