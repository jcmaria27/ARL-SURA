import type { IncomingMessage, ServerResponse } from 'node:http';
import { ensureMethod, readJsonBody, sendJson } from './_lib/http.mjs';
import { fetchSuraCertificatePdf } from './_lib/sura.mjs';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!ensureMethod(req, res, 'POST')) return;

  try {
    const body = await readJsonBody(req);
    const tipoDoc = typeof body?.tipoDoc === 'string' ? body.tipoDoc : 'CC';
    const documento = typeof body?.documento === 'string' ? body.documento : '';
    const downloadIfNotAffiliated = Boolean(body?.downloadIfNotAffiliated);

    if (!documento.trim()) {
      sendJson(res, 400, {
        status: 'error',
        affiliated: false,
        message: 'Debes indicar un número de documento válido.',
      });
      return;
    }

    const result = await fetchSuraCertificatePdf(tipoDoc, documento, downloadIfNotAffiliated);
    sendJson(res, 200, result);
  } catch (err) {
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 500;
    const message =
      err instanceof Error ? err.message : 'Error inesperado al consultar ARL SURA.';
    sendJson(res, status, {
      status: 'error',
      affiliated: false,
      message,
    });
  }
}
