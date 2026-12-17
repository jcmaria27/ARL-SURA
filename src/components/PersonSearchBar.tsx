import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eye, Loader2, RefreshCw, Search, UserPlus, X, Zap } from 'lucide-react';
import type { WorkerRecord } from '../types/arl';
import { STATUS_LABELS } from '../types/arl';
import {
  buildExpectedPdfFilename,
  formatBytes,
  formatShortDate,
  triggerBlobDownload,
} from '../utils/arlFormat';

interface PersonSearchBarProps {
  workers: WorkerRecord[];
  pdfFiles: Map<string, File>;
  hvFiles: Map<string, File>;
  autoRunning: boolean;
  singleDownloadingId: string | null;
  onAutoDownloadSingle: (workerId: string) => Promise<void>;
  onConsultPerson: (worker: WorkerRecord) => void;
  onSelectPersonInRoster: (worker: WorkerRecord) => void;
  onQuickAddFromQuery: (query: string) => void;
}

function normalizeText(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function PersonSearchBar({
  workers,
  pdfFiles,
  hvFiles,
  autoRunning,
  singleDownloadingId,
  onAutoDownloadSingle,
  onConsultPerson,
  onSelectPersonInRoster,
  onQuickAddFromQuery,
}: PersonSearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const matches = useMemo(() => {
    const clean = normalizeText(query);
    if (!clean) return [];
    const tokens = clean.split(/\s+/).filter(Boolean);
    return workers.filter((w) => {
      const haystack = normalizeText(`${w.nombre} ${w.documento} ${w.tipoDoc} ${w.lista ?? ''}`);
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [query, workers]);

  const trimmed = query.trim();

  return (
    <div ref={containerRef} className="relative flex-1 max-w-md min-w-[180px]">
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          placeholder="Consultar persona o cédula guardada..."
          aria-label="Consultar persona o cédula guardada en toda la base de datos"
          className="w-full h-9 pl-9 pr-8 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15 transition-colors"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setOpen(false);
            }}
            aria-label="Limpiar búsqueda"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && trimmed.length > 0 && (
        <div className="absolute left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-lg shadow-lg z-40 overflow-hidden">
          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
            <span className="font-mono tabular-nums">
              {matches.length} coincidencia(s) en {workers.length} guardados
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onQuickAddFromQuery(trimmed);
              }}
              className="inline-flex items-center gap-1 text-[#0033A0] font-medium hover:underline"
            >
              <UserPlus className="w-3 h-3" />
              Ingresar nueva
            </button>
          </div>

          {matches.length === 0 ? (
            <div className="px-4 py-5 text-center space-y-2.5">
              <p className="text-xs text-slate-600">
                No encontramos a <span className="font-semibold text-slate-900">"{trimmed}"</span>{' '}
                en la base de datos guardada.
              </p>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onQuickAddFromQuery(trimmed);
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Registrar, consultar en ARL SURA y guardar
              </button>
            </div>
          ) : (
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {matches.slice(0, 8).map((worker) => {
                const pdf = pdfFiles.get(worker.id);
                const hasHv = hvFiles.has(worker.id) || Boolean(worker.hvFileName);
                const expectedName = buildExpectedPdfFilename(worker.documento, worker.nombre);
                const isBusy = singleDownloadingId === worker.id;

                return (
                  <div
                    key={worker.id}
                    className="px-3.5 py-2.5 hover:bg-slate-50 transition-colors flex items-center justify-between gap-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onConsultPerson(worker);
                      }}
                      className="min-w-0 text-left flex-1"
                    >
                      <p className="text-xs font-semibold text-slate-900 truncate hover:text-[#0033A0]">
                        {worker.nombre}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono tabular-nums truncate mt-0.5">
                        {worker.tipoDoc} {worker.documento}
                        {worker.lista ? ` · ${worker.lista}` : ''} ·{' '}
                        <span
                          className={
                            worker.estado === 'descargado'
                              ? 'text-emerald-700 font-medium'
                              : worker.estado === 'sin_afiliacion'
                                ? 'text-amber-700 font-medium'
                                : worker.estado === 'error'
                                  ? 'text-red-700 font-medium'
                                  : 'text-slate-500'
                          }
                        >
                          {STATUS_LABELS[worker.estado]}
                        </span>
                        {hasHv ? ' · HV' : ''}
                      </p>
                      {(worker.lastSearchedAt || worker.updatedAt) && (
                        <p className="text-[10px] text-slate-400 truncate mt-0.5">
                          Guardado: {formatShortDate(worker.lastSearchedAt || worker.updatedAt)}
                          {worker.arlVersion ? ` · v${worker.arlVersion}` : ''}
                        </p>
                      )}
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onConsultPerson(worker);
                        }}
                        title="Consultar expediente guardado y archivos"
                        className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 transition-colors"
                      >
                        <Eye className="w-3 h-3" />
                        Ver
                      </button>

                      {pdf && (
                        <button
                          type="button"
                          onClick={() => triggerBlobDownload(pdf, expectedName)}
                          title={`Descargar PDF guardado (${formatBytes(pdf.size)})`}
                          className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded hover:bg-emerald-100 transition-colors"
                        >
                          <Download className="w-3 h-3" />
                          PDF
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={autoRunning || singleDownloadingId !== null}
                        onClick={() => {
                          void onAutoDownloadSingle(worker.id);
                        }}
                        title="Nueva búsqueda en ARL SURA para actualizar el archivo de esta persona"
                        className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-white bg-[#0033A0] rounded hover:bg-[#00267A] disabled:opacity-50 transition-colors"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : pdf ? (
                          <RefreshCw className="w-3 h-3" />
                        ) : (
                          <Zap className="w-3 h-3" />
                        )}
                        {pdf ? 'Actualizar' : 'Buscar ARL'}
                      </button>
                    </div>
                  </div>
                );
              })}

              {matches.length > 8 && (
                <div className="px-3.5 py-2 text-center bg-slate-50">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onSelectPersonInRoster(matches[0]);
                    }}
                    className="text-[11px] font-medium text-[#0033A0] hover:underline"
                  >
                    Ver los {matches.length} resultados en Listado de Personal
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
