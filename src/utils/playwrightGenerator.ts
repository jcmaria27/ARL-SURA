import JSZip from 'jszip';
import type { AutomationConfig, WorkerRecord } from '../types/arl';
import {
  buildExpectedPdfFilename,
  sanitizeDocumentNumber,
  sanitizeFilenameSegment,
  triggerBlobDownload,
} from './arlFormat';
import { createPersonalTemplateExcelBlob } from './excelService';
import { buildExpectedResumeFilename } from './googleDriveService';

function pyStr(value: string): string {
  return JSON.stringify(String(value ?? ''));
}

export function generatePlaywrightPythonScript(config: AutomationConfig): string {
  const { selectors } = config;
  return `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Descarga automatizada de certificados ARL SURA con Playwright.
Generado desde Gestor ARL SURA.
"""

import os
import re
import time
import unicodedata
from datetime import datetime
from pathlib import Path

import openpyxl
from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

PORTAL_URL = ${pyStr(config.portalUrl)}
EXCEL_INPUT = ${pyStr(config.excelInputName || 'personal_arl.xlsx')}
REPORT_OUTPUT = ${pyStr(config.reportOutputName || 'Reporte_Estado_ARL.xlsx')}
OUTPUT_FOLDER = ${pyStr(config.outputFolder || 'Certificados_ARL')}
PAUSE_SECONDS = ${Number(config.pauseSeconds) || 2.5}
DOWNLOAD_TIMEOUT_MS = ${(Number(config.downloadTimeoutSeconds) || 15) * 1000}
TIPO_CONSULTA_VALUE = ${pyStr(config.tipoConsultaValue || 'persona')}
HEADLESS = ${config.headless ? 'True' : 'False'}
WAIT_FOR_CAPTCHA = ${config.waitForCaptcha ? 'True' : 'False'}
SKIP_EXISTING = ${config.skipExisting ? 'True' : 'False'}
AUTO_ACCEPT_DIALOGS = ${config.autoAcceptDialogs ? 'True' : 'False'}
ORGANIZE_BY_MONTH = ${config.organizeByMonth ? 'True' : 'False'}
ORGANIZE_BY_WORKER_SUBFOLDER = ${config.organizeByWorkerSubfolder ? 'True' : 'False'}

SELECTORS = {
    "tipoConsulta": ${pyStr(selectors.tipoConsulta)},
    "tipoDocumento": ${pyStr(selectors.tipoDocumento)},
    "numeroDocumento": ${pyStr(selectors.numeroDocumento)},
    "botonConsultar": ${pyStr(selectors.botonConsultar)},
    "botonModalOk": ${pyStr(selectors.botonModalOk)},
    "botonDescargar": ${pyStr(selectors.botonDescargar)},
}

SURA_DOC_MAP = {
    "CC": "C",
    "C": "C",
    "CE": "E",
    "E": "E",
    "TI": "T",
    "T": "T",
    "NIT": "N",
    "N": "N",
    "PA": "P",
    "P": "P",
    "PT": "X",
    "PPT": "X",
    "PEP": "Z",
    "RC": "I",
    "SC": "S",
    "CD": "D",
}


def sanitize_segment(text: str) -> str:
    normalized = unicodedata.normalize("NFD", str(text or ""))
    ascii_text = "".join(ch for ch in normalized if unicodedata.category(ch) != "Mn")
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", ascii_text).strip("_")
    return cleaned.upper()[:64] or "SIN_NOMBRE"


def sanitize_doc(doc: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", str(doc or "")).upper()


def load_workers(excel_path: str):
    wb = openpyxl.load_workbook(excel_path, data_only=True)
    ws = wb.active
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return []

    headers = [str(c or "").strip().lower() for c in rows[0]]
    col_nombre = next((i for i, h in enumerate(headers) if "nombre" in h or "trabajador" in h), 0)
    col_tipo = next((i for i, h in enumerate(headers) if "tipo" in h), 1)
    col_doc = next((i for i, h in enumerate(headers) if "doc" in h or "ced" in h), 2)

    workers = []
    for row in rows[1:]:
        if not row:
            continue
        doc = sanitize_doc(row[col_doc] if col_doc < len(row) else "")
        if len(doc) < 3:
            continue
        nombre = str(row[col_nombre] if col_nombre < len(row) else "").strip() or f"TRABAJADOR_{doc}"
        tipo = str(row[col_tipo] if col_tipo < len(row) else "CC").strip().upper() or "CC"
        workers.append({"nombre": nombre, "tipo_doc": tipo, "documento": doc})
    return workers


def save_report(results, output_path: str):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Reporte_ARL"
    ws.append(["Tipo_Doc", "Documento", "Nombre", "Estado", "Archivo_PDF", "Observacion", "Fecha"])
    for item in results:
        ws.append([
            item["tipo_doc"],
            item["documento"],
            item["nombre"],
            item["estado"],
            item["archivo"],
            item["observacion"],
            item["fecha"],
        ])
    wb.save(output_path)


def main():
    if not os.path.exists(EXCEL_INPUT):
        print(f"[ERROR] No se encontró el archivo {EXCEL_INPUT} en la carpeta actual.")
        return

    workers = load_workers(EXCEL_INPUT)
    print(f"Cargados {len(workers)} trabajador(es) desde {EXCEL_INPUT}.")

    base_out = Path(OUTPUT_FOLDER)
    if ORGANIZE_BY_MONTH:
        base_out = base_out / datetime.now().strftime("%Y-%m")
    base_out.mkdir(parents=True, exist_ok=True)

    results = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=HEADLESS)
        context = browser.new_context(accept_downloads=True)
        page = context.new_page()

        if AUTO_ACCEPT_DIALOGS:
            page.on("dialog", lambda d: d.accept())

        for idx, worker in enumerate(workers, start=1):
            doc = worker["documento"]
            nombre = worker["nombre"]
            tipo_doc = worker["tipo_doc"]
            sura_tipo = SURA_DOC_MAP.get(tipo_doc, "C")
            pdf_name = f"ARL_{doc}_{sanitize_segment(nombre)}.pdf"

            target_dir = base_out
            if ORGANIZE_BY_WORKER_SUBFOLDER:
                target_dir = base_out / f"{doc}_{sanitize_segment(nombre)}"
                target_dir.mkdir(parents=True, exist_ok=True)

            target_path = target_dir / pdf_name
            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

            if SKIP_EXISTING and target_path.exists():
                print(f"[{idx}/{len(workers)}] Omitido (ya existe): {pdf_name}")
                results.append({
                    "tipo_doc": tipo_doc,
                    "documento": doc,
                    "nombre": nombre,
                    "estado": "Omitido (existente)",
                    "archivo": str(target_path),
                    "observacion": "El archivo ya existía en destino.",
                    "fecha": now_str,
                })
                continue

            print(f"[{idx}/{len(workers)}] Consultando {tipo_doc} {doc} - {nombre}...")
            try:
                page.goto(PORTAL_URL, wait_until="domcontentloaded", timeout=30000)

                if SELECTORS["tipoConsulta"] and page.locator(SELECTORS["tipoConsulta"]).count() > 0:
                    page.select_option(SELECTORS["tipoConsulta"], value=TIPO_CONSULTA_VALUE)

                if SELECTORS["tipoDocumento"] and page.locator(SELECTORS["tipoDocumento"]).count() > 0:
                    page.select_option(SELECTORS["tipoDocumento"], value=sura_tipo)

                page.fill(SELECTORS["numeroDocumento"], doc)

                if WAIT_FOR_CAPTCHA and not HEADLESS:
                    input("  -> Si aparece CAPTCHA resuélvelo y presiona ENTER para continuar...")

                page.click(SELECTORS["botonConsultar"])
                page.wait_for_timeout(1500)

                if SELECTORS["botonModalOk"] and page.locator(SELECTORS["botonModalOk"]).first.is_visible():
                    try:
                        page.locator(SELECTORS["botonModalOk"]).first.click(timeout=2000)
                    except Exception:
                        pass

                download_locator = page.locator(SELECTORS["botonDescargar"]).first
                download_locator.wait_for(state="visible", timeout=DOWNLOAD_TIMEOUT_MS)

                with page.expect_download(timeout=DOWNLOAD_TIMEOUT_MS) as dl_info:
                    download_locator.click()

                download = dl_info.value
                download.save_as(str(target_path))
                print(f"  [OK] Guardado: {target_path}")
                results.append({
                    "tipo_doc": tipo_doc,
                    "documento": doc,
                    "nombre": nombre,
                    "estado": "Descargado OK",
                    "archivo": str(target_path),
                    "observacion": "Certificado descargado correctamente.",
                    "fecha": now_str,
                })
            except PlaywrightTimeoutError:
                print(f"  [REVISAR] Tiempo agotado esperando certificado para {doc}.")
                results.append({
                    "tipo_doc": tipo_doc,
                    "documento": doc,
                    "nombre": nombre,
                    "estado": "Revisar / No afiliado",
                    "archivo": "",
                    "observacion": "No apareció el botón de descarga dentro del tiempo límite.",
                    "fecha": now_str,
                })
            except Exception as exc:
                print(f"  [ERROR] {doc}: {exc}")
                results.append({
                    "tipo_doc": tipo_doc,
                    "documento": doc,
                    "nombre": nombre,
                    "estado": "Error",
                    "archivo": "",
                    "observacion": str(exc)[:180],
                    "fecha": now_str,
                })

            time.sleep(PAUSE_SECONDS)

        browser.close()

    save_report(results, REPORT_OUTPUT)
    print(f"Proceso finalizado. Reporte guardado en {REPORT_OUTPUT}.")


if __name__ == "__main__":
    main()
`;
}

export async function downloadAutomationBundleZip(
  config: AutomationConfig,
  workers: WorkerRecord[],
): Promise<void> {
  const zip = new JSZip();
  const script = generatePlaywrightPythonScript(config);
  const excelBlob = await createPersonalTemplateExcelBlob(workers);
  const excelName = (config.excelInputName || 'personal_arl.xlsx').trim();

  zip.file('descargar_arl.py', script);
  zip.file(excelName.toLowerCase().endsWith('.xlsx') ? excelName : `${excelName}.xlsx`, excelBlob);
  zip.file('requirements.txt', 'playwright>=1.48.0\nopenpyxl>=3.1.5\n');
  zip.file(
    'ejecutar_windows.bat',
    `@echo off\r\npython -m pip install -r requirements.txt\r\npython -m playwright install chromium\r\npython descargar_arl.py\r\npause\r\n`,
  );
  zip.file(
    'ejecutar_mac_linux.sh',
    `#!/usr/bin/env bash\nset -e\npython3 -m pip install -r requirements.txt\npython3 -m playwright install chromium\npython3 descargar_arl.py\n`,
  );
  zip.file(
    'LEEME.txt',
    [
      'Paquete de Automatizacion ARL SURA (Playwright)',
      '==============================================',
      '1. Descomprime todos los archivos en una carpeta.',
      `2. Verifica el listado en ${excelName}.`,
      '3. En Windows ejecuta doble clic en ejecutar_windows.bat (o en Mac/Linux corre ./ejecutar_mac_linux.sh).',
      `4. Los certificados descargados quedaran en la carpeta "${config.outputFolder || 'Certificados_ARL'}".`,
      `5. Al finalizar se generara "${config.reportOutputName || 'Reporte_Estado_ARL.xlsx'}".`,
    ].join('\n'),
  );

  const blob = await zip.generateAsync({ type: 'blob' });
  triggerBlobDownload(blob, 'Automatizacion_ARL_SURA.zip');
}

export interface CertificatesExportOptions {
  hvFiles?: Map<string, File>;
  documentScope?: 'arl' | 'hv' | 'both';
  useWorkerSubfolders?: boolean;
  customZipFileName?: string;
}

interface ExportFileEntry {
  folderSegment: string;
  fileName: string;
  file: File;
}

function collectExportEntries(
  workers: WorkerRecord[],
  arlFiles: Map<string, File>,
  options?: CertificatesExportOptions,
): ExportFileEntry[] {
  const scope = options?.documentScope ?? 'arl';
  const hvFiles = options?.hvFiles;
  const entries: ExportFileEntry[] = [];

  for (const worker of workers) {
    const cleanDoc = sanitizeDocumentNumber(worker.documento) || 'SIN_DOC';
    const cleanName = sanitizeFilenameSegment(worker.nombre);
    const folderSegment = `${cleanDoc}_${cleanName}`;

    if (scope === 'arl' || scope === 'both') {
      const arlFile = arlFiles.get(worker.id);
      if (arlFile) {
        entries.push({
          folderSegment,
          fileName: buildExpectedPdfFilename(worker.documento, worker.nombre),
          file: arlFile,
        });
      }
    }

    if ((scope === 'hv' || scope === 'both') && hvFiles) {
      const hvFile = hvFiles.get(worker.id);
      if (hvFile) {
        entries.push({
          folderSegment,
          fileName: buildExpectedResumeFilename(worker.documento, worker.nombre),
          file: hvFile,
        });
      }
    }
  }

  return entries;
}

export async function downloadCertificatesZip(
  workers: WorkerRecord[],
  arlFiles: Map<string, File>,
  folderName: string,
  options?: CertificatesExportOptions,
): Promise<number> {
  const entries = collectExportEntries(workers, arlFiles, options);
  if (entries.length === 0) return 0;

  const zip = new JSZip();
  const useSubfolders = Boolean(options?.useWorkerSubfolders);
  const usedPaths = new Set<string>();

  for (const entry of entries) {
    let targetPath = useSubfolders
      ? `${entry.folderSegment}/${entry.fileName}`
      : entry.fileName;

    if (usedPaths.has(targetPath)) {
      const extIdx = targetPath.lastIndexOf('.');
      const stem = extIdx > 0 ? targetPath.slice(0, extIdx) : targetPath;
      const ext = extIdx > 0 ? targetPath.slice(extIdx) : '';
      let counter = 2;
      while (usedPaths.has(`${stem}_${counter}${ext}`)) {
        counter += 1;
      }
      targetPath = `${stem}_${counter}${ext}`;
    }

    usedPaths.add(targetPath);
    zip.file(targetPath, entry.file);
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const rawZipName =
    options?.customZipFileName?.trim() ||
    `${sanitizeFilenameSegment(folderName) || 'Certificados_ARL'}.zip`;
  const finalZipName = rawZipName.toLowerCase().endsWith('.zip')
    ? rawZipName
    : `${rawZipName}.zip`;

  triggerBlobDownload(blob, finalZipName);
  return entries.length;
}

interface DirectoryPickerHandle {
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<DirectoryPickerHandle>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

type WindowWithDirectoryPicker = Window & {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryPickerHandle>;
};

export async function saveIndividualPdfsToFolderOrDownloads(
  workers: WorkerRecord[],
  arlFiles: Map<string, File>,
  options?: CertificatesExportOptions,
): Promise<{ savedCount: number; method: 'directory_picker' | 'downloads' }> {
  const entries = collectExportEntries(workers, arlFiles, options);
  if (entries.length === 0) {
    return { savedCount: 0, method: 'downloads' };
  }

  const useSubfolders = Boolean(options?.useWorkerSubfolders);
  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker;

  if (typeof picker === 'function') {
    try {
      const rootDir = await picker({ mode: 'readwrite' });
      let savedCount = 0;

      for (const entry of entries) {
        const targetDir = useSubfolders
          ? await rootDir.getDirectoryHandle(entry.folderSegment, { create: true })
          : rootDir;
        const fileHandle = await targetDir.getFileHandle(entry.fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(entry.file);
        await writable.close();
        savedCount += 1;
      }

      return { savedCount, method: 'directory_picker' };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { savedCount: 0, method: 'directory_picker' };
      }
      // Fall back to standard browser downloads if blocked by iframe/security context
    }
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    triggerBlobDownload(entry.file, entry.fileName);
    if (i < entries.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 160));
    }
  }

  return { savedCount: entries.length, method: 'downloads' };
}
