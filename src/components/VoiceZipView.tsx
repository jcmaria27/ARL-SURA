import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  Check,
  FolderArchive,
  FolderDown,
  Loader2,
  Mic,
  Send,
  Square,
  Upload,
} from 'lucide-react';
import type { WorkerRecord } from '../types/arl';
import { postJsonSafe } from '../utils/apiClient';
import { formatPeriodLabel, getCurrentPeriod } from '../utils/pdfVaultDb';
import {
  downloadCertificatesZip,
  saveIndividualPdfsToFolderOrDownloads,
} from '../utils/playwrightGenerator';

interface VoiceZipViewProps {
  workers: WorkerRecord[];
  arlFiles: Map<string, File>;
  hvFiles: Map<string, File>;
  onBulkMatchArlPdfs: (files: FileList) => void;
  onStartMonthlyRenewal: () => void;
  onLogEvent: (action: string, detail: string) => void;
  onShowNotice: (text: string, tone?: 'info' | 'error') => void;
}

type DocScope = 'arl' | 'hv' | 'both';

interface VoiceAnalysisResponse {
  transcript: string;
  selectionMode: 'one' | 'some' | 'all';
  documentScope: DocScope;
  matchedWorkerIds: string[];
  suggestedZipName: string;
  explanation: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('No se pudo leer el audio grabado.'));
    reader.readAsDataURL(blob);
  });
}

export function VoiceZipView({
  workers,
  arlFiles,
  hvFiles,
  onBulkMatchArlPdfs,
  onStartMonthlyRenewal,
  onLogEvent,
  onShowNotice,
}: VoiceZipViewProps) {
  const currentPeriod = getCurrentPeriod();

  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [commandText, setCommandText] = useState('');
  const [lastResult, setLastResult] = useState<VoiceAnalysisResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [docScope, setDocScope] = useState<DocScope>('arl');
  const [useSubfolders, setUseSubfolders] = useState(false);
  const [zipFileName, setZipFileName] = useState(`ARL_Paquete_${currentPeriod}.zip`);
  const [exportingZip, setExportingZip] = useState(false);
  const [savingFolder, setSavingFolder] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const vaultUploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const vaultStats = useMemo(() => {
    let savedArl = 0;
    let upToDateThisMonth = 0;
    let savedHv = 0;
    for (const w of workers) {
      if (arlFiles.has(w.id)) {
        savedArl += 1;
        if (w.arlPeriod === currentPeriod) upToDateThisMonth += 1;
      }
      if (hvFiles.has(w.id)) savedHv += 1;
    }
    return { savedArl, upToDateThisMonth, savedHv };
  }, [arlFiles, currentPeriod, hvFiles, workers]);

  const selectedFileCount = useMemo(() => {
    let files = 0;
    for (const w of workers) {
      if (!selectedIds.has(w.id)) continue;
      if ((docScope === 'arl' || docScope === 'both') && arlFiles.has(w.id)) files += 1;
      if ((docScope === 'hv' || docScope === 'both') && hvFiles.has(w.id)) files += 1;
    }
    return files;
  }, [arlFiles, docScope, hvFiles, selectedIds, workers]);

  const analyzeVoiceOrText = async (payload: {
    audioBase64?: string;
    mimeType?: string;
    text?: string;
  }) => {
    if (workers.length === 0) {
      setErrorMsg('Primero importa tu listado de personal y guarda sus certificados ARL.');
      return;
    }

    setIsAnalyzing(true);
    setErrorMsg(null);

    try {
      const result = await postJsonSafe<VoiceAnalysisResponse>('/api/voice-zip-request', {
        ...payload,
        currentPeriod,
        roster: workers.map((w) => ({
          id: w.id,
          nombre: w.nombre,
          tipoDoc: w.tipoDoc,
          documento: w.documento,
          hasArlPdf: arlFiles.has(w.id),
          arlPeriod: w.arlPeriod ?? '',
          hasHvPdf: hvFiles.has(w.id),
        })),
      });

      if (!result.ok || !result.data) {
        throw new Error(result.error || `Error al interpretar la solicitud (HTTP ${result.status}).`);
      }

      const data = result.data;

      setLastResult(data);
      setCommandText(data.transcript);
      setSelectedIds(new Set(data.matchedWorkerIds));
      setDocScope(data.documentScope);
      setZipFileName(data.suggestedZipName);

      onLogEvent(
        'Solicitud por voz interpretada',
        `"${data.transcript}" · ${data.matchedWorkerIds.length} trabajador(es)`,
      );

      if (data.matchedWorkerIds.length === 0) {
        onShowNotice(
          'No se encontró coincidencia exacta en el listado. Ajusta la selección manualmente o repite el nombre.',
          'error',
        );
      } else {
        onShowNotice(data.explanation, 'info');
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo procesar la solicitud por voz.';
      setErrorMsg(message);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const startRecording = async () => {
    setErrorMsg(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg(
        'Tu navegador no permite grabar audio desde el micrófono. Escribe tu solicitud en el cuadro de texto.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosenMime = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';

      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setIsRecording(false);

        const mimeType = recorder.mimeType || chosenMime || 'audio/webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
        if (audioBlob.size < 400) {
          setErrorMsg('La grabación fue demasiado corta. Habla durante al menos 1 segundo.');
          return;
        }
        try {
          const audioBase64 = await blobToBase64(audioBlob);
          await analyzeVoiceOrText({ audioBase64, mimeType });
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Error al enviar el audio.');
        }
      };

      mediaRecorderRef.current = recorder;
      setRecordingSeconds(0);
      setIsRecording(true);
      recorder.start();

      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((sec) => {
          if (sec >= 44) {
            recorder.stop();
            return 45;
          }
          return sec + 1;
        });
      }, 1000);
    } catch {
      setErrorMsg(
        'Permiso de micrófono denegado o no disponible. Habilita el micrófono o escribe la solicitud.',
      );
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = commandText.trim();
    if (!cleaned) return;
    await analyzeVoiceOrText({ text: cleaned });
  };

  const toggleWorker = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllWithPdf = () => {
    const ids = workers
      .filter((w) => {
        if (docScope === 'arl') return arlFiles.has(w.id);
        if (docScope === 'hv') return hvFiles.has(w.id);
        return arlFiles.has(w.id) || hvFiles.has(w.id);
      })
      .map((w) => w.id);
    setSelectedIds(new Set(ids));
    setZipFileName(`Paquete_Todo_el_Personal_${currentPeriod}.zip`);
  };

  const selectCurrentMonthOnly = () => {
    const ids = workers
      .filter((w) => arlFiles.has(w.id) && w.arlPeriod === currentPeriod)
      .map((w) => w.id);
    setSelectedIds(new Set(ids));
    setZipFileName(`ARL_Vigentes_${currentPeriod}.zip`);
  };

  const handleExportZip = async () => {
    const chosenWorkers = workers.filter((w) => selectedIds.has(w.id));
    if (chosenWorkers.length === 0) {
      onShowNotice('Selecciona al menos un trabajador para crear el ZIP.', 'error');
      return;
    }

    setExportingZip(true);
    try {
      const count = await downloadCertificatesZip(
        chosenWorkers,
        arlFiles,
        zipFileName.replace(/\.zip$/i, '') || `Paquete_ARL_${currentPeriod}`,
        {
          hvFiles,
          documentScope: docScope,
          useWorkerSubfolders: useSubfolders,
          customZipFileName: zipFileName || `Paquete_ARL_${currentPeriod}.zip`,
        },
      );
      if (count === 0) {
        onShowNotice(
          'Los trabajadores seleccionados aún no tienen PDFs guardados en la bóveda para el tipo de documento elegido.',
          'error',
        );
        return;
      }
      onShowNotice(`ZIP exportado (${zipFileName}) con ${count} archivo(s) PDF.`, 'info');
      onLogEvent('ZIP exportado por voz', `${zipFileName} · ${count} PDF(s)`);
    } finally {
      setExportingZip(false);
    }
  };

  const handleSaveIndividually = async () => {
    const chosenWorkers =
      selectedIds.size > 0
        ? workers.filter((w) => selectedIds.has(w.id))
        : workers.filter((w) => arlFiles.has(w.id) || hvFiles.has(w.id));

    if (chosenWorkers.length === 0) {
      onShowNotice('No hay certificados guardados para exportar individualmente.', 'error');
      return;
    }

    setSavingFolder(true);
    try {
      const result = await saveIndividualPdfsToFolderOrDownloads(chosenWorkers, arlFiles, {
        hvFiles,
        documentScope: docScope,
        useWorkerSubfolders: useSubfolders,
      });
      if (result.savedCount === 0) return;

      const msg =
        result.method === 'directory_picker'
          ? `Se guardaron ${result.savedCount} PDF(s) individuales directamente en tu carpeta seleccionada.`
          : `Se descargaron ${result.savedCount} PDF(s) de forma individual en tu equipo.`;
      onShowNotice(msg, 'info');
      onLogEvent('Guardado individual de PDFs', `${result.savedCount} archivo(s)`);
    } finally {
      setSavingFolder(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Monthly Vault Summary Bar */}
      <section className="bg-white border border-slate-200 rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-6">
          <div>
            <p className="text-xs text-slate-500">Bóveda mensual activa</p>
            <p className="mt-0.5 text-base font-semibold text-slate-900 capitalize">
              {formatPeriodLabel(currentPeriod)}
            </p>
          </div>
          <div className="h-8 w-px bg-slate-200 hidden sm:block" aria-hidden="true" />
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
            <span>
              <strong className="font-mono tabular-nums text-slate-900">
                {vaultStats.savedArl}
              </strong>{' '}
              ARL guardadas en bóveda
            </span>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <span>
              <strong className="font-mono tabular-nums text-emerald-700">
                {vaultStats.upToDateThisMonth}
              </strong>{' '}
              vigentes este mes
            </span>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <span>
              <strong className="font-mono tabular-nums text-slate-900">
                {vaultStats.savedHv}
              </strong>{' '}
              hojas de vida guardadas
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={vaultUploadRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                onBulkMatchArlPdfs(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={() => vaultUploadRef.current?.click()}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Cargar PDFs del mes
          </button>
          <button
            type="button"
            disabled={workers.length === 0}
            onClick={onStartMonthlyRenewal}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            title="Marca el listado como pendiente para iniciar la actualización mensual conservando los PDFs archivados hasta reemplazarlos"
          >
            <CalendarClock className="w-3.5 h-3.5" />
            Nueva renovación mensual
          </button>
        </div>
      </section>

      {/* Voice Command Studio */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-base font-semibold text-slate-900">
              Pedir por voz qué certificados agrupar en ZIP
            </h2>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
              Pulsa el micrófono y di si necesitas <strong>una persona</strong>,{' '}
              <strong>varias por nombre o cédula</strong> o <strong>todas las ARL vigentes</strong>.
              También puedes pedir que incluya las hojas de vida guardadas.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isRecording ? (
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={startRecording}
                className="inline-flex items-center gap-2 h-11 px-5 text-sm font-medium text-white bg-[#0033A0] hover:bg-[#00267A] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
              >
                <Mic className="w-4 h-4" />
                Hablar solicitud
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex items-center gap-2 h-11 px-5 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors whitespace-nowrap"
              >
                <Square className="w-4 h-4 fill-current" />
                Detener y analizar ({String(recordingSeconds).padStart(2, '0')}s)
              </button>
            )}
          </div>
        </div>

        {/* Text fallback / editable transcript */}
        <form onSubmit={handleTextSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={commandText}
            onChange={(e) => setCommandText(e.target.value)}
            placeholder='Ej: "Agrúpame las ARL de Camila Restrepo y Andrés Montoya" o "Dame todas las ARL de este mes"'
            className="flex-1 h-10 px-3.5 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0033A0] focus:ring-2 focus:ring-[#0033A0]/15"
          />
          <button
            type="submit"
            disabled={isAnalyzing || !commandText.trim()}
            className="inline-flex items-center justify-center gap-2 h-10 px-4 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Interpretando...
              </>
            ) : (
              <>
                <Send className="w-3.5 h-3.5" />
                Interpretar solicitud
              </>
            )}
          </button>
        </form>

        {/* Quick example commands */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>Ejemplos rápidos:</span>
          {[
            'Todas las ARL vigentes de este mes',
            'Solo ARL y hoja de vida de todo el personal guardado',
            workers[0] ? `Solo el certificado de ${workers[0].nombre}` : 'Solo el primer trabajador',
          ].map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => {
                setCommandText(example);
                void analyzeVoiceOrText({ text: example });
              }}
              className="text-[#0033A0] hover:underline text-left"
            >
              “{example}”
            </button>
          ))}
        </div>

        {lastResult && (
          <div className="px-4 py-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 space-y-1">
            <p>
              <span className="font-semibold text-slate-900">Transcripción:</span> “
              {lastResult.transcript}”
            </p>
            <p className="text-slate-600">{lastResult.explanation}</p>
          </div>
        )}

        {errorMsg && (
          <div className="flex items-start gap-2 px-4 py-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}
      </section>

      {/* Selection & Export Workspace */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div
                role="tablist"
                aria-label="Documentos a incluir"
                className="flex items-center gap-1 p-1 bg-slate-100 rounded-md"
              >
                {[
                  { id: 'arl' as const, label: 'Solo ARL' },
                  { id: 'hv' as const, label: 'Solo Hojas de Vida' },
                  { id: 'both' as const, label: 'ARL + Hoja de Vida' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={docScope === opt.id}
                    onClick={() => setDocScope(opt.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      docScope === opt.id
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAllWithPdf}
                  className="text-[#0033A0] hover:underline font-medium"
                >
                  Seleccionar todos con PDF
                </button>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={selectCurrentMonthOnly}
                  className="text-slate-600 hover:text-slate-900"
                >
                  Solo vigentes ({formatPeriodLabel(currentPeriod)})
                </button>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-slate-500 hover:text-slate-900"
                >
                  Limpiar
                </button>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={useSubfolders}
                onChange={(e) => setUseSubfolders(e.target.checked)}
                className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
              />
              Crear subcarpeta por trabajador
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-sm">
              <label htmlFor="zip-name-input" className="text-xs text-slate-500 whitespace-nowrap">
                Archivo ZIP:
              </label>
              <input
                id="zip-name-input"
                type="text"
                value={zipFileName}
                onChange={(e) => setZipFileName(e.target.value)}
                className="flex-1 h-9 px-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:bg-white focus:outline-none focus:border-[#0033A0]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={savingFolder || vaultStats.savedArl + vaultStats.savedHv === 0}
                onClick={handleSaveIndividually}
                className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                {savingFolder ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FolderDown className="w-4 h-4" />
                )}
                Guardar PDFs individuales
              </button>

              <button
                type="button"
                disabled={exportingZip || selectedFileCount === 0}
                onClick={handleExportZip}
                className="inline-flex items-center gap-2 h-10 px-5 text-xs font-medium text-white bg-[#0033A0] hover:bg-[#00267A] disabled:bg-slate-200 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap"
              >
                {exportingZip ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FolderArchive className="w-4 h-4" />
                )}
                Exportar ZIP ({selectedFileCount} PDF)
              </button>
            </div>
          </div>
        </div>

        {/* Workers Selection Table */}
        {workers.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            Importa tu listado de personal en la pestaña <strong>Listado de Personal</strong> para
            armar paquetes ZIP por voz.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="w-10 px-4 py-3">Sel.</th>
                  <th className="px-3 py-3 whitespace-nowrap">Documento</th>
                  <th className="px-3 py-3 whitespace-nowrap">Trabajador</th>
                  <th className="px-3 py-3 whitespace-nowrap">ARL en bóveda</th>
                  <th className="px-3 py-3 whitespace-nowrap">Hoja de Vida</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {workers.map((w) => {
                  const isChecked = selectedIds.has(w.id);
                  const hasArl = arlFiles.has(w.id);
                  const hasHv = hvFiles.has(w.id);
                  const isCurrentMonth = hasArl && w.arlPeriod === currentPeriod;

                  return (
                    <tr
                      key={w.id}
                      onClick={() => toggleWorker(w.id)}
                      className={`cursor-pointer transition-colors ${
                        isChecked ? 'bg-[#0033A0]/5' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="px-4 py-3 align-middle">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleWorker(w.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Seleccionar a ${w.nombre}`}
                          className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                        />
                      </td>
                      <td className="px-3 py-3 align-middle whitespace-nowrap text-xs font-mono tabular-nums text-slate-900">
                        <span className="text-slate-500">{w.tipoDoc}</span>
                        <span className="mx-1.5 text-slate-300" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-medium">{w.documento}</span>
                      </td>
                      <td className="px-3 py-3 align-middle font-medium text-slate-900">
                        {w.nombre}
                      </td>
                      <td className="px-3 py-3 align-middle whitespace-nowrap text-xs">
                        {hasArl ? (
                          <span
                            className={`inline-flex items-center gap-1.5 font-medium ${
                              isCurrentMonth ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                            {isCurrentMonth
                              ? `Vigente (${formatPeriodLabel(w.arlPeriod)})`
                              : `Guardada (${formatPeriodLabel(w.arlPeriod)})`}
                          </span>
                        ) : (
                          <span className="text-slate-400">Sin PDF guardado</span>
                        )}
                      </td>
                      <td className="px-3 py-3 align-middle whitespace-nowrap text-xs">
                        {hasHv ? (
                          <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                            <Check className="w-3.5 h-3.5" />
                            Guardada en bóveda
                          </span>
                        ) : (
                          <span className="text-slate-400">Sin HV guardada</span>
                        )}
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
