import type { WorkerRecord } from '../types/arl';
import { postJsonSafe } from './apiClient';
import { buildExpectedPdfFilename, sanitizeDocumentNumber } from './arlFormat';

export interface AutoDownloadProgress {
  running: boolean;
  total: number;
  processed: number;
  downloaded: number;
  notAffiliated: number;
  errors: number;
  currentWorkerName: string;
  currentWorkerDoc: string;
  currentWorkerId: string | null;
  lastMessage: string;
}

export const INITIAL_AUTO_DOWNLOAD_PROGRESS: AutoDownloadProgress = {
  running: false,
  total: 0,
  processed: 0,
  downloaded: 0,
  notAffiliated: 0,
  errors: 0,
  currentWorkerName: '',
  currentWorkerDoc: '',
  currentWorkerId: null,
  lastMessage: '',
};

interface SuraCertificateApiResponse {
  status: 'afiliado' | 'no_afiliado' | 'error';
  affiliated: boolean;
  message: string;
  suraFileName?: string;
  pdfBase64?: string;
  pdfSize?: number;
}

export interface SuraCertificateWorkerResult {
  status: 'afiliado' | 'no_afiliado' | 'error';
  affiliated: boolean;
  message: string;
  expectedName: string;
  file?: File;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function requestSuraCertificateForWorker(
  worker: WorkerRecord,
  options?: { downloadIfNotAffiliated?: boolean },
): Promise<SuraCertificateWorkerResult> {
  const cleanDoc = sanitizeDocumentNumber(worker.documento);
  const expectedName = buildExpectedPdfFilename(cleanDoc, worker.nombre);

  const response = await postJsonSafe<SuraCertificateApiResponse>('/api/sura-certificate', {
    tipoDoc: worker.tipoDoc,
    documento: cleanDoc,
    downloadIfNotAffiliated: Boolean(options?.downloadIfNotAffiliated),
  });

  if (!response.ok || !response.data) {
    return {
      status: 'error',
      affiliated: false,
      message: response.error || `Error del servidor (HTTP ${response.status}).`,
      expectedName,
    };
  }

  const data = response.data;
  let file: File | undefined;

  if (data.pdfBase64) {
    const bytes = base64ToUint8Array(data.pdfBase64);
    file = new File([bytes], expectedName, { type: 'application/pdf' });
  }

  return {
    status: data.status,
    affiliated: Boolean(data.affiliated),
    message: data.message || 'Consulta completada.',
    expectedName,
    file,
  };
}
