import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ClipboardList,
  Database,
  FileSpreadsheet,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { WorkerRecord } from '../types/arl';
import { sanitizeDocumentNumber } from '../utils/arlFormat';
import { parseExcelRosterFile, parsePastedRosterText } from '../utils/excelService';

interface ImportListModalProps {
  open: boolean;
  existingWorkers: WorkerRecord[];
  existingLists: string[];
  onClose: () => void;
  onConfirmImport: (payload: {
    incoming: WorkerRecord[];
    mode: 'append' | 'replace';
    listTag: string;
    sourceLabel: string;
    downloadNewNow: boolean;
  }) => void;
}

export function ImportListModal({
  open,
  existingWorkers,
  existingLists,
  onClose,
  onConfirmImport,
}: ImportListModalProps) {
  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const [listTag, setListTag] = useState('');
  const [downloadNewNow, setDownloadNewNow] = useState(true);
  const [fileName, setFileName] = useState('');
  const [fileWorkers, setFileWorkers] = useState<WorkerRecord[]>([]);
  const [fileError, setFileError] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingDocs = useMemo(
    () => new Set(existingWorkers.map((w) => sanitizeDocumentNumber(w.documento)).filter(Boolean)),
    [existingWorkers],
  );

  const pastedWorkers = useMemo(
    () => (tab === 'paste' && pastedText.trim() ? parsePastedRosterText(pastedText, listTag) : []),
    [tab, pastedText, listTag],
  );

  const activeIncoming = tab === 'file' ? fileWorkers : pastedWorkers;

  const stats = useMemo(() => {
    const seenIncoming = new Set<string>();
    let newCount = 0;
    let duplicateCount = 0;

    for (const w of activeIncoming) {
      const doc = sanitizeDocumentNumber(w.documento);
      if (mode === 'append' && doc && (existingDocs.has(doc) || seenIncoming.has(doc))) {
        duplicateCount += 1;
      } else {
        if (doc) seenIncoming.add(doc);
        newCount += 1;
      }
    }

    return { total: activeIncoming.length, newCount, duplicateCount };
  }, [activeIncoming, existingDocs, mode]);

  if (!open) return null;

  const handleFileSelected = async (file: File) => {
    setFileError('');
    try {
      const result = await parseExcelRosterFile(file);
      setFileWorkers(result.workers);
      setFileName(file.name);
      if (!listTag) {
        const cleanBase = file.name.replace(/\.(xlsx|csv|txt)$/i, '').replace(/[_-]+/g, ' ').trim();
        if (cleanBase && cleanBase.toLowerCase() !== 'personal arl') {
          setListTag(cleanBase.slice(0, 40));
        }
      }
    } catch (err) {
      setFileWorkers([]);
      setFileName('');
      setFileError(err instanceof Error ? err.message : 'No se pudo leer el archivo seleccionado.');
    }
  };

  const resetAndClose = () => {
    setFileWorkers([]);
    setFileName('');
    setFileError('');
    setPastedText('');
    setListTag('');
    onClose();
  };

  const handleConfirm = () => {
    if (activeIncoming.length === 0) return;
    onConfirmImport({
      incoming: activeIncoming,
      mode,
      listTag: listTag.trim(),
      sourceLabel: tab === 'file' ? fileName || 'Archivo Excel' : 'Lista pegada manualmente',
      downloadNewNow,
    });
    resetAndClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-list-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[#0033A0]" />
            <h2 id="import-list-modal-title" className="text-base font-semibold text-slate-900">
              Ingresar lista completa a la base de datos
            </h2>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Cerrar ventana"
            className="p-1 text-slate-400 hover:text-slate-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Input method tabs */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
            <button
              type="button"
              onClick={() => setTab('file')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                tab === 'file'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Subir Excel / CSV
            </button>
            <button
              type="button"
              onClick={() => setTab('paste')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                tab === 'paste'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              Pegar listado rápido
            </button>
          </div>

          {tab === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleFileSelected(dropped);
              }}
              className={`border border-dashed rounded-lg px-5 py-7 text-center transition-colors ${
                isDragging
                  ? 'border-[#0033A0] bg-[#0033A0]/5'
                  : fileWorkers.length > 0
                    ? 'border-emerald-300 bg-emerald-50/40'
                    : 'border-slate-300 bg-slate-50/60'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.csv,.txt"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleFileSelected(file);
                    e.target.value = '';
                  }
                }}
              />

              <Upload className="w-6 h-6 text-slate-400 mx-auto mb-2" />
              {fileWorkers.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-slate-900">{fileName}</p>
                  <p className="text-xs text-emerald-700 font-mono tabular-nums">
                    {fileWorkers.length} trabajador(es) detectado(s)
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-2 text-xs font-medium text-[#0033A0] hover:underline"
                  >
                    Cambiar archivo
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm font-medium text-slate-800">
                    Arrastra tu archivo Excel (.xlsx) o CSV aquí
                  </p>
                  <p className="text-xs text-slate-500">
                    Detecta automáticamente columnas de Nombre, Tipo_Doc, Documento y Lista/Planta.
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-1 inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A]"
                  >
                    Seleccionar archivo
                  </button>
                </div>
              )}

              {fileError && (
                <div className="mt-3 inline-flex items-center gap-1.5 text-xs text-red-700">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{fileError}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Pega tu listado directamente desde Excel, WhatsApp o correo (una persona por línea)
              </label>
              <textarea
                rows={6}
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
                placeholder={
                  'Ejemplos válidos:\nCamila Restrepo Gómez, CC, 1037612485\nAndrés Montoya - 71384920\n1017245903 Valentina Ospina'
                }
                className="w-full p-3 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
              />
              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                {pastedWorkers.length} persona(s) reconocida(s) en el texto pegado
              </p>
            </div>
          )}

          {/* List/Plant tag & merge mode */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Nombre de esta lista / planta (opcional)
              </label>
              <input
                type="text"
                list="import-existing-lists"
                value={listTag}
                onChange={(e) => setListTag(e.target.value)}
                placeholder="Ej. Planta Sur, Contratistas, Turno B..."
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0]"
              />
              {existingLists.length > 0 && (
                <datalist id="import-existing-lists">
                  {existingLists.map((l) => (
                    <option key={l} value={l} />
                  ))}
                </datalist>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                ¿Cómo guardar en la base de datos?
              </label>
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === 'append'}
                    onChange={() => setMode('append')}
                    className="text-[#0033A0] focus:ring-[#0033A0]"
                  />
                  <span>
                    <strong className="font-semibold">Conservar base y actualizar</strong> (mantiene{' '}
                    {existingWorkers.length} guardados)
                  </span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === 'replace'}
                    onChange={() => setMode('replace')}
                    className="text-[#0033A0] focus:ring-[#0033A0]"
                  />
                  <span>Reemplazar todo el listado actual</span>
                </label>
              </div>
            </div>
          </div>

          {/* Preview summary */}
          {stats.total > 0 && (
            <div className="px-4 py-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <div>
                {mode === 'append' ? (
                  <>
                    Se agregarán{' '}
                    <span className="font-mono font-semibold text-emerald-700">
                      +{stats.newCount}
                    </span>{' '}
                    nuevo(s)
                    {stats.duplicateCount > 0 && (
                      <span className="text-slate-600">
                        {' '}
                        y se actualizarán{' '}
                        <span className="font-mono font-semibold text-[#0033A0]">
                          {stats.duplicateCount}
                        </span>{' '}
                        persona(s) ya guardada(s) conservando su historial
                      </span>
                    )}
                    . Total en base:{' '}
                    <span className="font-mono font-semibold text-slate-900">
                      {existingWorkers.length + stats.newCount}
                    </span>
                    .
                  </>
                ) : (
                  <>
                    Se reemplazará el listado con{' '}
                    <span className="font-mono font-semibold text-slate-900">{stats.total}</span>{' '}
                    trabajador(es) (los PDFs previos coincidentes por cédula se mantienen vinculados).
                  </>
                )}
              </div>
            </div>
          )}

          <label className="flex items-start gap-2.5 p-3 rounded-md bg-[#0033A0]/5 border border-[#0033A0]/20 cursor-pointer">
            <input
              type="checkbox"
              checked={downloadNewNow}
              onChange={(e) => setDownloadNewNow(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
            />
            <span className="text-xs text-slate-700 leading-relaxed">
              <span className="font-semibold text-slate-900 block">
                Consultar ARL SURA y actualizar el archivo de cada persona de esta lista
              </span>
              Al finalizar la carga, consulta SURA de inmediato para cada persona del listado y
              reemplaza su certificado PDF con la versión más reciente.
            </span>
          </label>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={resetAndClose}
            className="h-10 px-4 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={stats.total === 0}
            onClick={handleConfirm}
            className="inline-flex items-center gap-1.5 h-10 px-5 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] disabled:bg-slate-300 disabled:text-slate-500 transition-colors"
          >
            {downloadNewNow ? <Zap className="w-3.5 h-3.5" /> : <Database className="w-3.5 h-3.5" />}
            {mode === 'append'
              ? stats.newCount === 0 && stats.duplicateCount > 0
                ? `Actualizar ${stats.duplicateCount} registro(s)${downloadNewNow ? ' y renovar ARL' : ''}`
                : `Guardar ${stats.total} en base${downloadNewNow ? ' y actualizar ARL' : ''}`
              : `Cargar ${stats.total} registros${downloadNewNow ? ' y actualizar ARL' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
