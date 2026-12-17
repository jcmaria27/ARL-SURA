import type { WorkerRecord } from '../types/arl';
import { sanitizeDocumentNumber } from './arlFormat';

const DB_NAME = 'gestor_arl_sura_pdf_vault_v1';
const DB_VERSION = 1;
const STORE_NAME = 'pdfs';

interface StoredVaultEntry {
  key: string;
  workerId: string;
  documento: string;
  kind: 'arl' | 'hv';
  fileName: string;
  mimeType: string;
  period: string;
  blob: Blob;
  savedAt: string;
}

export function getCurrentPeriod(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function formatPeriodLabel(period?: string): string {
  if (!period || !/^\d{4}-\d{2}$/.test(period)) {
    return 'Sin periodo';
  }
  const [yearStr, monthStr] = period.split('-');
  const date = new Date(Number(yearStr), Number(monthStr) - 1, 1);
  if (Number.isNaN(date.getTime())) return period;
  try {
    return new Intl.DateTimeFormat('es-CO', {
      month: 'long',
      year: 'numeric',
    }).format(date);
  } catch {
    return period;
  }
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en este navegador.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('No se pudo abrir la bóveda local.'));
  });
}

function makeVaultKey(kind: 'arl' | 'hv', workerId: string, documento?: string): string {
  const cleanDoc = sanitizeDocumentNumber(documento);
  return cleanDoc ? `${kind}:doc:${cleanDoc}` : `${kind}:id:${workerId}`;
}

export async function savePdfToVault(
  workerId: string,
  kind: 'arl' | 'hv',
  file: File | Blob,
  fileName: string,
  period: string,
  documento?: string,
): Promise<void> {
  try {
    const db = await openVaultDb();
    const cleanDoc = sanitizeDocumentNumber(documento);
    const key = makeVaultKey(kind, workerId, cleanDoc);
    const entry: StoredVaultEntry = {
      key,
      workerId,
      documento: cleanDoc,
      kind,
      fileName,
      mimeType: file.type || 'application/pdf',
      period,
      blob: file,
      savedAt: new Date().toISOString(),
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore IndexedDB quota or private browsing errors
  }
}

export async function loadAllVaultPdfs(workers: WorkerRecord[]): Promise<{
  arlFiles: Map<string, File>;
  hvFiles: Map<string, File>;
  periods: Map<string, string>;
}> {
  const arlFiles = new Map<string, File>();
  const hvFiles = new Map<string, File>();
  const periods = new Map<string, string>();

  if (workers.length === 0) {
    return { arlFiles, hvFiles, periods };
  }

  try {
    const db = await openVaultDb();
    const entries = await new Promise<StoredVaultEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredVaultEntry[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    const byWorkerId = new Map<string, WorkerRecord>();
    const byDoc = new Map<string, WorkerRecord>();
    for (const w of workers) {
      byWorkerId.set(w.id, w);
      const cleanDoc = sanitizeDocumentNumber(w.documento);
      if (cleanDoc) byDoc.set(cleanDoc, w);
    }

    for (const entry of entries) {
      const matched =
        (entry.documento ? byDoc.get(entry.documento) : undefined) ||
        byWorkerId.get(entry.workerId);
      if (!matched || !entry.blob) continue;

      const restoredFile = new File([entry.blob], entry.fileName || 'documento.pdf', {
        type: entry.mimeType || 'application/pdf',
      });

      if (entry.kind === 'arl') {
        arlFiles.set(matched.id, restoredFile);
        if (entry.period) periods.set(matched.id, entry.period);
      } else if (entry.kind === 'hv') {
        hvFiles.set(matched.id, restoredFile);
      }
    }
  } catch {
    // Gracefully fall back to empty vault maps
  }

  return { arlFiles, hvFiles, periods };
}

export async function deleteWorkerVaultPdfs(
  targets: Array<{ id: string; documento?: string }>,
): Promise<void> {
  if (targets.length === 0) return;
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const target of targets) {
        const cleanDoc = sanitizeDocumentNumber(target.documento);
        store.delete(`arl:id:${target.id}`);
        store.delete(`hv:id:${target.id}`);
        if (cleanDoc) {
          store.delete(`arl:doc:${cleanDoc}`);
          store.delete(`hv:doc:${cleanDoc}`);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore delete failures
  }
}
