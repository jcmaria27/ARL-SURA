import React, { useMemo } from 'react';
import { Download, FileSpreadsheet, FolderArchive, FolderDown, Terminal } from 'lucide-react';
import type {
  AutomationConfig,
  DocumentType,
  SessionEvent,
  WorkerRecord,
} from '../types/arl';
import { DOCUMENT_TYPE_LABELS } from '../types/arl';
import { formatShortDate } from '../utils/arlFormat';

interface ReportsViewProps {
  workers: WorkerRecord[];
  pdfFiles: Map<string, File>;
  config: AutomationConfig;
  events: SessionEvent[];
  onExportControlReport: () => void;
  onExportPersonalExcel: () => void;
  onExportCertificatesZip: () => Promise<void>;
  onSaveIndividualPdfs: () => Promise<void>;
  onExportAutomationZip: () => Promise<void>;
}

export function ReportsView({
  workers,
  pdfFiles,
  config,
  events,
  onExportControlReport,
  onExportPersonalExcel,
  onExportCertificatesZip,
  onSaveIndividualPdfs,
  onExportAutomationZip,
}: ReportsViewProps) {
  const stats = useMemo(() => {
    const total = workers.length;
    const descargado = workers.filter((w) => w.estado === 'descargado').length;
    const pendiente = workers.filter((w) => w.estado === 'pendiente').length;
    const sinAfiliacion = workers.filter((w) => w.estado === 'sin_afiliacion').length;
    const error = workers.filter((w) => w.estado === 'error').length;

    const byDocType = new Map<DocumentType, number>();
    for (const w of workers) {
      byDocType.set(w.tipoDoc, (byDocType.get(w.tipoDoc) ?? 0) + 1);
    }

    return {
      total,
      descargado,
      pendiente,
      sinAfiliacion,
      error,
      completionPct: total > 0 ? Math.round((descargado / total) * 100) : 0,
      byDocType: Array.from(byDocType.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [workers]);

  return (
    <div className="space-y-6">
      {/* Breakdown Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex items-baseline justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Estado del lote de certificados ARL
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Distribución actualizada de los registros cargados en tu sesión
              </p>
            </div>
            <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {stats.completionPct}%
            </span>
          </div>

          <div className="h-2 bg-slate-100 rounded-full overflow-hidden flex">
            {stats.total > 0 && (
              <>
                <div
                  className="bg-emerald-600 h-full"
                  style={{ width: `${(stats.descargado / stats.total) * 100}%` }}
                />
                <div
                  className="bg-amber-500 h-full"
                  style={{ width: `${(stats.sinAfiliacion / stats.total) * 100}%` }}
                />
                <div
                  className="bg-red-600 h-full"
                  style={{ width: `${(stats.error / stats.total) * 100}%` }}
                />
              </>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-slate-200">
            <div>
              <p className="text-xs text-slate-500">Descargado OK</p>
              <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-emerald-700">
                {stats.descargado}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Pendiente</p>
              <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                {stats.pendiente}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Sin afiliación</p>
              <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-amber-700">
                {stats.sinAfiliacion}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Error / Revisar</p>
              <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-red-700">
                {stats.error}
              </p>
            </div>
          </div>
        </section>

        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Composición por tipo de documento
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Conteo exacto para configurar el selector de tipo de documento en SURA
          </p>

          {stats.byDocType.length === 0 ? (
            <p className="mt-6 text-sm text-slate-500">
              No hay registros cargados aún.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100">
              {stats.byDocType.map(([type, count]) => (
                <li key={type} className="py-2.5 flex items-center justify-between text-sm">
                  <span className="text-slate-700">
                    <span className="font-mono font-medium text-slate-900">{type}</span>
                    <span className="mx-2 text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-xs text-slate-500">{DOCUMENT_TYPE_LABELS[type]}</span>
                  </span>
                  <span className="font-mono tabular-nums font-medium text-slate-900">
                    {count}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Exports List */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Entregables y exportaciones
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Genera en un clic los archivos exactos que produce o consume tu flujo de ARL SURA
          </p>
        </div>

        <div className="divide-y divide-slate-200">
          <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <FileSpreadsheet className="w-5 h-5 text-slate-500 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900 font-mono">
                  {config.reportOutputName}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Libro Excel con hoja de resumen ejecutivo y detalle por trabajador (documento,
                  estado, nombre del PDF esperado y observaciones).
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={workers.length === 0}
              onClick={onExportControlReport}
              className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-white bg-[#0033A0] hover:bg-[#00267A] disabled:bg-slate-200 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Descargar Excel
            </button>
          </div>

          <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <FileSpreadsheet className="w-5 h-5 text-slate-500 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900 font-mono">
                  {config.excelInputName}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Listado limpio y normalizado (columnas <span className="font-mono">Nombre</span>,{' '}
                  <span className="font-mono">Tipo_Doc</span>,{' '}
                  <span className="font-mono">Documento</span>) listo para el script Python.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onExportPersonalExcel}
              className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Descargar listado
            </button>
          </div>

          <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <FolderDown className="w-5 h-5 text-slate-500 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Guardar PDFs de forma individual (sin ZIP)
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Guarda cada uno de los {pdfFiles.size} certificado(s) por separado en una carpeta
                  de tu equipo (con subcarpeta por empleado si está activado). Todos quedan guardados
                  en la bóveda mensual.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={pdfFiles.size === 0}
              onClick={onSaveIndividualPdfs}
              className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <FolderDown className="w-3.5 h-3.5" />
              Guardar individuales ({pdfFiles.size})
            </button>
          </div>

          <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <FolderArchive className="w-5 h-5 text-slate-500 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900 font-mono">
                  {config.outputFolder}.zip
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Carpeta comprimida con los {pdfFiles.size} certificado(s) PDF adjuntados, cada uno
                  renombrado como <span className="font-mono">ARL_Documento_Nombre.pdf</span>.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={pdfFiles.size === 0}
              onClick={onExportCertificatesZip}
              className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              Descargar ZIP ({pdfFiles.size})
            </button>
          </div>

          <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Terminal className="w-5 h-5 text-slate-500 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900 font-mono">
                  Automatizacion_ARL_SURA.zip
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Paquete completo para Windows/macOS: <span className="font-mono">descargar_arl.py</span>,{' '}
                  <span className="font-mono">{config.excelInputName}</span>,{' '}
                  <span className="font-mono">requirements.txt</span> y lanzadores automáticos.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onExportAutomationZip}
              className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              Descargar paquete
            </button>
          </div>
        </div>
      </section>

      {/* Session Activity Log */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Actividad reciente de esta sesión
          </h2>
        </div>

        {events.length === 0 ? (
          <div className="px-6 py-8 text-sm text-slate-500">
            Aún no se han registrado acciones en esta sesión.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {events.slice(0, 15).map((ev) => (
              <li
                key={ev.id}
                className="px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{ev.action}</span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-600">{ev.detail}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-400">
                  {formatShortDate(ev.timestamp)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
