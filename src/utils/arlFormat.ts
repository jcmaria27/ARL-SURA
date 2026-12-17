import type { DocumentType, WorkerRecord } from '../types/arl';

export function sanitizeDocumentNumber(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
}

export function normalizeDocType(value: unknown): DocumentType {
  const raw = String(value ?? 'CC')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, '');

  if (raw === 'CE' || raw.includes('EXTRANJ')) return 'CE';
  if (raw === 'TI' || raw.includes('IDENTIDAD')) return 'TI';
  if (raw === 'PT' || raw === 'PPT' || raw === 'PEP' || raw.includes('PERMISO')) return 'PT';
  if (raw === 'PA' || raw === 'PAS' || raw.includes('PASAPORTE')) return 'PA';
  if (raw === 'NIT' || raw === 'N') return 'NIT';
  return 'CC';
}

export function sanitizeFilenameSegment(value: string, maxLength = 64): string {
  const cleaned = String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return cleaned.slice(0, maxLength) || 'SIN_NOMBRE';
}

export function buildExpectedPdfFilename(documento: string, nombre: string): string {
  const doc = sanitizeDocumentNumber(documento) || 'SIN_DOC';
  const name = sanitizeFilenameSegment(nombre, 56);
  return `ARL_${doc}_${name}.pdf`;
}

export function sanitizeHttpUrl(rawUrl: string, fallback: string): string {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function formatShortDate(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('es-CO', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString('es-CO');
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}

export function createSampleRoster(): WorkerRecord[] {
  const now = new Date().toISOString();
  return [
    {
      id: crypto.randomUUID(),
      nombre: 'Camila Andrea Restrepo Gómez',
      tipoDoc: 'CC',
      documento: '1037612485',
      estado: 'pendiente',
      observacion: '',
      lista: 'Planta Principal',
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      nombre: 'Andrés Felipe Montoya Salazar',
      tipoDoc: 'CC',
      documento: '71384920',
      estado: 'pendiente',
      observacion: '',
      lista: 'Planta Principal',
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      nombre: 'Valentina Ospina Cardona',
      tipoDoc: 'CC',
      documento: '1017245903',
      estado: 'pendiente',
      observacion: '',
      lista: 'Planta Norte',
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      nombre: 'Carlos Eduardo Mejía Ríos',
      tipoDoc: 'CE',
      documento: '482910',
      estado: 'pendiente',
      observacion: '',
      lista: 'Contratistas',
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      nombre: 'Laura Sofía Zapata Henao',
      tipoDoc: 'CC',
      documento: '1000439003',
      estado: 'pendiente',
      observacion: '',
      lista: 'Planta Principal',
      updatedAt: now,
    },
  ];
}
