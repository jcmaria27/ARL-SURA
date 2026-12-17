import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { processParseResumeRequest, processVoiceZipRequest } from './api/_lib/gemini.mjs';
import { fetchSuraCertificatePdf, inspectSuraTarget } from './api/_lib/sura.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api', express.json({ limit: '15mb' }));

  // Handle malformed JSON or oversized payloads cleanly as JSON
  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err) {
      next();
      return;
    }
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 400;
    const message =
      status === 413
        ? 'El archivo o audio enviado supera el límite máximo permitido (15 MB).'
        : 'El cuerpo JSON enviado no es válido.';
    res.status(status).json({ error: message });
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/inspect-sura', async (req: Request, res: Response) => {
    try {
      const targetKey = typeof req.body?.targetKey === 'string' ? req.body.targetKey : 'com_es_afiliado';
      const result = await inspectSuraTarget(targetKey);
      res.status(200).json(result);
    } catch {
      res.status(502).json({
        reachable: false,
        httpStatus: 0,
        targetLabel: 'ARL SURA',
        requestedUrl: '',
        finalUrl: '',
        contentType: '',
        title: '',
        hasCaptcha: false,
        captchaHints: [],
        controls: [],
        error: 'No se pudo completar la inspección de ARL SURA.',
        inspectedAt: new Date().toISOString(),
      });
    }
  });

  app.post('/api/sura-certificate', async (req: Request, res: Response) => {
    try {
      const tipoDoc = typeof req.body?.tipoDoc === 'string' ? req.body.tipoDoc : 'CC';
      const documento = typeof req.body?.documento === 'string' ? req.body.documento : '';
      const downloadIfNotAffiliated = Boolean(req.body?.downloadIfNotAffiliated);

      if (!documento.trim()) {
        res.status(400).json({
          status: 'error',
          affiliated: false,
          message: 'Debes indicar un número de documento válido.',
        });
        return;
      }

      const result = await fetchSuraCertificatePdf(tipoDoc, documento, downloadIfNotAffiliated);
      res.status(200).json(result);
    } catch {
      res.status(502).json({
        status: 'error',
        affiliated: false,
        message: 'Error inesperado al consultar el certificado en ARL SURA.',
      });
    }
  });

  app.post('/api/parse-resume-request', async (req: Request, res: Response) => {
    try {
      const result = await processParseResumeRequest(req.body ?? {});
      res.status(result.status).json(result.payload);
    } catch {
      res.status(502).json({ error: 'No se pudo interpretar la solicitud de hojas de vida.' });
    }
  });

  app.post('/api/voice-zip-request', async (req: Request, res: Response) => {
    try {
      const result = await processVoiceZipRequest(req.body ?? {});
      res.status(result.status).json(result.payload);
    } catch {
      res.status(502).json({ error: 'No se pudo procesar la solicitud de voz.' });
    }
  });

  // Never serve HTML for unknown /api/* paths
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Ruta de API no encontrada.' });
  });

  if (!IS_PRODUCTION) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gestor ARL SURA server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
