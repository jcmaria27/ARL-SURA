import type { IncomingMessage, ServerResponse } from 'node:http';
import { ensureMethod, readJsonBody, sendJson } from './_lib/http.mjs';
import { inspectSuraTarget } from './_lib/sura.mjs';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!ensureMethod(req, res, 'POST')) return;

  try {
    const body = await readJsonBody(req);
    const targetKey = typeof body?.targetKey === 'string' ? body.targetKey : 'com_es_afiliado';
    const result = await inspectSuraTarget(targetKey);
    sendJson(res, 200, result);
  } catch (err) {
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 500;
    const message =
      err instanceof Error ? err.message : 'No se pudo completar la inspección de ARL SURA.';
    sendJson(res, status, { error: message });
  }
}
