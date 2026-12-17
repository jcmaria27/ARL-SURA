import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import JSZip from 'jszip';
import { auth } from '../firebase';
import type { ResumeCandidate, ResumeRequestPerson, ResumeSearchRow } from '../types/arl';
import {
  sanitizeDocumentNumber,
  sanitizeFilenameSegment,
  triggerBlobDownload,
} from './arlFormat';

export interface DriveFolderItem {
  id: string;
  name: string;
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
let cachedDriveAccessToken: string | null = null;

function normalizeSearchText(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildExpectedResumeFilename(documento: string, nombre: string): string {
  const cleanDoc = sanitizeDocumentNumber(documento) || 'SIN_DOC';
  const cleanName = sanitizeFilenameSegment(nombre, 56);
  return `HV_${cleanDoc}_${cleanName}.pdf`;
}

export function getDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function initGoogleDriveAuth(
  onSignedIn: (user: User, token: string | null) => void,
  onSignedOut: () => void,
): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      onSignedIn(user, cachedDriveAccessToken);
    } else {
      cachedDriveAccessToken = null;
      onSignedOut();
    }
  });
}

export async function signInGoogleDrive(): Promise<{
  user: User;
  accessToken: string | null;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/drive.readonly');
  provider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;
  cachedDriveAccessToken = accessToken;

  if (!accessToken) {
    throw new Error(
      'Google no devolvió el token de lectura de Google Drive. Intenta iniciar sesión nuevamente otorgando permiso de Drive.',
    );
  }

  return { user: result.user, accessToken };
}

export async function signOutGoogleDrive(): Promise<void> {
  cachedDriveAccessToken = null;
  await signOut(auth);
}

export async function listDriveFolders(accessToken: string): Promise<DriveFolderItem[]> {
  const params = new URLSearchParams({
    q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
    fields: 'files(id,name)',
    pageSize: '60',
    orderBy: 'modifiedTime desc',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(`No se pudieron listar carpetas de Google Drive (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return (data.files ?? []).map((f) => ({ id: f.id, name: f.name }));
}

function scoreMatch(
  fileName: string,
  person: ResumeRequestPerson,
): { score: number; reason: string } {
  const cleanFileName = normalizeSearchText(fileName);
  const compactFileName = fileName.replace(/[\s._-]/g, '').toUpperCase();
  const cleanDoc = sanitizeDocumentNumber(person.documento);
  const nameTokens = normalizeSearchText(person.nombre)
    .split(' ')
    .filter((t) => t.length >= 3);

  let score = 0;
  const reasons: string[] = [];

  if (cleanDoc.length >= 4 && compactFileName.includes(cleanDoc)) {
    score += 100;
    reasons.push('Coincidencia por documento');
  }

  let matchedTokens = 0;
  for (const token of nameTokens) {
    if (cleanFileName.includes(token)) {
      matchedTokens += 1;
    }
  }

  if (matchedTokens > 0) {
    score += matchedTokens * 25;
    reasons.push(`${matchedTokens} palabra(s) del nombre`);
  }

  if (/\b(hv|hoja\s*de\s*vida|cv|curriculum|curriculo)\b/i.test(cleanFileName)) {
    score += 15;
    reasons.push('Etiqueta HV/CV');
  }

  return {
    score,
    reason: reasons.length > 0 ? reasons.join(' + ') : 'Coincidencia de texto',
  };
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function searchDriveResumesForPerson(
  accessToken: string,
  person: ResumeRequestPerson,
  folderId?: string,
): Promise<ResumeCandidate[]> {
  const terms: string[] = [];
  const cleanDoc = sanitizeDocumentNumber(person.documento);
  if (cleanDoc.length >= 4) terms.push(cleanDoc);

  const nameTokens = normalizeSearchText(person.nombre)
    .split(' ')
    .filter((t) => t.length >= 3);
  if (nameTokens.length >= 2) {
    terms.push(`${nameTokens[0]} ${nameTokens[nameTokens.length - 1]}`);
  } else if (nameTokens.length === 1) {
    terms.push(nameTokens[0]);
  }
  for (const t of person.terminosBusqueda ?? []) {
    if (t.trim().length >= 3) terms.push(t.trim());
  }

  const uniqueTerms = Array.from(new Set(terms)).slice(0, 4);
  if (uniqueTerms.length === 0) return [];

  const textClauses = uniqueTerms
    .map((t) => {
      const escaped = escapeDriveQueryValue(t);
      return `(name contains '${escaped}' or fullText contains '${escaped}')`;
    })
    .join(' or ');

  const mimeClause =
    "(mimeType = 'application/pdf' or mimeType = 'application/vnd.google-apps.document')";
  const folderClause = folderId ? ` and '${escapeDriveQueryValue(folderId)}' in parents` : '';

  const q = `trashed = false and ${mimeClause}${folderClause} and (${textClauses})`;

  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,mimeType,size,webViewLink)',
    pageSize: '15',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    if (res.status === 401) {
      cachedDriveAccessToken = null;
      throw new Error('Tu sesión de Google Drive expiró. Vuelve a conectar Google Drive.');
    }
    throw new Error(`Error al buscar en Google Drive (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      webViewLink?: string;
    }>;
  };

  return (data.files ?? [])
    .map((f): ResumeCandidate => {
      const scored = scoreMatch(f.name, person);
      return {
        id: `drive:${f.id}`,
        source: 'drive',
        fileName: f.name,
        mimeType: f.mimeType,
        size: f.size ? Number(f.size) : undefined,
        webViewLink: f.webViewLink,
        driveFileId: f.id,
        matchScore: Math.max(scored.score, 20),
        matchReason: scored.score > 0 ? scored.reason : 'Coincidencia en contenido (Drive)',
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore);
}

export function searchLocalResumesForPerson(
  files: File[],
  person: ResumeRequestPerson,
): ResumeCandidate[] {
  const candidates: ResumeCandidate[] = [];

  for (const file of files) {
    const scored = scoreMatch(file.name, person);
    const minScore = sanitizeDocumentNumber(person.documento).length >= 4 ? 25 : 25;
    if (scored.score >= minScore) {
      candidates.push({
        id: `local:${file.name}:${file.size}:${file.lastModified}`,
        source: 'local',
        fileName: file.name,
        mimeType: file.type || 'application/pdf',
        size: file.size,
        localFile: file,
        matchScore: scored.score,
        matchReason: scored.reason,
      });
    }
  }

  return candidates.sort((a, b) => b.matchScore - a.matchScore);
}

export async function downloadResumeCandidateBlob(
  candidate: ResumeCandidate,
  accessToken: string | null,
): Promise<Blob> {
  if (candidate.source === 'local') {
    if (!candidate.localFile) {
      throw new Error('El archivo local ya no está disponible en esta sesión. Vuelve a seleccionar la carpeta.');
    }
    return candidate.localFile;
  }

  if (!accessToken || !candidate.driveFileId) {
    throw new Error('Conecta Google Drive para descargar este archivo.');
  }

  const isGoogleDoc = candidate.mimeType === 'application/vnd.google-apps.document';
  const url = isGoogleDoc
    ? `${DRIVE_API_BASE}/files/${encodeURIComponent(candidate.driveFileId)}/export?mimeType=application/pdf`
    : `${DRIVE_API_BASE}/files/${encodeURIComponent(candidate.driveFileId)}?alt=media&supportsAllDrives=true`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(`No se pudo descargar desde Google Drive (HTTP ${res.status}).`);
  }

  return res.blob();
}

export async function downloadAllMatchedResumesZip(
  rows: ResumeSearchRow[],
  accessToken: string | null,
  renameOnDownload: boolean,
): Promise<{ downloaded: number; failed: string[] }> {
  const zip = new JSZip();
  let downloaded = 0;
  const failed: string[] = [];

  for (const row of rows) {
    if (row.status !== 'found' || !row.selectedCandidateId) continue;
    const candidate = row.candidates.find((c) => c.id === row.selectedCandidateId);
    if (!candidate) continue;

    try {
      const blob = await downloadResumeCandidateBlob(candidate, accessToken);
      const targetName = renameOnDownload
        ? buildExpectedResumeFilename(row.person.documento, row.person.nombre)
        : candidate.fileName.toLowerCase().endsWith('.pdf')
          ? candidate.fileName
          : `${candidate.fileName}.pdf`;
      zip.file(targetName, blob);
      downloaded += 1;
    } catch {
      failed.push(row.person.nombre);
    }
  }

  if (downloaded > 0) {
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    triggerBlobDownload(zipBlob, 'Hojas_de_Vida_Solicitadas.zip');
  }

  return { downloaded, failed };
}
