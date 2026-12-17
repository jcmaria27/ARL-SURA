import React, { useEffect, useState } from 'react';
import { AlertCircle, UserPlus, X, Zap } from 'lucide-react';
import type { DocumentType, WorkerRecord } from '../types/arl';
import { DOCUMENT_TYPE_LABELS } from '../types/arl';
import { sanitizeDocumentNumber } from '../utils/arlFormat';

interface AddWorkerModalProps {
  open: boolean;
  initialQuery?: string;
  existingWorkers: WorkerRecord[];
  existingLists: string[];
  onClose: () => void;
  onSubmit: (input: {
    nombre: string;
    tipoDoc: DocumentType;
    documento: string;
    lista?: string;
    downloadNow: boolean;
  }) => Promise<void> | void;
}

export function AddWorkerModal({
  open,
  initialQuery = '',
  existingWorkers,
  existingLists,
  onClose,
  onSubmit,
}: AddWorkerModalProps) {
  const [nombre, setNombre] = useState('');
  const [tipoDoc, setTipoDoc] = useState<DocumentType>('CC');
  const [documento, setDocumento] = useState('');
  const [lista, setLista] = useState('');
  const [downloadNow, setDownloadNow] = useState(true);

  useEffect(() => {
    if (!open) return;
    const trimmed = initialQuery.trim();
    if (!trimmed) {
      setNombre('');
      setDocumento('');
    } else if (/^[\d.\s-]+$/.test(trimmed)) {
      setDocumento(sanitizeDocumentNumber(trimmed));
      setNombre('');
    } else {
      setNombre(trimmed);
      setDocumento('');
    }
    setTipoDoc('CC');
    setDownloadNow(true);
  }, [open, initialQuery]);

  if (!open) return null;

  const cleanDoc = sanitizeDocumentNumber(documento);
  const existingDuplicate = cleanDoc
    ? existingWorkers.find((w) => sanitizeDocumentNumber(w.documento) === cleanDoc)
    : undefined;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = nombre.trim().replace(/\s+/g, ' ');
    if (!cleanName || !cleanDoc) return;
    onSubmit({
      nombre: cleanName,
      tipoDoc,
      documento: cleanDoc,
      lista: lista.trim() || undefined,
      downloadNow,
    });
    setNombre('');
    setDocumento('');
    setLista('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-worker-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#0033A0]" />
            <h2 id="add-worker-modal-title" className="text-base font-semibold text-slate-900">
              Ingresar nueva persona a planta
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana"
            className="p-1 text-slate-400 hover:text-slate-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            Registra un nuevo trabajador en tu base de datos de planta y descarga inmediatamente su
            certificado actualizado desde ARL SURA.
          </p>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Nombre completo
            </label>
            <input
              type="text"
              required
              autoFocus
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Ej. Julián David Herrera Cano"
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Tipo de documento
              </label>
              <select
                value={tipoDoc}
                onChange={(e) => setTipoDoc(e.target.value as DocumentType)}
                className="w-full h-10 px-2.5 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0]"
              >
                {(Object.keys(DOCUMENT_TYPE_LABELS) as DocumentType[]).map((key) => (
                  <option key={key} value={key}>
                    {key} — {DOCUMENT_TYPE_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-7">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Número de documento
              </label>
              <input
                type="text"
                required
                value={documento}
                onChange={(e) => setDocumento(e.target.value)}
                placeholder="Ej. 1037612485"
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
              />
            </div>
          </div>

          {existingDuplicate && (
            <div className="px-3 py-2.5 bg-amber-50 border border-amber-200 rounded-md flex items-start gap-2 text-xs text-amber-900">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span>
                El documento <span className="font-mono font-semibold">{cleanDoc}</span> ya existe
                en la base de datos a nombre de{' '}
                <span className="font-semibold">{existingDuplicate.nombre}</span>. Al guardar se
                actualizará su registro sin duplicarlo.
              </span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Planta / Lista / Sede (opcional)
            </label>
            <input
              type="text"
              list="existing-plant-lists"
              value={lista}
              onChange={(e) => setLista(e.target.value)}
              placeholder="Ej. Planta Principal, Ingresos Diciembre, Obra Norte..."
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
            />
            {existingLists.length > 0 && (
              <datalist id="existing-plant-lists">
                {existingLists.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            )}
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-md bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={downloadNow}
              onChange={(e) => setDownloadNow(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
            />
            <span className="text-xs text-slate-700 leading-relaxed">
              <span className="font-semibold text-slate-900 block">
                Descargar certificado ARL SURA automáticamente al guardar
              </span>
              Consulta el portal oficial de inmediato y guarda el PDF individual en tu bóveda.
            </span>
          </label>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 h-10 px-5 text-xs font-semibold text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] transition-colors"
            >
              {downloadNow ? <Zap className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
              {downloadNow ? 'Guardar y descargar ARL' : 'Guardar en planta'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
