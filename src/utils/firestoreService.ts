import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import type {
  ConsultationKind,
  ConsultationRecord,
  ConsultationResultStatus,
  WorkerRecord,
} from '../types/arl';
import { normalizeDocType, sanitizeDocumentNumber } from './arlFormat';

export const DEFAULT_WORKSPACE_ID = 'planta_principal';
const STORAGE_WORKSPACE_KEY = 'gestor_arl_sura_workspace_id_v1';
const MAX_CLOUD_PDF_BYTES = 550000;
const MAX_CLOUD_PDF_BASE64 = 760000;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function sanitizeWorkspaceId(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned.length >= 3 ? cleaned : DEFAULT_WORKSPACE_ID;
}

export function resolveInitialWorkspaceId(): string {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('espacio') || params.get('workspace') || params.get('org');
    if (fromUrl && fromUrl.trim().length >= 3) {
      const clean = sanitizeWorkspaceId(fromUrl);
      try {
        localStorage.setItem(STORAGE_WORKSPACE_KEY, clean);
      } catch {
        // Ignore storage errors
      }
      return clean;
    }
    try {
      const saved = localStorage.getItem(STORAGE_WORKSPACE_KEY);
      if (saved && saved.trim().length >= 3) {
        return sanitizeWorkspaceId(saved);
      }
    } catch {
      // Ignore storage errors
    }
  }
  return DEFAULT_WORKSPACE_ID;
}

export function persistActiveWorkspaceId(workspaceId: string): string {
  const clean = sanitizeWorkspaceId(workspaceId);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_WORKSPACE_KEY, clean);
    } catch {
      // Ignore storage errors
    }
    try {
      const url = new URL(window.location.href);
      if (clean === DEFAULT_WORKSPACE_ID) {
        url.searchParams.delete('espacio');
      } else {
        url.searchParams.set('espacio', clean);
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore history API restrictions
    }
  }
  return clean;
}

export function generatePrivateWorkspaceId(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(14);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let token = '';
  for (const b of bytes) {
    token += alphabet[b % alphabet.length];
  }
  return `esp_${token}`;
}

export function buildWorkspaceShareUrl(workspaceId: string): string {
  const clean = sanitizeWorkspaceId(workspaceId);
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.hash = '';
  if (clean === DEFAULT_WORKSPACE_ID) {
    url.searchParams.delete('espacio');
  } else {
    url.searchParams.set('espacio', clean);
  }
  return url.toString();
}

const knownWorkspaces = new Set<string>();
const knownWorkerDocIds = new Set<string>();
const knownArlFileDocIds = new Set<string>();

export function clearCloudCache(): void {
  knownWorkspaces.clear();
  knownWorkerDocIds.clear();
  knownArlFileDocIds.clear();
}

export function getWorkerDocId(documento: string, fallbackId?: string): string {
  const cleanDoc = sanitizeDocumentNumber(documento);
  if (cleanDoc) {
    return `doc_${cleanDoc}`.slice(0, 128);
  }
  const safeFallback = String(fallbackId ?? 'worker')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 120);
  return `id_${safeFallback || 'worker'}`;
}

function timestampToIso(value: unknown, fallback = ''): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallback;
    }
  }
  if (typeof value === 'string') return value;
  return fallback;
}

function sanitizeStrictId(raw: string, fallback: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 128);
  return cleaned || fallback;
}

function sanitizePeriod(raw?: string): string {
  const val = String(raw ?? '').trim();
  return /^\d{4}-\d{2}$/.test(val) ? val : '';
}

function formatWorkspaceLabel(workspaceId: string): string {
  if (workspaceId === DEFAULT_WORKSPACE_ID) return 'Espacio Compartido Principal';
  return `Espacio ${workspaceId}`.slice(0, 120);
}

async function ensureWorkspaceDocument(workspaceId: string, uid: string): Promise<void> {
  if (knownWorkspaces.has(workspaceId)) return;
  const wsPath = `workspaces/${workspaceId}`;
  const wsRef = doc(db, 'workspaces', workspaceId);
  try {
    const snap = await getDoc(wsRef);
    if (snap.exists()) {
      knownWorkspaces.add(workspaceId);
      return;
    }
    await setDoc(wsRef, {
      workspaceId,
      label: formatWorkspaceLabel(workspaceId),
      createdBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    knownWorkspaces.add(workspaceId);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, wsPath);
  }
}

function buildWorkerWriteFields(workspaceId: string, uid: string, worker: WorkerRecord) {
  const cleanDoc = sanitizeDocumentNumber(worker.documento) || '0000';
  const cleanName = String(worker.nombre ?? '').trim().slice(0, 160) || `Trabajador ${cleanDoc}`;
  const validStatus =
    worker.estado === 'descargado' ||
    worker.estado === 'sin_afiliacion' ||
    worker.estado === 'error'
      ? worker.estado
      : 'pendiente';

  return {
    workspaceId,
    updatedBy: uid,
    workerId: sanitizeStrictId(worker.id, getWorkerDocId(cleanDoc)),
    nombre: cleanName,
    tipoDoc: normalizeDocType(worker.tipoDoc),
    documento: cleanDoc.slice(0, 32),
    estado: validStatus,
    observacion: String(worker.observacion ?? '').slice(0, 500),
    lista: String(worker.lista ?? '').trim().slice(0, 80),
    pdfFileName: String(worker.pdfFileName ?? '').slice(0, 200),
    pdfSize: Math.max(0, Math.min(50000000, Math.floor(Number(worker.pdfSize ?? 0) || 0))),
    arlPeriod: sanitizePeriod(worker.arlPeriod),
    arlVersion: Math.max(0, Math.min(100000, Math.floor(Number(worker.arlVersion ?? 0) || 0))),
    lastSearchedAt: String(worker.lastSearchedAt ?? '').slice(0, 40),
    hvFileName: String(worker.hvFileName ?? '').slice(0, 200),
    hvSize: Math.max(0, Math.min(50000000, Math.floor(Number(worker.hvSize ?? 0) || 0))),
    hvUpdatedAt: String(worker.hvUpdatedAt ?? '').slice(0, 40),
  };
}

function mapDocToWorker(docId: string, data: Record<string, unknown>): WorkerRecord {
  const estadoRaw = String(data.estado ?? 'pendiente');
  const estado =
    estadoRaw === 'descargado' || estadoRaw === 'sin_afiliacion' || estadoRaw === 'error'
      ? estadoRaw
      : 'pendiente';

  const arlVersionNum = Number(data.arlVersion ?? 0);
  const pdfSizeNum = Number(data.pdfSize ?? 0);
  const hvSizeNum = Number(data.hvSize ?? 0);

  return {
    id: String(data.workerId || docId),
    nombre: String(data.nombre ?? ''),
    tipoDoc: normalizeDocType(data.tipoDoc),
    documento: String(data.documento ?? ''),
    estado,
    observacion: String(data.observacion ?? ''),
    lista: String(data.lista ?? '') || undefined,
    pdfFileName: String(data.pdfFileName ?? '') || undefined,
    pdfSize: pdfSizeNum > 0 ? pdfSizeNum : undefined,
    arlPeriod: String(data.arlPeriod ?? '') || undefined,
    arlVersion: arlVersionNum > 0 ? arlVersionNum : undefined,
    lastSearchedAt: String(data.lastSearchedAt ?? '') || undefined,
    hvFileName: String(data.hvFileName ?? '') || undefined,
    hvSize: hvSizeNum > 0 ? hvSizeNum : undefined,
    hvUpdatedAt: String(data.hvUpdatedAt ?? '') || undefined,
    updatedAt: timestampToIso(data.updatedAt, new Date().toISOString()),
  };
}

function mapDocToConsultation(docId: string, data: Record<string, unknown>): ConsultationRecord {
  const kindRaw = String(data.kind ?? 'arl_sura');
  const kind: ConsultationKind =
    kindRaw === 'arl_manual' ||
    kindRaw === 'hv_search' ||
    kindRaw === 'hv_manual' ||
    kindRaw === 'datos_actualizados'
      ? kindRaw
      : 'arl_sura';

  const resultRaw = String(data.resultStatus ?? 'actualizado');
  const resultStatus: ConsultationResultStatus =
    resultRaw === 'descargado' || resultRaw === 'sin_afiliacion' || resultRaw === 'error'
      ? resultRaw
      : 'actualizado';

  return {
    id: docId,
    workerDocId: String(data.workerDocId ?? ''),
    workerId: String(data.workerDocId ?? ''),
    workerName: String(data.workerName ?? ''),
    documento: String(data.documento ?? ''),
    kind,
    resultStatus,
    fileName: String(data.fileName ?? ''),
    fileSize: Number(data.fileSize ?? 0) || 0,
    summary: String(data.summary ?? ''),
    timestamp: timestampToIso(data.createdAt, new Date().toISOString()),
  };
}

async function fileToBase64(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('No se pudo convertir el PDF a base64.'));
    reader.readAsDataURL(file);
  });
}

function base64ToPdfFile(base64: string, fileName: string): File {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], fileName || 'certificado.pdf', { type: 'application/pdf' });
}

export async function loadWorkspaceCloudData(
  workspaceId: string,
  uid: string,
): Promise<{
  workers: WorkerRecord[];
  consultations: ConsultationRecord[];
}> {
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  await ensureWorkspaceDocument(cleanWs, uid);

  const workersPath = `workspaces/${cleanWs}/workers`;
  const consultationsPath = `workspaces/${cleanWs}/consultations`;
  const workersRef = collection(db, 'workspaces', cleanWs, 'workers');
  const consultationsRef = collection(db, 'workspaces', cleanWs, 'consultations');

  try {
    const [workersSnap, consultationsSnap] = await Promise.all([
      getDocs(query(workersRef, where('workspaceId', '==', cleanWs), limit(500))),
      getDocs(
        query(
          consultationsRef,
          where('workspaceId', '==', cleanWs),
          orderBy('createdAt', 'desc'),
          limit(200),
        ),
      ).catch(() =>
        getDocs(query(consultationsRef, where('workspaceId', '==', cleanWs), limit(200))),
      ),
    ]);

    const workers: WorkerRecord[] = [];
    for (const snap of workersSnap.docs) {
      knownWorkerDocIds.add(`${cleanWs}:${snap.id}`);
      workers.push(mapDocToWorker(snap.id, snap.data() as Record<string, unknown>));
    }
    workers.sort(
      (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
    );

    const consultations: ConsultationRecord[] = consultationsSnap.docs
      .map((snap) => mapDocToConsultation(snap.id, snap.data() as Record<string, unknown>))
      .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

    return { workers, consultations };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `${workersPath} | ${consultationsPath}`);
  }
}

export function subscribeToWorkspaceWorkers(
  workspaceId: string,
  onData: (workers: WorkerRecord[]) => void,
  onError: (err: unknown) => void,
): () => void {
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  const workersPath = `workspaces/${cleanWs}/workers`;
  const workersRef = collection(db, 'workspaces', cleanWs, 'workers');
  const q = query(workersRef, where('workspaceId', '==', cleanWs), limit(500));

  return onSnapshot(
    q,
    (snapshot) => {
      const list: WorkerRecord[] = [];
      for (const snap of snapshot.docs) {
        knownWorkerDocIds.add(`${cleanWs}:${snap.id}`);
        list.push(mapDocToWorker(snap.id, snap.data() as Record<string, unknown>));
      }
      list.sort(
        (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
      );
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, workersPath);
      } catch (wrapped) {
        onError(wrapped);
      }
    },
  );
}

export async function upsertWorkerInCloud(
  workspaceId: string,
  uid: string,
  worker: WorkerRecord,
): Promise<void> {
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  await ensureWorkspaceDocument(cleanWs, uid);

  const docId = getWorkerDocId(worker.documento, worker.id);
  const cacheKey = `${cleanWs}:${docId}`;
  const docPath = `workspaces/${cleanWs}/workers/${docId}`;
  const ref = doc(db, 'workspaces', cleanWs, 'workers', docId);
  const fields = buildWorkerWriteFields(cleanWs, uid, worker);

  try {
    let exists = knownWorkerDocIds.has(cacheKey);
    if (!exists) {
      const snap = await getDoc(ref);
      exists = snap.exists();
      if (exists) knownWorkerDocIds.add(cacheKey);
    }

    if (exists) {
      const { workspaceId: _ws, ...updatable } = fields;
      await updateDoc(ref, {
        ...updatable,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownWorkerDocIds.add(cacheKey);
    }
  } catch (err) {
    knownWorkerDocIds.delete(cacheKey);
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncWorkersBatchToCloud(
  workspaceId: string,
  uid: string,
  workers: WorkerRecord[],
): Promise<void> {
  if (workers.length === 0) return;
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  await ensureWorkspaceDocument(cleanWs, uid);

  const workersPath = `workspaces/${cleanWs}/workers`;
  const deduped = new Map<string, WorkerRecord>();
  for (const w of workers) {
    deduped.set(getWorkerDocId(w.documento, w.id), w);
  }
  const entries = Array.from(deduped.entries());

  try {
    const missingChecks = entries.filter(([docId]) => !knownWorkerDocIds.has(`${cleanWs}:${docId}`));
    if (missingChecks.length > 0) {
      const existingSnap = await getDocs(
        query(
          collection(db, 'workspaces', cleanWs, 'workers'),
          where('workspaceId', '==', cleanWs),
          limit(500),
        ),
      );
      for (const snap of existingSnap.docs) {
        knownWorkerDocIds.add(`${cleanWs}:${snap.id}`);
      }
    }

    const chunkSize = 400;
    for (let i = 0; i < entries.length; i += chunkSize) {
      const slice = entries.slice(i, i + chunkSize);
      const batch = writeBatch(db);

      for (const [docId, worker] of slice) {
        const cacheKey = `${cleanWs}:${docId}`;
        const ref = doc(db, 'workspaces', cleanWs, 'workers', docId);
        const fields = buildWorkerWriteFields(cleanWs, uid, worker);

        if (knownWorkerDocIds.has(cacheKey)) {
          const { workspaceId: _ws, ...updatable } = fields;
          batch.update(ref, {
            ...updatable,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(ref, {
            ...fields,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          knownWorkerDocIds.add(cacheKey);
        }
      }

      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, workersPath);
  }
}

export async function deleteWorkersFromCloud(
  workspaceId: string,
  workers: WorkerRecord[],
): Promise<void> {
  if (workers.length === 0) return;
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  const workersPath = `workspaces/${cleanWs}/workers`;

  const docIds = Array.from(new Set(workers.map((w) => getWorkerDocId(w.documento, w.id))));
  const chunkSize = 200;

  try {
    for (let i = 0; i < docIds.length; i += chunkSize) {
      const slice = docIds.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      for (const docId of slice) {
        batch.delete(doc(db, 'workspaces', cleanWs, 'workers', docId));
        batch.delete(doc(db, 'workspaces', cleanWs, 'arlFiles', docId));
        knownWorkerDocIds.delete(`${cleanWs}:${docId}`);
        knownArlFileDocIds.delete(`${cleanWs}:${docId}`);
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, workersPath);
  }
}

export async function replaceWorkersInCloud(
  workspaceId: string,
  uid: string,
  previousWorkers: WorkerRecord[],
  nextWorkers: WorkerRecord[],
): Promise<void> {
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  const nextDocIds = new Set(nextWorkers.map((w) => getWorkerDocId(w.documento, w.id)));
  const toDelete = previousWorkers.filter(
    (w) => !nextDocIds.has(getWorkerDocId(w.documento, w.id)),
  );
  if (toDelete.length > 0) {
    await deleteWorkersFromCloud(cleanWs, toDelete);
  }
  if (nextWorkers.length > 0) {
    await syncWorkersBatchToCloud(cleanWs, uid, nextWorkers);
  }
}

export async function saveArlFileToCloud(
  workspaceId: string,
  uid: string,
  worker: WorkerRecord,
  file: File,
  fileName: string,
  period: string,
  version: number,
): Promise<void> {
  if (file.size < 1 || file.size > MAX_CLOUD_PDF_BYTES) {
    return;
  }
  const pdfBase64 = await fileToBase64(file);
  if (pdfBase64.length < 20 || pdfBase64.length > MAX_CLOUD_PDF_BASE64) {
    return;
  }

  const cleanWs = sanitizeWorkspaceId(workspaceId);
  await ensureWorkspaceDocument(cleanWs, uid);

  const workerDocId = getWorkerDocId(worker.documento, worker.id);
  const cacheKey = `${cleanWs}:${workerDocId}`;
  const cleanDoc = sanitizeDocumentNumber(worker.documento) || '0000';
  const arlPath = `workspaces/${cleanWs}/arlFiles/${workerDocId}`;
  const arlRef = doc(db, 'workspaces', cleanWs, 'arlFiles', workerDocId);

  try {
    let exists = knownArlFileDocIds.has(cacheKey);
    if (!exists) {
      const snap = await getDoc(arlRef);
      exists = snap.exists();
      if (exists) knownArlFileDocIds.add(cacheKey);
    }

    const payload = {
      updatedBy: uid,
      documento: cleanDoc.slice(0, 32),
      fileName: String(fileName || file.name || 'ARL.pdf').slice(0, 200),
      mimeType: 'application/pdf',
      fileSize: Math.max(1, Math.min(MAX_CLOUD_PDF_BYTES, Math.floor(file.size))),
      arlPeriod: sanitizePeriod(period),
      arlVersion: Math.max(1, Math.min(100000, Math.floor(version || 1))),
      pdfBase64,
      updatedAt: serverTimestamp(),
    };

    if (exists) {
      await updateDoc(arlRef, payload);
    } else {
      await setDoc(arlRef, {
        workspaceId: cleanWs,
        workerDocId,
        ...payload,
        createdAt: serverTimestamp(),
      });
      knownArlFileDocIds.add(cacheKey);
    }
  } catch (err) {
    knownArlFileDocIds.delete(cacheKey);
    handleFirestoreError(err, OperationType.WRITE, arlPath);
  }
}

export async function loadArlFileFromCloud(
  workspaceId: string,
  worker: WorkerRecord,
): Promise<{ file: File; fileName: string; period: string; version: number } | null> {
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  const workerDocId = getWorkerDocId(worker.documento, worker.id);
  const arlPath = `workspaces/${cleanWs}/arlFiles/${workerDocId}`;
  const arlRef = doc(db, 'workspaces', cleanWs, 'arlFiles', workerDocId);

  try {
    const snap = await getDoc(arlRef);
    if (!snap.exists()) return null;

    knownArlFileDocIds.add(`${cleanWs}:${workerDocId}`);
    const data = snap.data() as Record<string, unknown>;
    const base64 = String(data.pdfBase64 ?? '');
    if (!base64) return null;

    const fileName = String(data.fileName || worker.pdfFileName || 'certificado_arl.pdf');
    const file = base64ToPdfFile(base64, fileName);

    return {
      file,
      fileName,
      period: String(data.arlPeriod ?? ''),
      version: Number(data.arlVersion ?? 1) || 1,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, arlPath);
  }
}

export async function saveWorkerAndConsultationInCloud(
  workspaceId: string,
  uid: string,
  worker: WorkerRecord,
  consultation: {
    workerName: string;
    documento: string;
    kind: ConsultationKind;
    resultStatus: ConsultationResultStatus;
    fileName: string;
    fileSize: number;
    summary: string;
  },
  arlPdfFile?: File,
): Promise<void> {
  const cleanWs = sanitizeWorkspaceId(workspaceId);
  await ensureWorkspaceDocument(cleanWs, uid);

  const workerDocId = getWorkerDocId(worker.documento, worker.id);
  const cacheKey = `${cleanWs}:${workerDocId}`;
  const workerRef = doc(db, 'workspaces', cleanWs, 'workers', workerDocId);
  const consultationId = sanitizeStrictId(crypto.randomUUID(), `c_${Date.now()}`);
  const consultationRef = doc(db, 'workspaces', cleanWs, 'consultations', consultationId);
  const opPath = `workspaces/${cleanWs}/workers/${workerDocId}`;

  try {
    let workerExists = knownWorkerDocIds.has(cacheKey);
    if (!workerExists) {
      const snap = await getDoc(workerRef);
      workerExists = snap.exists();
      if (workerExists) knownWorkerDocIds.add(cacheKey);
    }

    let arlPdfBase64: string | null = null;
    let arlFileExists = false;
    if (arlPdfFile && arlPdfFile.size >= 1 && arlPdfFile.size <= MAX_CLOUD_PDF_BYTES) {
      const encoded = await fileToBase64(arlPdfFile);
      if (encoded.length >= 20 && encoded.length <= MAX_CLOUD_PDF_BASE64) {
        arlPdfBase64 = encoded;
        arlFileExists = knownArlFileDocIds.has(cacheKey);
        if (!arlFileExists) {
          const arlSnap = await getDoc(doc(db, 'workspaces', cleanWs, 'arlFiles', workerDocId));
          arlFileExists = arlSnap.exists();
          if (arlFileExists) knownArlFileDocIds.add(cacheKey);
        }
      }
    }

    const batch = writeBatch(db);
    const workerFields = buildWorkerWriteFields(cleanWs, uid, worker);

    if (workerExists) {
      const { workspaceId: _ws, ...updatable } = workerFields;
      batch.update(workerRef, {
        ...updatable,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(workerRef, {
        ...workerFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownWorkerDocIds.add(cacheKey);
    }

    const cleanDoc = sanitizeDocumentNumber(consultation.documento || worker.documento) || '0000';
    batch.set(consultationRef, {
      workspaceId: cleanWs,
      createdBy: uid,
      workerDocId,
      workerName:
        String(consultation.workerName || worker.nombre).trim().slice(0, 160) || 'Trabajador',
      documento: cleanDoc.slice(0, 32),
      kind: consultation.kind,
      resultStatus: consultation.resultStatus,
      fileName: String(consultation.fileName ?? '').slice(0, 200),
      fileSize: Math.max(0, Math.min(50000000, Math.floor(Number(consultation.fileSize ?? 0) || 0))),
      summary:
        String(consultation.summary ?? 'Actualización registrada').trim().slice(0, 300) ||
        'Actualización registrada',
      createdAt: serverTimestamp(),
    });

    if (arlPdfFile && arlPdfBase64) {
      const arlRef = doc(db, 'workspaces', cleanWs, 'arlFiles', workerDocId);
      const arlPayload = {
        updatedBy: uid,
        documento: cleanDoc.slice(0, 32),
        fileName: String(worker.pdfFileName || arlPdfFile.name || 'ARL.pdf').slice(0, 200),
        mimeType: 'application/pdf',
        fileSize: Math.max(1, Math.min(MAX_CLOUD_PDF_BYTES, Math.floor(arlPdfFile.size))),
        arlPeriod: sanitizePeriod(worker.arlPeriod),
        arlVersion: Math.max(1, Math.min(100000, Math.floor(worker.arlVersion || 1))),
        pdfBase64: arlPdfBase64,
        updatedAt: serverTimestamp(),
      };
      if (arlFileExists) {
        batch.update(arlRef, arlPayload);
      } else {
        batch.set(arlRef, {
          workspaceId: cleanWs,
          workerDocId,
          ...arlPayload,
          createdAt: serverTimestamp(),
        });
        knownArlFileDocIds.add(cacheKey);
      }
    }

    await batch.commit();
  } catch (err) {
    knownWorkerDocIds.delete(cacheKey);
    knownArlFileDocIds.delete(cacheKey);
    handleFirestoreError(err, OperationType.WRITE, opPath);
  }
}
