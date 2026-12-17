import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderArchive,
  Globe,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import type {
  AutomationConfig,
  DiscoveredControl,
  SuraInspectionResult,
  WorkerRecord,
} from '../types/arl';
import { DEFAULT_AUTOMATION_CONFIG } from '../types/arl';
import {
  downloadAutomationBundleZip,
  generatePlaywrightPythonScript,
} from '../utils/playwrightGenerator';
import { sanitizeHttpUrl, triggerBlobDownload } from '../utils/arlFormat';
import { postJsonSafe } from '../utils/apiClient';

interface AutomationStudioViewProps {
  config: AutomationConfig;
  workers: WorkerRecord[];
  onChangeConfig: (next: AutomationConfig) => void;
  onLogEvent: (action: string, detail: string) => void;
}

type SelectorFieldKey = keyof AutomationConfig['selectors'];

const SELECTOR_FIELD_LABELS: Record<SelectorFieldKey, string> = {
  tipoConsulta: 'Selector tipo de consulta',
  tipoDocumento: 'Selector tipo de documento',
  numeroDocumento: 'Selector número de documento',
  botonConsultar: 'Selector botón consultar',
  botonModalOk: 'Selector botón modal (OK / Aceptar)',
  botonDescargar: 'Selector enlace o botón descargar',
};

export function AutomationStudioView({
  config,
  workers,
  onChangeConfig,
  onLogEvent,
}: AutomationStudioViewProps) {
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<SuraInspectionResult | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [bundling, setBundling] = useState(false);
  const [targetFieldForApply, setTargetFieldForApply] =
    useState<SelectorFieldKey>('numeroDocumento');

  const pythonScript = useMemo(() => generatePlaywrightPythonScript(config), [config]);

  const updateField = <K extends keyof AutomationConfig>(key: K, value: AutomationConfig[K]) => {
    onChangeConfig({ ...config, [key]: value });
  };

  const updateSelector = (key: SelectorFieldKey, value: string) => {
    onChangeConfig({
      ...config,
      selectors: {
        ...config.selectors,
        [key]: value,
      },
    });
  };

  const handleInspectSura = async (targetKey: 'com_es_afiliado' | 'certificados_inicio') => {
    setInspecting(true);
    try {
      const result = await postJsonSafe<SuraInspectionResult>('/api/inspect-sura', { targetKey });
      if (!result.ok || !result.data) {
        throw new Error(result.error || 'No se pudo conectar al servicio inspector.');
      }
      const data = result.data;
      setInspection(data);
      onLogEvent(
        'Inspección ARL SURA',
        data.reachable
          ? `HTTP ${data.httpStatus} · ${data.controls.length} controles detectados`
          : `Sin respuesta directa (${data.error || `HTTP ${data.httpStatus}`})`,
      );
    } catch (err) {
      setInspection({
        reachable: false,
        httpStatus: 0,
        targetLabel: 'ARL SURA',
        requestedUrl: config.portalUrl,
        finalUrl: config.portalUrl,
        contentType: '',
        title: '',
        hasCaptcha: false,
        captchaHints: [],
        controls: [],
        error: err instanceof Error ? err.message : 'No se pudo conectar al servicio inspector.',
        inspectedAt: new Date().toISOString(),
      });
    } finally {
      setInspecting(false);
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(pythonScript);
      setCopiedCode(true);
      onLogEvent('Script copiado', 'Código descargar_arl.py copiado al portapapeles');
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDownloadPyOnly = () => {
    const blob = new Blob([pythonScript], { type: 'text/x-python;charset=utf-8' });
    triggerBlobDownload(blob, 'descargar_arl.py');
    onLogEvent('Descarga de script', 'Se descargó descargar_arl.py');
  };

  const handleDownloadBundle = async () => {
    setBundling(true);
    try {
      await downloadAutomationBundleZip(config, workers);
      onLogEvent(
        'Paquete Playwright exportado',
        `Automatizacion_ARL_SURA.zip (${workers.length} trabajadores incluidos en ${config.excelInputName})`,
      );
    } finally {
      setBundling(false);
    }
  };

  const handleApplyDiscoveredSelector = (control: DiscoveredControl) => {
    updateSelector(targetFieldForApply, control.suggestedSelector);
    onLogEvent(
      'Selector aplicado',
      `${SELECTOR_FIELD_LABELS[targetFieldForApply]} → ${control.suggestedSelector}`,
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Action Strip */}
      <section className="bg-white border border-slate-200 rounded-lg px-6 py-5 flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-slate-900">
            Paquete de Automatización Local (Playwright + Python)
          </h2>
          <p className="mt-1 text-sm text-slate-600 leading-relaxed">
            Mejora tu script original con soporte para <span className="font-mono text-xs">Tipo_Doc</span>,
            reanudación automática si ya existe el PDF, pausa inteligente ante CAPTCHA y lanzador en
            un clic. Al exportar el ZIP incluimos tu listado actual como{' '}
            <span className="font-mono text-xs text-slate-800">{config.excelInputName}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleDownloadPyOnly}
            className="inline-flex items-center gap-2 h-10 px-4 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            Solo descargar_arl.py
          </button>
          <button
            type="button"
            disabled={bundling}
            onClick={handleDownloadBundle}
            className="inline-flex items-center gap-2 h-10 px-5 text-xs font-medium text-white bg-[#0033A0] rounded-md hover:bg-[#00267A] disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            {bundling ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FolderArchive className="w-4 h-4" />
            )}
            Descargar paquete listo (.zip)
          </button>
        </div>
      </section>

      {/* Live SURA Portal Inspector */}
      <section className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Inspector en vivo del portal ARL SURA
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Verifica el HTML real de <span className="font-mono">arlsura.com</span> para detectar
              selectores de formulario, iframes o protecciones CAPTCHA antes de ejecutar el script.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={inspecting}
              onClick={() => handleInspectSura('com_es_afiliado')}
              className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap disabled:opacity-60"
            >
              {inspecting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Globe className="w-3.5 h-3.5" />
              )}
              Inspeccionar URL del script
            </button>
            <a
              href={sanitizeHttpUrl(config.portalUrl, DEFAULT_AUTOMATION_CONFIG.portalUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0033A0] hover:underline whitespace-nowrap"
            >
              Abrir en pestaña
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {inspection && (
          <div className="px-6 py-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-slate-600">
                <span
                  className={
                    inspection.reachable
                      ? 'text-emerald-700 font-semibold'
                      : 'text-amber-700 font-semibold'
                  }
                >
                  {inspection.reachable
                    ? `Conectado (HTTP ${inspection.httpStatus})`
                    : inspection.httpStatus > 0
                      ? `Respuesta HTTP ${inspection.httpStatus}`
                      : 'No accesible desde el servidor'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-slate-700 truncate max-w-md">
                  {inspection.finalUrl}
                </span>
                {inspection.title && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{inspection.title}</span>
                  </>
                )}
              </div>
              {inspection.hasCaptcha && (
                <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Protección detectada: {inspection.captchaHints.join(', ')}
                </span>
              )}
            </div>

            {inspection.error && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5">
                ARL SURA bloqueó o agotó el tiempo de consulta directa desde servidor ({inspection.error}).
                Esto es común cuando el portal exige navegador real o tiene firewall geográfico: ejecuta
                el paquete Playwright en tu equipo con <span className="font-mono">MODO_OCULTO = False</span>{' '}
                o usa la pestaña <strong>Cola Asistida SURA</strong>.
              </p>
            )}

            {inspection.controls.length > 0 ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-600">
                    Controles detectados en el HTML ({inspection.controls.length}). Elige qué campo
                    del script actualizar al hacer clic en un selector:
                  </p>
                  <select
                    value={targetFieldForApply}
                    onChange={(e) => setTargetFieldForApply(e.target.value as SelectorFieldKey)}
                    className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800"
                  >
                    {(Object.keys(SELECTOR_FIELD_LABELS) as SelectorFieldKey[]).map((key) => (
                      <option key={key} value={key}>
                        Aplicar a: {SELECTOR_FIELD_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <th className="px-3 py-2 font-medium">Etiqueta</th>
                        <th className="px-3 py-2 font-medium">Descripción / Opciones</th>
                        <th className="px-3 py-2 font-medium">Selector sugerido</th>
                        <th className="px-3 py-2 font-medium text-right">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {inspection.controls.slice(0, 20).map((ctrl, idx) => (
                        <tr key={`${ctrl.tag}-${ctrl.suggestedSelector}-${idx}`} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                            &lt;{ctrl.tag}&gt;
                          </td>
                          <td className="px-3 py-2 text-slate-700 max-w-xs truncate">
                            {ctrl.label}
                            {ctrl.src ? ` (${ctrl.src})` : ''}
                            {ctrl.options && ctrl.options.length > 0
                              ? ` · ${ctrl.options.slice(0, 4).map((o) => o.text).join(', ')}`
                              : ''}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-900">
                            {ctrl.suggestedSelector}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleApplyDiscoveredSelector(ctrl)}
                              className="text-xs font-medium text-[#0033A0] hover:underline"
                            >
                              Usar selector
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              !inspection.error && (
                <p className="text-xs text-slate-600">
                  La página respondió, pero el formulario puede cargarse dinámicamente con JavaScript o
                  dentro de un iframe. En tu computador puedes ejecutar{' '}
                  <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-800">
                    playwright codegen {config.portalUrl}
                  </code>{' '}
                  para obtener los selectores exactos en segundos.
                </p>
              )
            )}
          </div>
        )}
      </section>

      {/* Configuration & Live Code Preview Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Configuration Form */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
          <div className="px-5 py-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Parámetros y selectores del script
            </h3>
            <button
              type="button"
              onClick={() => onChangeConfig(DEFAULT_AUTOMATION_CONFIG)}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restaurar
            </button>
          </div>

          <div className="px-5 py-4 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                URL del portal ARL SURA
              </label>
              <input
                type="url"
                value={config.portalUrl}
                onChange={(e) => updateField('portalUrl', e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Excel de entrada
                </label>
                <input
                  type="text"
                  value={config.excelInputName}
                  onChange={(e) => updateField('excelInputName', e.target.value)}
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Excel de reporte
                </label>
                <input
                  type="text"
                  value={config.reportOutputName}
                  onChange={(e) => updateField('reportOutputName', e.target.value)}
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-1">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Pausa (seg)
                </label>
                <input
                  type="number"
                  min={0.5}
                  max={30}
                  step={0.5}
                  value={config.pauseSeconds}
                  onChange={(e) =>
                    updateField('pauseSeconds', Math.max(0.5, Number(e.target.value) || 2))
                  }
                  className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Timeout PDF (seg)
                </label>
                <input
                  type="number"
                  min={5}
                  max={120}
                  step={1}
                  value={config.downloadTimeoutSeconds}
                  onChange={(e) =>
                    updateField(
                      'downloadTimeoutSeconds',
                      Math.max(5, Number(e.target.value) || 20),
                    )
                  }
                  className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Tipo consulta
                </label>
                <input
                  type="text"
                  value={config.tipoConsultaValue}
                  onChange={(e) => updateField('tipoConsultaValue', e.target.value)}
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Carpeta de descargas PDF
              </label>
              <input
                type="text"
                value={config.outputFolder}
                onChange={(e) => updateField('outputFolder', e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:border-[#0033A0]"
              />
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!config.headless}
                  onChange={(e) => updateField('headless', !e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Mostrar navegador Chromium en pantalla (recomendado para CAPTCHA)
              </label>
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.waitForCaptcha}
                  onChange={(e) => updateField('waitForCaptcha', e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Pausar y esperar confirmación en consola si aparece CAPTCHA
              </label>
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.skipExisting}
                  onChange={(e) => updateField('skipExisting', e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Omitir trabajadores cuyo PDF ya exista en la carpeta
              </label>
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.autoAcceptDialogs}
                  onChange={(e) => updateField('autoAcceptDialogs', e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Aceptar automáticamente ventanas emergentes (alert / confirm)
              </label>
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.organizeByMonth}
                  onChange={(e) => updateField('organizeByMonth', e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Organizar automáticamente por carpeta mensual (ej. 2026-12/)
              </label>
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.organizeByWorkerSubfolder}
                  onChange={(e) => updateField('organizeByWorkerSubfolder', e.target.checked)}
                  className="rounded border-slate-300 text-[#0033A0] focus:ring-[#0033A0]"
                />
                Guardar en subcarpeta individual por trabajador (Documento_Nombre/)
              </label>
            </div>
          </div>

          <div className="px-5 py-4 space-y-3">
            <h4 className="text-xs font-semibold text-slate-700">
              Selectores CSS del formulario
            </h4>
            {(Object.keys(SELECTOR_FIELD_LABELS) as SelectorFieldKey[]).map((key) => (
              <div key={key}>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  {SELECTOR_FIELD_LABELS[key]}
                </label>
                <input
                  type="text"
                  value={config.selectors[key]}
                  onChange={(e) => updateSelector(key, e.target.value)}
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:bg-white focus:outline-none focus:border-[#0033A0]"
                />
              </div>
            ))}
          </div>
        </section>

        {/* Right: Live Python Script Preview */}
        <section className="xl:col-span-7 bg-slate-950 text-slate-100 rounded-lg border border-slate-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
            <div className="text-xs font-mono text-slate-300">
              descargar_arl.py · Python 3.10+ · Playwright
            </div>
            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded transition-colors whitespace-nowrap"
            >
              {copiedCode ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copiado
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copiar código
                </>
              )}
            </button>
          </div>
          <pre className="p-5 text-xs leading-relaxed font-mono overflow-x-auto max-h-[760px] text-slate-200">
            <code>{pythonScript}</code>
          </pre>
        </section>
      </div>
    </div>
  );
}
