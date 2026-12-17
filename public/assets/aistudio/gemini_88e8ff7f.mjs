import { GoogleGenAI, Type } from '@google/genai';

const MAX_PROMPT_LENGTH = 12000;

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'La clave GEMINI_API_KEY no está configurada en las variables de entorno del servidor.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatGeminiError(error, fallback) {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return 'El servicio de IA está con alta demanda temporal en este momento. Intenta nuevamente en unos segundos.';
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return 'Se alcanzó el límite temporal de solicitudes de IA. Espera un momento e intenta de nuevo.';
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return 'Verifica la variable GEMINI_API_KEY en el servidor.';
  }
  return raw && !raw.startsWith('{') ? raw : fallback;
}

async function generateWithRetry(runner, models) {
  let lastError;
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await runner(model);
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err ?? '');
        const isTransient =
          msg.includes('503') ||
          msg.includes('429') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('high demand') ||
          msg.includes('fetch failed');
        if (!isTransient) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

export async function processVoiceZipRequest(body) {
  const audioBase64 = typeof body?.audioBase64 === 'string' ? body.audioBase64.trim() : '';
  const rawMime = typeof body?.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'audio/webm';
  const textInput = typeof body?.text === 'string' ? body.text.trim() : '';
  const currentPeriod =
    typeof body?.currentPeriod === 'string' && /^\d{4}-\d{2}$/.test(body.currentPeriod)
      ? body.currentPeriod
      : new Date().toISOString().slice(0, 7);

  const allowedAudioMimes = new Set([
    'audio/webm',
    'audio/mp4',
    'audio/ogg',
    'audio/wav',
    'audio/mpeg',
    'audio/mp3',
    'audio/aac',
  ]);
  const cleanMime = rawMime.split(';')[0]?.trim() || 'audio/webm';
  const safeMime = allowedAudioMimes.has(cleanMime) ? cleanMime : 'audio/webm';

  const rosterItems = Array.isArray(body?.roster)
    ? body.roster
        .slice(0, 250)
        .filter((item) => Boolean(item) && typeof item === 'object')
        .map((item) => ({
          id: String(item.id ?? '').slice(0, 80),
          nombre: String(item.nombre ?? '').slice(0, 120),
          tipoDoc: String(item.tipoDoc ?? 'CC').slice(0, 10),
          documento: String(item.documento ?? '').slice(0, 32),
          hasArlPdf: Boolean(item.hasArlPdf),
          arlPeriod: String(item.arlPeriod ?? '').slice(0, 16),
          hasHvPdf: Boolean(item.hasHvPdf),
        }))
        .filter((item) => item.id.length > 0)
    : [];

  if (!audioBase64 && !textInput) {
    return {
      status: 400,
      payload: { error: 'Graba un comando de voz o escribe qué certificados deseas agrupar.' },
    };
  }

  if (audioBase64.length > 14 * 1024 * 1024) {
    return {
      status: 400,
      payload: { error: 'El audio es demasiado largo. Intenta una grabación de menos de 45 segundos.' },
    };
  }

  try {
    const ai = getGeminiClient();
    let transcript = textInput;

    if (audioBase64) {
      const transcribeResp = await generateWithRetry(
        (model) =>
          ai.models.generateContent({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: safeMime,
                    data: audioBase64,
                  },
                },
                {
                  text: 'Transcribe con exactitud este audio en español. Conserva nombres propios, apellidos y números de cédula tal como se dicen.',
                },
              ],
            },
          }),
        ['gemini-3.5-transcribe', 'gemini-3.5-flash-lite'],
      );
      transcript = (transcribeResp.text ?? '').trim();
    }

    if (!transcript) {
      return {
        status: 422,
        payload: {
          error: 'No se escuchó voz clara en la grabación. Intenta hablar más cerca del micrófono.',
        },
      };
    }

    const rosterLines = rosterItems
      .map(
        (w) =>
          `ID="${w.id}" | Nombre="${w.nombre}" | Doc=${w.tipoDoc} ${w.documento} | ARL_PDF=${w.hasArlPdf ? 'SI' : 'NO'} (mes=${w.arlPeriod || 'ninguno'}) | HV_PDF=${w.hasHvPdf ? 'SI' : 'NO'}`,
      )
      .join('\n');

    const matchResp = await generateWithRetry(
      (model) =>
        ai.models.generateContent({
          model,
          contents: `Mes actual: ${currentPeriod}\nSolicitud del usuario: "${transcript}"\n\nListado de personal disponible:\n${rosterLines || '(listado vacío)'}`,
          config: {
            systemInstruction:
              'Eres un asistente de gestión documental ARL en Colombia. Analiza la solicitud hablada del usuario ' +
              'y selecciona los IDs exactos del listado de personal que el usuario quiere agrupar en un archivo ZIP. ' +
              'Reglas:\n' +
              '- Si pide "todas", "todo el personal", "todos los certificados" o "todos los vigentes": devuelve todos los IDs que correspondan (si dice "vigentes" o "de este mes", filtra por mes igual al mes actual y ARL_PDF=SI).\n' +
              '- Si pide una sola persona o varias por nombre, apellido o número de cédula (aunque haya pequeñas diferencias fonéticas o sin tildes), devuelve únicamente sus IDs exactos.\n' +
              '- En documentScope elige "arl" (si pide ARL o certificados), "hv" (si pide solo hojas de vida), o "both" (si pide ambos: ARL y hojas de vida).\n' +
              '- Nunca inventes IDs que no existan en el listado proporcionado.\n' +
              '- En suggestedZipName sugiere un nombre limpio sin tildes ni espacios (ej. ARL_Seleccion_2026-12.zip).',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                selectionMode: {
                  type: Type.STRING,
                  description: 'Uno de: one, some, all',
                },
                documentScope: {
                  type: Type.STRING,
                  description: 'Uno de: arl, hv, both',
                },
                matchedWorkerIds: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Lista exacta de IDs seleccionados del listado.',
                },
                suggestedZipName: {
                  type: Type.STRING,
                  description: 'Nombre sugerido para el archivo ZIP resultante.',
                },
                explanation: {
                  type: Type.STRING,
                  description: 'Confirmación breve en español de qué personas y documentos se seleccionaron.',
                },
              },
              required: [
                'selectionMode',
                'documentScope',
                'matchedWorkerIds',
                'suggestedZipName',
                'explanation',
              ],
            },
          },
        }),
      ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    );

    const parsed = JSON.parse((matchResp.text ?? '{}').trim());
    const validIdSet = new Set(rosterItems.map((w) => w.id));
    const matchedWorkerIds = Array.isArray(parsed.matchedWorkerIds)
      ? Array.from(new Set(parsed.matchedWorkerIds.filter((id) => validIdSet.has(String(id)))))
      : [];

    const safeZip = String(parsed.suggestedZipName || `Paquete_ARL_${currentPeriod}.zip`)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 72);

    const documentScope =
      parsed.documentScope === 'hv' || parsed.documentScope === 'both'
        ? parsed.documentScope
        : 'arl';

    const selectionMode =
      parsed.selectionMode === 'one' || parsed.selectionMode === 'all'
        ? parsed.selectionMode
        : matchedWorkerIds.length === 1
          ? 'one'
          : matchedWorkerIds.length === rosterItems.length && rosterItems.length > 0
            ? 'all'
            : 'some';

    return {
      status: 200,
      payload: {
        transcript,
        selectionMode,
        documentScope,
        matchedWorkerIds,
        suggestedZipName: safeZip.toLowerCase().endsWith('.zip') ? safeZip : `${safeZip}.zip`,
        explanation:
          parsed.explanation ||
          `Se seleccionaron ${matchedWorkerIds.length} trabajador(es) según tu solicitud.`,
      },
    };
  } catch (error) {
    return {
      status: 502,
      payload: {
        error: formatGeminiError(error, 'No se pudo procesar la solicitud de voz con Gemini.'),
      },
    };
  }
}

export async function processParseResumeRequest(body) {
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  const rosterContext = Array.isArray(body?.roster)
    ? body.roster
        .slice(0, 120)
        .filter((item) => Boolean(item) && typeof item === 'object')
        .map((item) => ({
          nombre: String(item.nombre ?? '').slice(0, 120),
          tipoDoc: String(item.tipoDoc ?? 'CC').slice(0, 10),
          documento: String(item.documento ?? '').slice(0, 32),
        }))
    : [];

  if (!prompt) {
    return {
      status: 400,
      payload: { error: 'Escribe o pega el listado de personas o cédulas a buscar.' },
    };
  }

  if (prompt.length > MAX_PROMPT_LENGTH) {
    return {
      status: 400,
      payload: {
        error: 'El texto ingresado es demasiado largo. Divide la solicitud en lotes más cortos.',
      },
    };
  }

  try {
    const ai = getGeminiClient();
    const contextText =
      rosterContext.length > 0
        ? `\n\nListado ARL cargado actualmente en la app (útil solo si el usuario hace referencia a estas personas):\n${rosterContext
            .map((w) => `- ${w.nombre} | ${w.tipoDoc} ${w.documento}`)
            .join('\n')}`
        : '';

    const response = await generateWithRetry(
      (model) =>
        ai.models.generateContent({
          model,
          contents: `Solicitud del usuario:\n${prompt}${contextText}`,
          config: {
            systemInstruction:
              'Eres un extractor estructurado de listados de personal para recursos humanos en Colombia. ' +
              'Analiza la solicitud del usuario y extrae cada persona cuya hoja de vida se debe buscar. ' +
              'Limpia los números de cédula quitando puntos, comas y espacios. ' +
              'Si el usuario solo dio cédulas sin nombre, deja nombre vacío y pon la cédula en documento. ' +
              'Si el usuario solo dio nombres sin cédula, deja documento vacío (o complétalo únicamente si coincide con exactitud con una persona del listado ARL adjunto). ' +
              'No inventes personas ni cédulas que no estén en la solicitud o en el listado ARL referido. ' +
              'En terminosBusqueda incluye 2 a 4 términos clave cortos (apellidos o número de documento) útiles para buscar el archivo PDF.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: {
                  type: Type.STRING,
                  description: 'Resumen breve en español de la solicitud interpretada.',
                },
                people: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      nombre: {
                        type: Type.STRING,
                        description: 'Nombre completo de la persona si está disponible.',
                      },
                      tipoDoc: {
                        type: Type.STRING,
                        description: 'Tipo de documento (CC, CE, TI, PT, PA, NIT). Por defecto CC.',
                      },
                      documento: {
                        type: Type.STRING,
                        description: 'Número de identificación sin puntos ni espacios.',
                      },
                      terminosBusqueda: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: 'Palabras clave útiles para buscar su hoja de vida en PDF.',
                      },
                    },
                    required: ['nombre', 'tipoDoc', 'documento', 'terminosBusqueda'],
                  },
                },
              },
              required: ['summary', 'people'],
            },
          },
        }),
      ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    );

    const rawJson = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawJson);

    const people = Array.isArray(parsed.people)
      ? parsed.people
          .map((p) => ({
            nombre: String(p.nombre ?? '').trim(),
            tipoDoc: String(p.tipoDoc ?? 'CC').trim().toUpperCase() || 'CC',
            documento: String(p.documento ?? '')
              .trim()
              .replace(/[\s.,-]/g, '')
              .toUpperCase(),
            terminosBusqueda: Array.isArray(p.terminosBusqueda)
              ? p.terminosBusqueda.map((t) => String(t).trim()).filter(Boolean)
              : [],
          }))
          .filter((p) => p.nombre.length > 0 || p.documento.length > 0)
      : [];

    return {
      status: 200,
      payload: {
        summary:
          parsed.summary ||
          `Se identificaron ${people.length} persona(s) para buscar sus hojas de vida.`,
        people,
      },
    };
  } catch (error) {
    return {
      status: 502,
      payload: {
        error: formatGeminiError(error, 'Error al interpretar el listado de personas con Gemini.'),
      },
    };
  }
}
