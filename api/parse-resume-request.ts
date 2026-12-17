import type { IncomingMessage, ServerResponse } from 'node:http';
import { processParseResumeRequest } from './_lib/gemini.mjs';
import { ensureMethod, readJsonBody, sendJson } from './_lib/http.mjs';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!ensureMethod(req, res, 'POST')) return;

  try {
    const body = await readJsonBody(req);
    const result = await processParseResumeRequest(body);
    sendJson(res, result.status, result.payload);
  } catch (err) {
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 500;
    const message =
      err instanceof Error ? err.message : 'No se pudo interpretar la solicitud de hojas de vida.';
    sendJson(res, status, { error: message });
  }
}
