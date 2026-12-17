import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUpZA,
  Check,
  CheckCircle2,
  Download,
  FilePlus2,
  FileText,
  FolderArchive,
  GripVertical,
  Layers,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { WorkerRecord } from '../types/arl';
import {
  buildExpectedPdfFilename,
  formatBytes,
  sanitizeDocumentNumber,
  triggerBlobDownload,
} from '../utils/arlFormat';
import { getCurrentPeriod } from '../utils/pdfVaultDb';
import {
  downloadMergedBatchesAsZip,
  mergePdfItemsInBatches,
  mergePdfItemsToSingleBlob,
  readPdfPageCount,
  type MergeablePdfItem,
  type MergedPdfOutput,
} from '../utils/pdfMergeService';

interface MergePdfViewProps {
  workers: WorkerRecord[];
  arlFiles: Map<string, File>;
  hvFiles: Map<string, File>;
  existingLists: string[];
  onGoToRoster: () => void;
  onLogEvent: (action: string, detail: string) => void;
  onShowNotice: (text: string, tone?: 'info' | 'error') => void;
}

function normalizeStr(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function MergePdfView({
  workers,
  arlFiles,
  hvFiles,
  existingLists,
  onGoToRoster,
  onLogEvent,
  onShowNotice,
}: MergePdfViewProps) {
  const [queue, setQueue] = useState<MergeablePdfItem[]>([]);
  const [mergeMode, setMergeMode] = useState<'single' | 'batches'>('single');
  const [batchSize, setBatchSize] = useState<number>(5);
  const [loadQuantity, setLoadQuantity] = useState<number>(10);
  const [outputName, setOutputName] = useState<string>(
    () => `ARL_Unidas_${getCurrentPeriod()}`,
  );
  const [includeHvOnLoad, setIncludeHvOnLoad] = useState(false);
  const [requestText, setRequestText] = useState('');
  const [requestFeedback, setRequestFeedback] = useState<string | null>(null);
  const [selectedListToLoad, setSelectedListToLoad] = useState<string>('');
  const [isMerging, setIsMerging] = useState(false);
  const [mergedOutputs, setMergedOutputs] = useState<MergedPdfOutput[]>([]);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [showVaultPicker, setShowVaultPicker] = useState(false);
  const [vaultPickerSearch, setVaultPickerSearch] = useState('');
  const [pageCountMap, setPageCountMap] = useState<Record<string, number>>({});

  const externalPdfInputRef = useRef<HTMLInputElement>(null);

  const workersWithArl = useMemo(
    () => workers.filter((w) => arlFiles.has(w.id)),
    [workers, arlFiles],
  );

  // Auto-populate the canvas on first visit when downloaded ARLs already exist
  const didAutoSeedRef = useRef(false);
  useEffect(() => {
    if (didAutoSeedRef.current) return;
    if (workersWithArl.length > 0 && queue.length === 0) {
      didAutoSeedRef.current = true;
      const seeded: MergeablePdfItem[] = workersWithArl.map((w) => {
        const file = arlFiles.get(w.id)!;
        return {
          id: `arl-${w.id}`,
          file,
          displayName: w.nombre,
          subtitle: `${w.tipoDoc} ${w.documento}`,
          source: 'arl',
          workerId: w.id,
          documento: w.documento,
          lista: w.lista,
        };
      });
      setQueue(seeded);
    }
  }, [workersWithArl, arlFiles, queue.length]);

  // Lazily read real PDF page counts via pdf-lib for items in the queue
  useEffect(() => {
    let cancelled = false;
    const missing = queue.filter((item) => pageCountMap[item.id] === undefined);
    if (missing.length === 0) return;

    (async () => {
      for (const item of missing) {
        if (cancelled) break;
        const pages = await readPdfPageCount(item.file);
        if (!cancelled && pages !== undefined) {
          setPageCountMap((prev) =>
            prev[item.id] === pages ? prev : { ...prev, [item.id]: pages },
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [queue, pageCountMap]);

  const buildItemsForWorkers = (targetWorkers: WorkerRecord[]): MergeablePdfItem[] => {
    const items: MergeablePdfItem[] = [];
    for (const w of targetWorkers) {
      const arl = arlFiles.get(w.id);
      if (arl) {
        items.push({
          id: `arl-${w.id}`,
          file: arl,
          displayName: w.nombre,
          subtitle: `${w.tipoDoc} ${w.documento}`,
          source: 'arl',
          workerId: w.id,
          documento: w.documento,
          lista: w.lista,
        });
      }
      if (includeHvOnLoad) {
        const hv = hvFiles.get(w.id);
        if (hv) {
          items.push({
            id: `hv-${w.id}`,
            file: hv,
            displayName: `${w.nombre} (Hoja de Vida)`,
            subtitle: `${w.tipoDoc} ${w.documento}`,
            source: 'hv',
            workerId: w.id,
            documento: w.documento,
            lista: w.lista,
          });
        }
      }
    }
    return items;
  };

  const handleLoadAllFromVault = () => {
    const items = buildItemsForWorkers(workersWithArl);
    setQueue(items);
    setMergedOutputs([]);
    setRequestFeedback(null);
    if (items.length === 0) {
      onShowNotice('Aún no tienes certificados ARL descargados en la bóveda.', 'error');
    } else {
      onShowNotice(`Se cargaron ${items.length} PDF(s) descargados en el área de unión.`, 'info');
    }
  };

  const handleLoadQuantityFromVault = (qty: number) => {
    const safeQty = Math.max(1, Math.min(qty, workersWithArl.length || qty));
    const slice = workersWithArl.slice(0, safeQty);
    const items = buildItemsForWorkers(slice);
    setQueue(items);
    setMergedOutputs([]);
    setRequestFeedback(
      `Se cargaron los primeros ${items.length} PDF(s) descargados de tu bóveda.`,
    );
  };

  const handleLoadByList = (listName: string) => {
    setSelectedListToLoad(listName);
    if (!listName) return;
    const matching = workersWithArl.filter((w) => (w.lista ?? '') === listName);
    const items = buildItemsForWorkers(matching);
    setQueue(items);
    setMergedOutputs([]);
    setOutputName(`ARL_${listName}_${getCurrentPeriod()}`);
    setRequestFeedback(
      items.length > 0
        ? `Se cargaron ${items.length} PDF(s) de la lista "${listName}".`
        : `No hay PDFs descargados aún para la lista "${listName}".`,
    );
  };

  const handleApplySpecificRequest = () => {
    const raw = requestText.trim();
    if (!raw) return;

    // Check if user requested a quantity like "primeros 5", "10 personas", "todos"
    const lower = normalizeStr(raw);
    if (lower === 'todos' || lower === 'todas' || lower.includes('todo el personal')) {
      handleLoadAllFromVault();
      setRequestFeedback(`Solicitud aplicada: todas las ARL descargadas (${workersWithArl.length}).`);
      return;
    }

    const qtyMatch = lower.match(/(?:primeros?|ultimos?|solo|unir|dame|cantidad)?\s*(\d{1,3})\s*(?:arl|pdfs?|personas?|certificados?)?$/);
    if (qtyMatch && raw.replace(/\D/g, '').length <= 3) {
      const qty = parseInt(qtyMatch[1], 10);
      if (qty > 0 && qty <= 500) {
        const isLast = lower.includes('ultim');
        const slice = isLast ? workersWithArl.slice(-qty) : workersWithArl.slice(0, qty);
        const items = buildItemsForWorkers(slice);
        setQueue(items);
        setMergedOutputs([]);
        setRequestFeedback(
          `Solicitud aplicada: ${isLast ? 'últimos' : 'primeros'} ${items.length} PDF(s) descargados.`,
        );
        return;
      }
    }

    // Otherwise parse comma/newline/semicolon separated names, cédulas, or list names
    const segments = raw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const matchedWorkers: WorkerRecord[] = [];
    const seenIds = new Set<string>();
    const missingPdfNames: string[] = [];
    const notFoundSegments: string[] = [];

    for (const seg of segments) {
      const cleanSeg = normalizeStr(seg);
      const digits = sanitizeDocumentNumber(seg);
      const segTokens = cleanSeg.split(/\s+/).filter((t) => t.length >= 2);

      const found = workers.filter((w) => {
        const wDoc = sanitizeDocumentNumber(w.documento);
        if (digits.length >= 4 && wDoc === digits) return true;
        if (digits.length >= 5 && wDoc.includes(digits)) return true;
        const haystack = normalizeStr(`${w.nombre} ${w.lista ?? ''}`);
        if (haystack.includes(cleanSeg)) return true;
        return segTokens.length > 0 && segTokens.every((t) => haystack.includes(t));
      });

      if (found.length === 0) {
        notFoundSegments.push(seg);
        continue;
      }

      for (const w of found) {
        if (seenIds.has(w.id)) continue;
        seenIds.add(w.id);
        if (arlFiles.has(w.id)) {
          matchedWorkers.push(w);
        } else {
          missingPdfNames.push(w.nombre);
        }
      }
    }

    const items = buildItemsForWorkers(matchedWorkers);
    setQueue(items);
    setMergedOutputs([]);

    const parts: string[] = [`${items.length} PDF(s) seleccionados para unir`];
    if (missingPdfNames.length > 0) {
      parts.push(`${missingPdfNames.length} sin PDF descargado (${missingPdfNames.slice(0, 3).join(', ')})`);
    }
    if (notFoundSegments.length > 0) {
      parts.push(`${notFoundSegments.length} no encontrado(s)`);
    }
    setRequestFeedback(parts.join(' · '));
  };

  const handleAddExternalFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    if (incoming.length === 0) {
      onShowNotice('Selecciona únicamente archivos en formato PDF (.pdf).', 'error');
      return;
    }

    const added: MergeablePdfItem[] = incoming.map((file) => ({
      id: `ext-${crypto.randomUUID()}`,
      file,
      displayName: file.name.replace(/\.pdf$/i, ''),
      subtitle: 'Archivo PDF local',
      source: 'upload',
    }));

    setQueue((prev) => [...prev, ...added]);
    setMergedOutputs([]);
    onShowNotice(`Se agregaron ${added.length} archivo(s) PDF al área de unión.`, 'info');
  };

  const toggleWorkerInQueue = (worker: WorkerRecord) => {
    const targetId = `arl-${worker.id}`;
    setQueue((prev) => {
      const exists = prev.some((item) => item.id === targetId);
      if (exists) {
        return prev.filter((item) => item.id !== targetId);
      }
      const file = arlFiles.get(worker.id);
      if (!file) return prev;
      return [
        ...prev,
        {
          id: targetId,
          file,
          displayName: worker.nombre,
          subtitle: `${worker.tipoDoc} ${worker.documento}`,
          source: 'arl',
          workerId: worker.id,
          documento: worker.documento,
          lista: worker.lista,
        },
      ];
    });
    setMergedOutputs([]);
  };

  const removeItem = (id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
    setMergedOutputs([]);
  };

  const moveItem = (index: number, delta: number) => {
    setQueue((prev) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, moved);
      return copy;
    });
    setMergedOutputs([]);
  };

  const handleDropReorder = (targetId: string) => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    setQueue((prev) => {
      const fromIdx = prev.findIndex((i) => i.id === draggedId);
      const toIdx = prev.findIndex((i) => i.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
    setDraggedId(null);
    setDragOverId(null);
    setMergedOutputs([]);
  };

  const sortQueue = (direction: 'az' | 'za' | 'doc') => {
    setQueue((prev) => {
      const copy = [...prev];
      if (direction === 'az') {
        copy.sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'));
      } else if (direction === 'za') {
        copy.sort((a, b) => b.displayName.localeCompare(a.displayName, 'es'));
      } else {
        copy.sort((a, b) => (a.documento ?? a.displayName).localeCompare(b.documento ?? b.displayName, 'es', { numeric: true }));
      }
      return copy;
    });
    setMergedOutputs([]);
  };

  const totalPages = useMemo(
    () => queue.reduce((sum, item) => sum + (pageCountMap[item.id] ?? 0), 0),
    [queue, pageCountMap],
  );

  const totalBytes = useMemo(
    () => queue.reduce((sum, item) => sum + item.file.size, 0),
    [queue],
  );

  const plannedBatchCount =
    mergeMode === 'batches' && queue.length > 0
      ? Math.ceil(queue.length / Math.max(1, batchSize))
      : queue.length > 0
        ? 1
        : 0;

  const handleMergeAndDownload = async () => {
    if (queue.length === 0) {
      onShowNotice('Agrega al menos un archivo PDF para unir.', 'error');
      return;
    }

    setIsMerging(true);
    setMergedOutputs([]);

    try {
      if (mergeMode === 'single') {
        const result = await mergePdfItemsToSingleBlob(queue, outputName);
        setMergedOutputs([result]);
        triggerBlobDownload(result.blob, result.fileName);
        onShowNotice(
          `PDF completo creado y descargado: ${result.fileName} (${result.fileCount} archivos · ${result.pageCount} páginas).`,
          'info',
        );
        onLogEvent(
          'PDF unido descargado',
          `${result.fileName} · ${result.fileCount} PDFs (${result.pageCount} págs)`,
        );
      } else {
        const safeBatch = Math.max(1, batchSize);
        const batches = await mergePdfItemsInBatches(queue, safeBatch, outputName);
        setMergedOutputs(batches);

        if (batches.length === 1) {
          triggerBlobDownload(batches[0].blob, batches[0].fileName);
        } else {
          await downloadMergedBatchesAsZip(batches, `${outputName}_Lotes_de_${safeBatch}`);
        }

        const totalMergedPages = batches.reduce((s, b) => s + b.pageCount, 0);
        onShowNotice(
          batches.length === 1
            ? `PDF unido descargado: ${batches[0].fileName} (${batches[0].pageCount} págs).`
            : `Se crearon ${batches.length} PDFs unidos en lotes de ${safeBatch} (${totalMergedPages} págs totales) y se descargó el ZIP. También puedes descargar cada lote individual abajo.`,
          'info',
        );
        onLogEvent(
          'PDFs unidos por lotes',
          `${batches.length} lotes de ${safeBatch} · ${queue.length} PDFs`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudieron unir los archivos PDF.';
      onShowNotice(msg, 'error');
    } finally {
      setIsMerging(false);
    }
  };

  const filteredPickerWorkers = useMemo(() => {
    const q = normalizeStr(vaultPickerSearch);
    if (!q) return workersWithArl;
    return workersWithArl.filter((w) =>
      normalizeStr(`${w.nombre} ${w.documento} ${w.lista ?? ''}`).includes(q),
    );
  }, [workersWithArl, vaultPickerSearch]);

  const queueIdSet = useMemo(() => new Set(queue.map((item) => item.id)), [queue]);

  return (
    <div className="space-y-5">
      {/* Top Specific Request & Quick Load Bar */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Unir PDFs descargados — Estudio visual tipo iLovePDF
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Arrastra las tarjetas para definir el orden, pide una cantidad específica o nombres
              concretos, y genera tu PDF completo listo para descargar.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadAllFromVault}
              disabled={workersWithArl.length === 0}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0033A0] bg-[#0033A0]/8 border border-[#0033A0]/20 rounded-md hover:bg-[#0033A0]/15 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5" />
              Cargar todas las ARL ({workersWithArl.length})
            </button>

            <button
              type="button"
              onClick={() => setShowVaultPicker(true)}
              disabled={workersWithArl.length === 0}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              Elegir personas ({workersWithArl.length})
            </button>

            <input
              ref={externalPdfInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  handleAddExternalFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              onClick={() => externalPdfInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Agregar PDFs del equipo
            </button>
          </div>
        </div>

        {/* Specific request & quantity controls */}
        <div className="pt-3 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
          {/* Request by people / cédulas / quantity */}
          <div className="lg:col-span-6 flex items-center gap-2">
            <div className="relative flex-1">
              <Sparkles className="w-3.5 h-3.5 text-[#0033A0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={requestText}
                onChange={(e) => setRequestText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplySpecificRequest();
                  }
                }}
                placeholder="Solicitud rápida: nombres, cédulas o cantidad (ej. Camila, 71384920 o primeros 10)"
                className="w-full h-9 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
              />
            </div>
            <button
              type="button"
              onClick={handleApplySpecificRequest}
              disabled={!requestText.trim()}
              className="h-9 px-3.5 text-xs font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] disabled:bg-slate-200 disabled:text-slate-500 transition-colors whitespace-nowrap shrink-0"
            >
              Aplicar solicitud
            </button>
          </div>

          {/* Quick specific quantity loader */}
          <div className="lg:col-span-4 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-slate-500 whitespace-nowrap">Cantidad:</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, workersWithArl.length)}
              value={loadQuantity}
              onChange={(e) => setLoadQuantity(Math.max(1, Number(e.target.value) || 1))}
              className="w-16 h-9 px-2 text-xs font-mono tabular-nums text-center bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
            />
            <button
              type="button"
              disabled={workersWithArl.length === 0}
              onClick={() => handleLoadQuantityFromVault(loadQuantity)}
              className="h-9 px-3 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              Cargar {loadQuantity} PDFs
            </button>
            {[5, 10, 20].map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={workersWithArl.length === 0}
                onClick={() => {
                  setLoadQuantity(preset);
                  handleLoadQuantityFromVault(preset);
                }}
                className="h-9 px-2 text-xs font-mono text-slate-600 bg-white border border-slate-200 hover:border-[#0033A0] hover:text-[#0033A0] disabled:opacity-40 rounded-md transition-colors"
              >
                {preset}
              </button>
            ))}
          </div>

          {/* Filter by list/plant */}
          <div className="lg:col-span-2">
            {existingLists.length > 0 ? (
              <select
                value={selectedListToLoad}
                onChange={(e) => handleLoadByList(e.target.value)}
                aria-label="Cargar PDFs por lista o planta"
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:border-[#0033A0]"
              >
                <option value="">Por planta/lista...</option>
                {existingLists.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            ) : (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeHvOnLoad}
                  onChange={(e) => setIncludeHvOnLoad(e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                <span>Incluir HV</span>
              </label>
            )}
          </div>
        </div>

        {requestFeedback && (
          <div className="text-xs text-[#0033A0] bg-[#0033A0]/5 border border-[#0033A0]/15 rounded-md px-3 py-2 flex items-center justify-between gap-2">
            <span>{requestFeedback}</span>
            <button
              type="button"
              onClick={() => setRequestFeedback(null)}
              className="text-slate-400 hover:text-slate-700"
              aria-label="Cerrar mensaje"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Main iLovePDF-style 2-Column Studio */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT CANVAS: Visual Draggable PDF Card Grid */}
        <section
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setIsDraggingFiles(true);
            }
          }}
          onDragLeave={() => setIsDraggingFiles(false)}
          onDrop={(e) => {
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              e.preventDefault();
              setIsDraggingFiles(false);
              handleAddExternalFiles(e.dataTransfer.files);
            }
          }}
          className={`lg:col-span-8 bg-slate-100/80 border-2 border-dashed rounded-xl p-5 min-h-[520px] transition-colors ${
            isDraggingFiles
              ? 'border-[#0033A0] bg-[#0033A0]/5'
              : 'border-slate-200'
          }`}
        >
          {queue.length === 0 ? (
            <div className="h-full min-h-[440px] flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-4">
              <div className="w-14 h-14 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-red-600 shadow-xs">
                <FilePlus2 className="w-7 h-7" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-semibold text-slate-900">
                  Selecciona o arrastra tus archivos PDF para unir
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {workersWithArl.length > 0
                    ? `Tienes ${workersWithArl.length} certificado(s) ARL descargados en tu bóveda listos para combinar en un solo PDF o en lotes por cantidad.`
                    : 'Descarga primero las ARL automáticamente desde el Listado de Personal o arrastra archivos PDF desde tu equipo aquí.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {workersWithArl.length > 0 ? (
                  <button
                    type="button"
                    onClick={handleLoadAllFromVault}
                    className="inline-flex items-center gap-2 h-10 px-5 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors"
                  >
                    <Layers className="w-4 h-4" />
                    Cargar {workersWithArl.length} ARL descargadas
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onGoToRoster}
                    className="inline-flex items-center gap-2 h-10 px-5 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors"
                  >
                    Ir a descargar ARL
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => externalPdfInputRef.current?.click()}
                  className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
                >
                  <Upload className="w-4 h-4" />
                  Subir PDFs del equipo
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span className="font-medium">
                  Arrastra las tarjetas para cambiar el orden ({queue.length} archivo(s) en cola)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => sortQueue('az')}
                    title="Ordenar A-Z"
                    className="inline-flex items-center gap-1 h-7 px-2 bg-white border border-slate-200 rounded hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                  >
                    <ArrowDownAZ className="w-3.5 h-3.5" />
                    A-Z
                  </button>
                  <button
                    type="button"
                    onClick={() => sortQueue('za')}
                    title="Ordenar Z-A"
                    className="inline-flex items-center gap-1 h-7 px-2 bg-white border border-slate-200 rounded hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                  >
                    <ArrowUpZA className="w-3.5 h-3.5" />
                    Z-A
                  </button>
                  <button
                    type="button"
                    onClick={() => sortQueue('doc')}
                    title="Ordenar por cédula"
                    className="h-7 px-2 bg-white border border-slate-200 rounded hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                  >
                    Cédula
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQueue([]);
                      setMergedOutputs([]);
                    }}
                    title="Vaciar área de unión"
                    className="inline-flex items-center gap-1 h-7 px-2 bg-white border border-slate-200 rounded hover:bg-red-50 hover:text-red-700 text-[11px] font-medium text-slate-600"
                  >
                    <Trash2 className="w-3 h-3" />
                    Limpiar
                  </button>
                </div>
              </div>

              {/* Document Card Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3.5">
                {queue.map((item, idx) => {
                  const pages = pageCountMap[item.id];
                  const batchNumber =
                    mergeMode === 'batches'
                      ? Math.floor(idx / Math.max(1, batchSize)) + 1
                      : null;
                  const isBeingDragged = draggedId === item.id;
                  const isDropTarget = dragOverId === item.id && draggedId !== item.id;

                  return (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={() => setDraggedId(item.id)}
                      onDragEnd={() => {
                        setDraggedId(null);
                        setDragOverId(null);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (draggedId && draggedId !== item.id) {
                          setDragOverId(item.id);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverId === item.id) setDragOverId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        handleDropReorder(item.id);
                      }}
                      className={`group relative bg-white rounded-lg border transition-all flex flex-col cursor-grab active:cursor-grabbing ${
                        isBeingDragged
                          ? 'opacity-40 border-slate-300'
                          : isDropTarget
                            ? 'border-[#0033A0] ring-2 ring-[#0033A0]/25 scale-[1.01]'
                            : 'border-slate-200 hover:border-slate-300 shadow-xs'
                      }`}
                    >
                      {/* Top bar: Order number + Batch tag + Remove button */}
                      <div className="px-2.5 pt-2 flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="inline-flex items-center justify-center min-w-5 h-5 px-1 rounded bg-slate-900 text-white text-[10px] font-mono font-semibold tabular-nums">
                            {idx + 1}
                          </span>
                          {batchNumber !== null && (
                            <span className="text-[10px] font-mono font-semibold text-[#0033A0] bg-[#0033A0]/10 px-1.5 py-0.5 rounded truncate">
                              Lote {batchNumber}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeItem(item.id)}
                          aria-label={`Quitar ${item.displayName}`}
                          className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Miniature PDF Sheet Graphic */}
                      <div className="px-3 py-3 flex-1 flex flex-col items-center justify-center">
                        <div className="w-full max-w-[104px] aspect-[3/4] rounded border border-slate-200 bg-slate-50 relative flex flex-col justify-between p-2.5 shadow-2xs">
                          <div className="flex items-center justify-between">
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider px-1 py-0.5 rounded ${
                                item.source === 'arl'
                                  ? 'bg-[#0033A0]/10 text-[#0033A0]'
                                  : item.source === 'hv'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {item.source === 'arl' ? 'ARL' : item.source === 'hv' ? 'HV' : 'PDF'}
                            </span>
                            <FileText className="w-3.5 h-3.5 text-red-600" />
                          </div>

                          {/* Stylized document lines */}
                          <div className="space-y-1.5 my-auto py-1">
                            <div className="h-1.5 w-4/5 bg-slate-200 rounded-xs" />
                            <div className="h-1 w-full bg-slate-200/80 rounded-xs" />
                            <div className="h-1 w-3/4 bg-slate-200/80 rounded-xs" />
                            <div className="h-1 w-5/6 bg-slate-200/80 rounded-xs" />
                          </div>

                          <div className="flex items-center justify-between text-[9px] font-mono text-slate-500 pt-1 border-t border-slate-200/80">
                            <span>{pages ? `${pages} pág.` : 'PDF'}</span>
                            <span>{formatBytes(item.file.size)}</span>
                          </div>
                        </div>
                      </div>

                      {/* Footer: Worker name & document + reorder arrows */}
                      <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-100 space-y-1.5">
                        <div className="min-w-0">
                          <p
                            className="text-xs font-semibold text-slate-900 truncate"
                            title={item.displayName}
                          >
                            {item.displayName}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500 truncate">
                            {item.subtitle}
                          </p>
                        </div>

                        <div className="flex items-center justify-between pt-0.5">
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-400">
                            <GripVertical className="w-3 h-3" />
                            Mover
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveItem(idx, -1)}
                              aria-label="Mover antes"
                              className="p-1 rounded border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 disabled:opacity-30"
                            >
                              <ArrowLeft className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === queue.length - 1}
                              onClick={() => moveItem(idx, 1)}
                              aria-label="Mover después"
                              className="p-1 rounded border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 disabled:opacity-30"
                            >
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Add More PDFs Card (classic iLovePDF "+" tile) */}
                <div className="min-h-[220px] rounded-lg border-2 border-dashed border-slate-300 bg-white/60 hover:bg-white hover:border-[#0033A0] transition-colors p-3 flex flex-col items-center justify-center text-center gap-2.5">
                  <div className="w-10 h-10 rounded-full bg-red-600 text-white flex items-center justify-center shadow-xs">
                    <Plus className="w-5 h-5" />
                  </div>
                  <p className="text-xs font-semibold text-slate-800">Añadir más PDFs</p>
                  <div className="flex flex-col gap-1.5 w-full">
                    {workersWithArl.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowVaultPicker(true)}
                        className="w-full h-8 px-2 text-[11px] font-medium text-[#0033A0] bg-[#0033A0]/8 rounded hover:bg-[#0033A0]/15 transition-colors"
                      >
                        Desde bóveda ARL
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => externalPdfInputRef.current?.click()}
                      className="w-full h-8 px-2 text-[11px] font-medium text-slate-700 bg-slate-100 rounded hover:bg-slate-200/80 transition-colors"
                    >
                      Desde tu equipo
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* RIGHT SIDEBAR: Classic iLovePDF Merge Controls & Download CTA */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden lg:sticky lg:top-20">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-base font-bold text-slate-900">Unir PDF</h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {queue.length} archivo(s)
            </span>
          </div>

          <div className="p-5 space-y-5">
            {/* Merge Mode Selector */}
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-slate-700">¿Cómo deseas unir los PDFs?</p>

              <label
                className={`block p-3 rounded-lg border cursor-pointer transition-colors ${
                  mergeMode === 'single'
                    ? 'border-[#0033A0] bg-[#0033A0]/5'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="radio"
                    name="merge-mode"
                    checked={mergeMode === 'single'}
                    onChange={() => {
                      setMergeMode('single');
                      setMergedOutputs([]);
                    }}
                    className="mt-0.5 text-[#0033A0] focus:ring-[#0033A0]"
                  />
                  <div>
                    <p className="text-xs font-semibold text-slate-900">Un solo PDF completo</p>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      Combina los {queue.length} PDF(s) en un único archivo siguiendo el orden de
                      las tarjetas.
                    </p>
                  </div>
                </div>
              </label>

              <label
                className={`block p-3 rounded-lg border cursor-pointer transition-colors ${
                  mergeMode === 'batches'
                    ? 'border-[#0033A0] bg-[#0033A0]/5'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="radio"
                    name="merge-mode"
                    checked={mergeMode === 'batches'}
                    onChange={() => {
                      setMergeMode('batches');
                      setMergedOutputs([]);
                    }}
                    className="mt-0.5 text-[#0033A0] focus:ring-[#0033A0]"
                  />
                  <div className="flex-1 space-y-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-900">
                        Unir por cantidades específicas (lotes)
                      </p>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        Agrupa automáticamente cada N archivos en PDFs independientes.
                      </p>
                    </div>

                    {mergeMode === 'batches' && (
                      <div className="pt-1 space-y-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-600">PDFs por lote:</span>
                          <input
                            type="number"
                            min={1}
                            max={500}
                            value={batchSize}
                            onChange={(e) => {
                              setBatchSize(Math.max(1, Number(e.target.value) || 1));
                              setMergedOutputs([]);
                            }}
                            className="w-16 h-8 px-2 text-xs font-mono text-center bg-white border border-slate-300 rounded focus:outline-none focus:border-[#0033A0]"
                          />
                          <div className="flex items-center gap-1">
                            {[3, 5, 10, 20].map((n) => (
                              <button
                                key={n}
                                type="button"
                                onClick={() => {
                                  setBatchSize(n);
                                  setMergedOutputs([]);
                                }}
                                className={`h-7 px-2 text-[11px] font-mono rounded border transition-colors ${
                                  batchSize === n
                                    ? 'bg-[#0033A0] text-white border-[#0033A0]'
                                    : 'bg-white text-slate-600 border-slate-200 hover:border-[#0033A0]'
                                }`}
                              >
                                {n}
                              </button>
                            ))}
                          </div>
                        </div>

                        {queue.length > 0 && (
                          <p className="text-[11px] font-mono text-[#0033A0]">
                            Resultado: {plannedBatchCount} archivo(s) PDF unido(s)
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </label>
            </div>

            {/* Output file name */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Nombre del archivo final
              </label>
              <div className="flex items-center">
                <input
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  placeholder="ARL_Unidas_2026-12"
                  className="flex-1 h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-l-md focus:outline-none focus:border-[#0033A0]"
                />
                <span className="h-9 px-2.5 inline-flex items-center text-xs font-mono text-slate-500 bg-slate-100 border border-l-0 border-slate-300 rounded-r-md">
                  .pdf
                </span>
              </div>
            </div>

            {/* Live summary metrics */}
            <div className="grid grid-cols-3 divide-x divide-slate-200 border border-slate-200 rounded-lg bg-slate-50 text-center py-2.5">
              <div>
                <p className="text-[10px] text-slate-500">PDFs</p>
                <p className="text-sm font-mono font-semibold text-slate-900 tabular-nums">
                  {queue.length}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-slate-500">Páginas</p>
                <p className="text-sm font-mono font-semibold text-slate-900 tabular-nums">
                  {totalPages || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-slate-500">Peso aprox.</p>
                <p className="text-sm font-mono font-semibold text-slate-900 tabular-nums">
                  {totalBytes > 0 ? formatBytes(totalBytes) : '—'}
                </p>
              </div>
            </div>

            {/* Primary Merge CTA (iLovePDF style bold action button) */}
            <button
              type="button"
              disabled={queue.length === 0 || isMerging}
              onClick={handleMergeAndDownload}
              className="w-full h-12 px-5 rounded-lg text-sm font-bold text-white bg-red-600 hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-500 transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
            >
              {isMerging ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Uniendo {queue.length} PDF(s)...
                </>
              ) : (
                <>
                  <Layers className="w-4 h-4" />
                  {mergeMode === 'single'
                    ? `Unir ${queue.length} PDF y descargar`
                    : `Crear ${plannedBatchCount} lote(s) y descargar`}
                </>
              )}
            </button>

            {/* Generated Result Downloads */}
            {mergedOutputs.length > 0 && (
              <div className="pt-4 border-t border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="w-4 h-4" />
                    PDF listo para descargar
                  </span>
                  {mergedOutputs.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        void downloadMergedBatchesAsZip(
                          mergedOutputs,
                          `${outputName}_Lotes_de_${batchSize}`,
                        )
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0033A0] hover:underline"
                    >
                      <FolderArchive className="w-3.5 h-3.5" />
                      Descargar todo (.ZIP)
                    </button>
                  )}
                </div>

                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {mergedOutputs.map((out) => (
                    <div
                      key={out.id}
                      className="p-2.5 rounded-md bg-emerald-50/70 border border-emerald-200 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-mono font-semibold text-slate-900 truncate">
                          {out.fileName}
                        </p>
                        <p className="text-[11px] text-slate-600 font-mono tabular-nums">
                          {out.fileCount} PDF(s) · {out.pageCount} pág. ·{' '}
                          {formatBytes(out.blob.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => triggerBlobDownload(out.blob, out.fileName)}
                        className="inline-flex items-center gap-1 h-8 px-2.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Descargar
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Vault Picker Modal: Select specific people from downloaded ARLs */}
      {showVaultPicker && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vault-picker-title"
        >
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl shadow-xl overflow-hidden max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 id="vault-picker-title" className="text-sm font-semibold text-slate-900">
                  Elegir certificados ARL descargados ({workersWithArl.length})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Marca o desmarca las personas que deseas incluir en el PDF unido.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowVaultPicker(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Cerrar selector"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={vaultPickerSearch}
                  onChange={(e) => setVaultPickerSearch(e.target.value)}
                  placeholder="Buscar por nombre, cédula o planta..."
                  className="w-full h-9 pl-8 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#0033A0]"
                />
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={filteredPickerWorkers.length === 0}
                  onClick={() => {
                    const existingIds = new Set(queue.map((item) => item.id));
                    const toAdd = buildItemsForWorkers(filteredPickerWorkers).filter(
                      (item) => item.source === 'arl' && !existingIds.has(item.id),
                    );
                    if (toAdd.length > 0) {
                      setQueue((prev) => [...prev, ...toAdd]);
                      setMergedOutputs([]);
                    }
                  }}
                  className="h-9 px-3 text-xs font-medium text-[#0033A0] bg-[#0033A0]/8 rounded-md hover:bg-[#0033A0]/15 disabled:opacity-40 whitespace-nowrap transition-colors"
                >
                  Marcar todos
                </button>
                <button
                  type="button"
                  disabled={!filteredPickerWorkers.some((w) => queueIdSet.has(`arl-${w.id}`))}
                  onClick={() => {
                    const targetIds = new Set(filteredPickerWorkers.map((w) => `arl-${w.id}`));
                    setQueue((prev) => prev.filter((item) => !targetIds.has(item.id)));
                    setMergedOutputs([]);
                  }}
                  className="h-9 px-3 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200/80 disabled:opacity-40 whitespace-nowrap transition-colors"
                >
                  Desmarcar todos
                </button>
              </div>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 flex-1">
              {filteredPickerWorkers.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No se encontraron ARL descargadas con ese criterio.
                </div>
              ) : (
                filteredPickerWorkers.map((w) => {
                  const checked = queueIdSet.has(`arl-${w.id}`);
                  const file = arlFiles.get(w.id);
                  return (
                    <label
                      key={w.id}
                      className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleWorkerInQueue(w)}
                          className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 truncate">
                            {w.nombre}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500 truncate">
                            {w.tipoDoc} {w.documento}
                            {w.lista ? ` · ${w.lista}` : ''} ·{' '}
                            {buildExpectedPdfFilename(w.documento, w.nombre)}
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">
                        {file ? formatBytes(file.size) : ''}
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
              <span className="text-xs font-mono text-slate-600">
                {queue.length} archivo(s) en el área de unión
              </span>
              <button
                type="button"
                onClick={() => setShowVaultPicker(false)}
                className="h-9 px-4 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A]"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
