import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile, { type Row, type Sheet, type FileContent } from 'write-excel-file/browser';
import {
  STATUS_LABELS,
  type DocumentType,
  type WorkerRecord,
  type WorkerStatus,
} from '../types/arl';
import {
  normalizeDocType,
  sanitizeDocumentNumber,
  sanitizeFilenameSegment,
} from './arlFormat';

export interface ParsedRosterResult {
  workers: WorkerRecord[];
  totalRows: number;
}

export interface MergeWorkerListsResult {
  merged: WorkerRecord[];
  added: WorkerRecord[];
  updatedExisting: WorkerRecord[];
  matchedTargets: WorkerRecord[];
}

function normalizeHeader(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return Number.isInteger(value) ? String(value) : String(Math.trunc(value));
  }
  return String(value).trim();
}

function parseStatusValue(raw: string): WorkerStatus {
  const clean = normalizeHeader(raw);
  if (clean.includes('descarg') || clean === 'ok' || clean === 'afiliado' || clean === 'vigente') {
    return 'descargado';
  }
  if (clean.includes('no_afili') || clean.includes('sin_afili') || clean.includes('inactivo')) {
    return 'sin_afiliacion';
  }
  if (clean.includes('error') || clean.includes('revisar') || clean.includes('fallo')) {
    return 'error';
  }
  return 'pendiente';
}

function createWorkerId(doc: string, idx: number): string {
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}_${idx}`;
  return `w_${doc || idx}_${suffix}`;
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function detectDelimiter(sampleLines: string[]): string {
  const candidates = ['\t', ';', ',', '|'];
  let best = ',';
  let bestScore = 0;

  for (const delim of candidates) {
    const counts = sampleLines
      .map((line) => line.split(delim).length - 1)
      .filter((c) => c > 0);
    if (counts.length === 0) continue;
    const avg = counts.reduce((a, b) => a + b, 0) / sampleLines.length;
    if (avg > bestScore) {
      bestScore = avg;
      best = delim;
    }
  }
  return best;
}

function parseTextMatrix(text: string): string[][] {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];
  const delimiter = detectDelimiter(lines.slice(0, 10));
  return lines.map((line) => parseCsvLine(line, delimiter));
}

function rowsToWorkers(rows: unknown[][], defaultList = ''): ParsedRosterResult {
  const stringRows = rows
    .map((row) => (Array.isArray(row) ? row.map(cellToString) : []))
    .filter((row) => row.some((cell) => cell.length > 0));

  if (stringRows.length === 0) {
    throw new Error('El archivo está vacío o no contiene filas con datos.');
  }

  let headerRowIdx = -1;
  let nombreIdx = -1;
  let apellidoIdx = -1;
  let tipoDocIdx = -1;
  let documentoIdx = -1;
  let listIdx = -1;
  let estadoIdx = -1;
  let obsIdx = -1;

  const scanLimit = Math.min(stringRows.length, 6);
  for (let r = 0; r < scanLimit; r += 1) {
    const headers = stringRows[r].map(normalizeHeader);
    const foundDoc = headers.findIndex(
      (h) =>
        h === 'documento' ||
        h === 'cedula' ||
        h === 'cc' ||
        h === 'identificacion' ||
        h === 'numero_documento' ||
        h === 'numero_de_documento' ||
        h === 'nro_documento' ||
        h === 'no_documento' ||
        h === 'doc' ||
        h.includes('cedula') ||
        h.includes('documento') ||
        h.includes('identificacion'),
    );
    const foundName = headers.findIndex(
      (h) =>
        h === 'nombre' ||
        h === 'nombres' ||
        h === 'nombre_completo' ||
        h === 'trabajador' ||
        h === 'empleado' ||
        h === 'colaborador' ||
        h === 'persona' ||
        h === 'afiliado' ||
        h.includes('nombre') ||
        h.includes('trabajador'),
    );

    if (foundDoc >= 0 || foundName >= 0) {
      headerRowIdx = r;
      documentoIdx = foundDoc;
      nombreIdx = foundName;
      apellidoIdx = headers.findIndex(
        (h, i) => i !== foundName && (h === 'apellido' || h === 'apellidos' || h.includes('apellido')),
      );
      tipoDocIdx = headers.findIndex(
        (h, i) =>
          i !== foundDoc &&
          (h === 'tipo_doc' ||
            h === 'tipo_documento' ||
            h === 'tipo_de_documento' ||
            h === 'tipo' ||
            h === 'td' ||
            h.includes('tipo_doc')),
      );
      listIdx = headers.findIndex(
        (h) =>
          h === 'lista' ||
          h === 'planta' ||
          h === 'sede' ||
          h === 'obra' ||
          h === 'proyecto' ||
          h === 'grupo' ||
          h === 'cliente' ||
          h === 'empresa' ||
          h === 'listname' ||
          h.includes('lista') ||
          h.includes('planta') ||
          h.includes('sede'),
      );
      estadoIdx = headers.findIndex((h) => h === 'estado' || h === 'estado_arl' || h.includes('estado'));
      obsIdx = headers.findIndex(
        (h) => h === 'observacion' || h === 'observaciones' || h === 'notas' || h.includes('observa'),
      );
      break;
    }
  }

  const dataStart = headerRowIdx >= 0 ? headerRowIdx + 1 : 0;
  const dataRows = stringRows.slice(dataStart);
  const nowIso = new Date().toISOString();
  const seenDocs = new Set<string>();
  const workers: WorkerRecord[] = [];
  const cleanDefaultList = defaultList.trim();

  // Heuristic fallback when file has no recognizable header row
  if (headerRowIdx < 0 && dataRows.length > 0) {
    const colCount = Math.max(...dataRows.slice(0, 20).map((r) => r.length));
    const sample = dataRows.slice(0, 20);
    let bestDocCol = -1;
    let bestDocHits = 0;
    let bestTypeCol = -1;
    let bestNameCol = -1;
    let bestNameScore = 0;

    for (let c = 0; c < colCount; c += 1) {
      let docHits = 0;
      let typeHits = 0;
      let nameScore = 0;
      for (const row of sample) {
        const val = (row[c] ?? '').trim();
        if (!val) continue;
        const cleanDoc = sanitizeDocumentNumber(val);
        if (/^\d{5,15}$/.test(cleanDoc)) {
          docHits += 1;
        } else if (/^(CC|CE|TI|PA|PT|PPT|PEP|NIT|RC|SC|CD)$/i.test(val)) {
          typeHits += 1;
        } else if (/[a-zA-ZáéíóúÁÉÍÓÚñÑ]{3,}/.test(val)) {
          nameScore += val.length;
        }
      }
      if (docHits > bestDocHits) {
        bestDocHits = docHits;
        bestDocCol = c;
      }
      if (typeHits >= Math.max(1, Math.floor(sample.length / 3)) && bestTypeCol < 0) {
        bestTypeCol = c;
      }
      if (nameScore > bestNameScore && c !== bestDocCol) {
        bestNameScore = nameScore;
        bestNameCol = c;
      }
    }

    documentoIdx = bestDocCol;
    tipoDocIdx = bestTypeCol;
    nombreIdx = bestNameCol;
  }

  for (let i = 0; i < dataRows.length; i += 1) {
    const row = dataRows[i];
    let rawDoc = documentoIdx >= 0 ? row[documentoIdx] ?? '' : '';
    let rawTipo = tipoDocIdx >= 0 ? row[tipoDocIdx] ?? '' : '';
    let rawNombre = nombreIdx >= 0 ? row[nombreIdx] ?? '' : '';
    const rawApellido = apellidoIdx >= 0 ? row[apellidoIdx] ?? '' : '';

    if (rawApellido && !rawNombre.toLowerCase().includes(rawApellido.toLowerCase())) {
      rawNombre = `${rawNombre} ${rawApellido}`.trim();
    }

    // If a single row wasn't mapped cleanly, try extracting doc from any cell in the row
    if (!rawDoc) {
      for (let c = 0; c < row.length; c += 1) {
        const candidate = sanitizeDocumentNumber(row[c] ?? '');
        if (/^\d{5,15}$/.test(candidate)) {
          rawDoc = candidate;
          if (!rawNombre) {
            rawNombre = row
              .filter((_, idx) => idx !== c && !/^(CC|CE|TI|PA|PT|PPT|PEP|NIT|RC)$/i.test(row[idx] ?? ''))
              .join(' ')
              .trim();
          }
          break;
        }
      }
    }

    const documento = sanitizeDocumentNumber(rawDoc);
    if (!documento || documento.length < 3) continue;
    if (seenDocs.has(documento)) continue;
    seenDocs.add(documento);

    const tipoDoc: DocumentType = normalizeDocType(rawTipo || 'CC');
    const nombre = rawNombre.replace(/\s+/g, ' ').trim() || `Trabajador ${documento}`;
    const listName = (listIdx >= 0 ? row[listIdx] ?? '' : '').trim() || cleanDefaultList;
    const estado: WorkerStatus = estadoIdx >= 0 && row[estadoIdx] ? parseStatusValue(row[estadoIdx]) : 'pendiente';
    const observacion = obsIdx >= 0 ? (row[obsIdx] ?? '').trim() : '';

    workers.push({
      id: createWorkerId(documento, i),
      nombre,
      tipoDoc,
      documento,
      estado,
      observacion,
      updatedAt: nowIso,
      ...(listName ? { lista: listName } : {}),
    });
  }

  if (workers.length === 0) {
    throw new Error(
      'No se encontraron documentos válidos. Incluye columnas como Nombre, Tipo_Doc y Documento.',
    );
  }

  return {
    workers,
    totalRows: dataRows.length,
  };
}

export async function parseExcelRosterFile(file: File): Promise<ParsedRosterResult> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    const text = await file.text();
    const matrix = parseTextMatrix(text);
    return rowsToWorkers(matrix);
  }

  if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
    throw new Error(
      'El formato antiguo .xls no es compatible directamente. Guárdalo como .xlsx o .csv e inténtalo de nuevo.',
    );
  }

  try {
    const sheetRows = await readSheet(file);
    return rowsToWorkers(sheetRows as unknown[][]);
  } catch (err) {
    // Fallback in case the file is actually a CSV/text file renamed to .xlsx
    try {
      const text = await file.text();
      if (text && !text.startsWith('PK')) {
        const matrix = parseTextMatrix(text);
        if (matrix.length > 0) {
          return rowsToWorkers(matrix);
        }
      }
    } catch {
      // Ignore fallback error
    }
    throw new Error(
      err instanceof Error
        ? `No se pudo leer el archivo Excel: ${err.message}`
        : 'No se pudo leer el archivo Excel seleccionado.',
    );
  }
}

export function parsePastedRosterText(text: string, defaultList = ''): WorkerRecord[] {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const cleanDefaultList = defaultList.trim();
  const nowIso = new Date().toISOString();
  const seenDocs = new Set<string>();
  const workers: WorkerRecord[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const normalizedLine = normalizeHeader(line);
    if (
      i === 0 &&
      (normalizedLine.includes('documento') || normalizedLine.includes('cedula')) &&
      (normalizedLine.includes('nombre') || normalizedLine.includes('trabajador'))
    ) {
      continue;
    }

    let nombre = '';
    let tipoDoc: DocumentType = 'CC';
    let documento = '';
    let listName = cleanDefaultList;

    if (line.includes('\t') || line.includes(';') || line.includes(',') || line.includes('|')) {
      const delim = line.includes('\t')
        ? '\t'
        : line.includes(';')
          ? ';'
          : line.includes('|')
            ? '|'
            : ',';
      const parts = parseCsvLine(line, delim).filter((p) => p.length > 0);
      const docPartIdx = parts.findIndex((p) => /^\d{5,15}$/.test(sanitizeDocumentNumber(p)));
      if (docPartIdx >= 0) {
        documento = sanitizeDocumentNumber(parts[docPartIdx]);
        const remaining = parts.filter((_, idx) => idx !== docPartIdx);
        const typeIdx = remaining.findIndex((p) =>
          /^(CC|CE|TI|PA|PT|PPT|PEP|NIT|RC|SC|CD)$/i.test(p.trim()),
        );
        if (typeIdx >= 0) {
          tipoDoc = normalizeDocType(remaining[typeIdx]);
          remaining.splice(typeIdx, 1);
        }
        if (remaining.length >= 1) {
          nombre = remaining[0];
        }
        if (remaining.length >= 2 && !listName) {
          listName = remaining[1];
        }
      }
    }

    if (!documento) {
      const typeMatch = line.match(/\b(CC|CE|TI|PA|PPT|PT|PEP|NIT|RC)\b/i);
      if (typeMatch) {
        tipoDoc = normalizeDocType(typeMatch[1]);
      }

      const docMatch = line.match(/(?:\d[\d.\s,-]{4,16}\d|\d{5,15})/);
      if (docMatch) {
        documento = sanitizeDocumentNumber(docMatch[0]);
        nombre = line
          .replace(docMatch[0], ' ')
          .replace(/\b(CC|CE|TI|PA|PPT|PT|PEP|NIT|RC)\b/gi, ' ')
          .replace(/^[\s\-–—:,;|/]+|[\s\-–—:,;|/]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }

    if (!documento || documento.length < 3 || seenDocs.has(documento)) continue;
    seenDocs.add(documento);

    workers.push({
      id: createWorkerId(documento, i),
      nombre: nombre || `Trabajador ${documento}`,
      tipoDoc,
      documento,
      estado: 'pendiente',
      observacion: '',
      updatedAt: nowIso,
      ...(listName ? { lista: listName } : {}),
    });
  }

  return workers;
}

export function mergeWorkerLists(
  existing: WorkerRecord[],
  incoming: WorkerRecord[],
  options?: { listTag?: string },
): MergeWorkerListsResult {
  const listTag = options?.listTag?.trim() ?? '';
  const nowIso = new Date().toISOString();

  const merged = existing.map((w) => ({ ...w }));
  const byDoc = new Map<string, number>();
  merged.forEach((w, idx) => {
    const cleanDoc = sanitizeDocumentNumber(w.documento);
    if (cleanDoc) byDoc.set(cleanDoc, idx);
  });

  const added: WorkerRecord[] = [];
  const updatedExisting: WorkerRecord[] = [];
  const matchedTargets: WorkerRecord[] = [];
  const seenIncoming = new Set<string>();

  for (const item of incoming) {
    const cleanDoc = sanitizeDocumentNumber(item.documento);
    if (!cleanDoc || seenIncoming.has(cleanDoc)) continue;
    seenIncoming.add(cleanDoc);

    const effectiveList = listTag || item.lista?.trim() || '';
    const existingIdx = byDoc.get(cleanDoc);

    if (existingIdx !== undefined) {
      const current = merged[existingIdx];
      const incomingName = item.nombre.trim();
      const hasGenericCurrentName =
        !current.nombre.trim() || current.nombre.trim().toLowerCase().startsWith('trabajador ');
      const hasMeaningfulIncomingName =
        incomingName.length > 0 && !incomingName.toLowerCase().startsWith('trabajador ');

      const updated: WorkerRecord = {
        ...current,
        nombre:
          hasGenericCurrentName && hasMeaningfulIncomingName
            ? incomingName
            : current.nombre || incomingName || `Trabajador ${cleanDoc}`,
        tipoDoc: current.tipoDoc || item.tipoDoc || 'CC',
        documento: cleanDoc,
        lista: effectiveList || current.lista,
        updatedAt: nowIso,
      };
      merged[existingIdx] = updated;
      updatedExisting.push(updated);
      matchedTargets.push(updated);
    } else {
      const nextWorker: WorkerRecord = {
        ...item,
        id: item.id || createWorkerId(cleanDoc, merged.length),
        documento: cleanDoc,
        tipoDoc: normalizeDocType(item.tipoDoc),
        nombre: item.nombre.trim() || `Trabajador ${cleanDoc}`,
        estado: item.estado || 'pendiente',
        observacion: item.observacion || '',
        updatedAt: nowIso,
        ...(effectiveList ? { lista: effectiveList } : {}),
      };
      byDoc.set(cleanDoc, merged.length);
      merged.push(nextWorker);
      added.push(nextWorker);
      matchedTargets.push(nextWorker);
    }
  }

  return {
    merged,
    added,
    updatedExisting,
    matchedTargets,
  };
}

function buildPersonalTemplateRows(workers: WorkerRecord[]): Row[] {
  const header: Row = [
    { value: 'Nombre', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Tipo_Doc', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Documento', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Lista', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
  ];

  const source =
    workers.length > 0
      ? workers
      : [
          {
            id: 'sample-1',
            nombre: 'CARLOS ANDRES GOMEZ PEREZ',
            tipoDoc: 'CC' as DocumentType,
            documento: '1012345678',
            lista: 'Planta Principal',
            estado: 'pendiente' as WorkerStatus,
            observacion: '',
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'sample-2',
            nombre: 'MARIA FERNANDA LOPEZ RUIZ',
            tipoDoc: 'CC' as DocumentType,
            documento: '52876543',
            lista: 'Planta Principal',
            estado: 'pendiente' as WorkerStatus,
            observacion: '',
            updatedAt: new Date().toISOString(),
          },
        ];

  const body: Row[] = source.map((w) => [
    { type: String, value: w.nombre },
    { type: String, value: w.tipoDoc },
    { type: String, value: sanitizeDocumentNumber(w.documento) },
    { type: String, value: w.lista ?? '' },
  ]);

  return [header, ...body];
}

export async function createPersonalTemplateExcelBlob(workers: WorkerRecord[]): Promise<Blob> {
  const rows = buildPersonalTemplateRows(workers);
  return writeXlsxFile(rows, {
    sheet: 'Personal_ARL',
    columns: [{ width: 38 }, { width: 12 }, { width: 18 }, { width: 24 }],
    stickyRowsCount: 1,
  }).toBlob();
}

export async function downloadPersonalTemplateExcel(
  workers: WorkerRecord[],
  fileName = 'personal_arl.xlsx',
): Promise<void> {
  const rows = buildPersonalTemplateRows(workers);
  const safeName = fileName.toLowerCase().endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  await writeXlsxFile(rows, {
    sheet: 'Personal_ARL',
    columns: [{ width: 38 }, { width: 12 }, { width: 18 }, { width: 24 }],
    stickyRowsCount: 1,
  }).toFile(safeName);
}

export async function downloadControlReportExcel(
  workers: WorkerRecord[],
  fileName = 'Reporte_Estado_ARL.xlsx',
): Promise<void> {
  const total = workers.length;
  const descargados = workers.filter((w) => w.estado === 'descargado').length;
  const pendientes = workers.filter((w) => w.estado === 'pendiente').length;
  const noAfiliados = workers.filter((w) => w.estado === 'sin_afiliacion').length;
  const errores = workers.filter((w) => w.estado === 'error').length;
  const conArlPdf = workers.filter((w) => Boolean(w.pdfFileName)).length;
  const conHvPdf = workers.filter((w) => Boolean(w.hvFileName)).length;
  const avancePct = total > 0 ? Math.round((descargados / total) * 100) : 0;

  const summaryRows: Row[] = [
    [
      { value: 'Indicador', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
      { value: 'Valor', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    ],
    [{ type: String, value: 'Total personal registrado' }, { type: Number, value: total }],
    [{ type: String, value: 'Descargados OK' }, { type: Number, value: descargados }],
    [{ type: String, value: 'Pendientes por consultar' }, { type: Number, value: pendientes }],
    [{ type: String, value: 'Sin afiliación ARL SURA' }, { type: Number, value: noAfiliados }],
    [{ type: String, value: 'Errores / Revisar manualmente' }, { type: Number, value: errores }],
    [{ type: String, value: 'Con certificado ARL PDF adjunto' }, { type: Number, value: conArlPdf }],
    [{ type: String, value: 'Con Hoja de Vida PDF adjunta' }, { type: Number, value: conHvPdf }],
    [{ type: String, value: 'Avance completado (%)' }, { type: String, value: `${avancePct}%` }],
    [
      { type: String, value: 'Fecha de generación' },
      { type: String, value: new Date().toLocaleString('es-CO') },
    ],
  ];

  const detailHeader: Row = [
    { value: 'Tipo_Doc', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Documento', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Nombre', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Lista / Planta', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Estado_ARL', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Periodo_ARL', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Archivo_ARL_PDF', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Archivo_Hoja_Vida', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Observacion', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
    { value: 'Actualizado', fontWeight: 'bold', backgroundColor: '#E2E8F0' },
  ];

  const detailRows: Row[] = [
    detailHeader,
    ...workers.map((w) => [
      { type: String, value: w.tipoDoc },
      { type: String, value: sanitizeDocumentNumber(w.documento) },
      { type: String, value: w.nombre },
      { type: String, value: w.lista ?? '' },
      { type: String, value: STATUS_LABELS[w.estado] ?? w.estado },
      { type: String, value: w.arlPeriod ?? '' },
      { type: String, value: w.pdfFileName ?? '' },
      { type: String, value: w.hvFileName ?? '' },
      { type: String, value: w.observacion ?? '' },
      {
        type: String,
        value: w.updatedAt ? new Date(w.updatedAt).toLocaleString('es-CO') : '',
      },
    ]),
  ];

  const sheets: Sheet<FileContent>[] = [
    {
      sheet: 'Resumen',
      data: summaryRows,
      columns: [{ width: 34 }, { width: 24 }],
      stickyRowsCount: 1,
    },
    {
      sheet: 'Detalle_ARL',
      data: detailRows,
      columns: [
        { width: 10 },
        { width: 16 },
        { width: 34 },
        { width: 22 },
        { width: 18 },
        { width: 14 },
        { width: 34 },
        { width: 34 },
        { width: 40 },
        { width: 22 },
      ],
      stickyRowsCount: 1,
    },
  ];

  const baseName = sanitizeFilenameSegment(fileName.replace(/\.xlsx$/i, '')) || 'Reporte_Estado_ARL';
  const safeName = `${baseName}.xlsx`;
  await writeXlsxFile(sheets).toFile(safeName);
}
