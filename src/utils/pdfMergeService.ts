import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { triggerBlobDownload } from './arlFormat';

export interface MergeablePdfItem {
  id: string;
  file: File;
  displayName: string;
  subtitle: string;
  source: 'arl' | 'hv' | 'upload';
  workerId?: string;
  documento?: string;
  lista?: string;
}

export interface MergedPdfOutput {
  id: string;
  fileName: string;
  blob: Blob;
  fileCount: number;
  pageCount: number;
}

function sanitizeOutputBaseName(name: string, fallback: string): string {
  const clean = String(name ?? '')
    .trim()
    .replace(/\.pdf$/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean.slice(0, 80) || fallback;
}

export async function readPdfPageCount(file: File): Promise<number | undefined> {
  try {
    const bytes = await file.arrayBuffer();
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPageCount();
  } catch {
    return undefined;
  }
}

export async function mergePdfItemsToSingleBlob(
  items: MergeablePdfItem[],
  outputBaseName: string,
): Promise<MergedPdfOutput> {
  if (items.length === 0) {
    throw new Error('No hay archivos PDF para unir.');
  }

  const mergedDoc = await PDFDocument.create();
  let includedFiles = 0;

  for (const item of items) {
    const bytes = await item.file.arrayBuffer();
    const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pageIndices = srcDoc.getPageIndices();
    if (pageIndices.length === 0) continue;
    const copiedPages = await mergedDoc.copyPages(srcDoc, pageIndices);
    for (const page of copiedPages) {
      mergedDoc.addPage(page);
    }
    includedFiles += 1;
  }

  if (mergedDoc.getPageCount() === 0) {
    throw new Error('Ninguno de los archivos seleccionados contenía páginas PDF válidas.');
  }

  const pdfBytes = await mergedDoc.save();
  const safeArray = new Uint8Array(new ArrayBuffer(pdfBytes.byteLength));
  safeArray.set(pdfBytes);

  const base = sanitizeOutputBaseName(outputBaseName, 'ARL_Unidas');
  const fileName = `${base}.pdf`;

  return {
    id: crypto.randomUUID(),
    fileName,
    blob: new Blob([safeArray], { type: 'application/pdf' }),
    fileCount: includedFiles,
    pageCount: mergedDoc.getPageCount(),
  };
}

export async function mergePdfItemsInBatches(
  items: MergeablePdfItem[],
  batchSize: number,
  outputBaseName: string,
): Promise<MergedPdfOutput[]> {
  const safeBatchSize = Math.max(1, Math.floor(batchSize));
  const base = sanitizeOutputBaseName(outputBaseName, 'ARL_Unidas');
  const outputs: MergedPdfOutput[] = [];

  for (let i = 0; i < items.length; i += safeBatchSize) {
    const slice = items.slice(i, i + safeBatchSize);
    const batchNumber = Math.floor(i / safeBatchSize) + 1;
    const batchLabel =
      items.length <= safeBatchSize
        ? base
        : `${base}_Lote_${String(batchNumber).padStart(2, '0')}`;
    const merged = await mergePdfItemsToSingleBlob(slice, batchLabel);
    outputs.push(merged);
  }

  return outputs;
}

export async function downloadMergedBatchesAsZip(
  batches: MergedPdfOutput[],
  zipBaseName: string,
): Promise<void> {
  if (batches.length === 0) return;
  const zip = new JSZip();
  for (const batch of batches) {
    zip.file(batch.fileName, batch.blob);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  const base = sanitizeOutputBaseName(zipBaseName, 'ARL_Lotes_Unidos');
  triggerBlobDownload(blob, `${base}.zip`);
}
