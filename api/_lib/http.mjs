const MAX_JSON_BODY_BYTES = 15 * 1024 * 1024;

export function sendJson(res, statusCode, payload) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export function ensureMethod(req, res, allowedMethod) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== allowedMethod) {
    res.setHeader?.('Allow', allowedMethod);
    sendJson(res, 405, { error: `Método HTTP no permitido. Usa ${allowedMethod}.` });
    return false;
  }
  return true;
}

export async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body;
    }
    if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) return {};
      try {
        return JSON.parse(trimmed);
      } catch {
        const err = new Error('El cuerpo JSON enviado no es válido.');
        err.status = 400;
        throw err;
      }
    }
    if (Buffer.isBuffer(req.body)) {
      const text = req.body.toString('utf8').trim();
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch {
        const err = new Error('El cuerpo JSON enviado no es válido.');
        err.status = 400;
        throw err;
      }
    }
  }

  // Fallback for runtimes where req.body has not been pre-parsed
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      const err = new Error('El archivo o audio enviado supera el límite permitido.');
      err.status = 413;
      throw err;
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('El cuerpo JSON enviado no es válido.');
    err.status = 400;
    throw err;
  }
}
