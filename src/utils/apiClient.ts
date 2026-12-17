export interface ApiJsonResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

export async function postJsonSafe<T>(
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ApiJsonResult<T>> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });

    const rawText = await response.text();
    const trimmed = rawText.trim();

    let parsed: unknown = null;
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        const looksHtml = /^<!doctype\s+html|^<html/i.test(trimmed);
        return {
          ok: false,
          status: response.status,
          error: looksHtml
            ? `El endpoint ${url} devolvió HTML en lugar de JSON (HTTP ${response.status}). Verifica que el servidor API esté activo.`
            : `Respuesta no válida del servidor (HTTP ${response.status}).`,
        };
      }
    }

    if (!response.ok) {
      const errObj = parsed as { error?: string; message?: string } | null;
      return {
        ok: false,
        status: response.status,
        error:
          errObj?.error ||
          errObj?.message ||
          `Error del servidor (HTTP ${response.status}).`,
      };
    }

    return {
      ok: true,
      status: response.status,
      data: parsed as T,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'No se pudo conectar con el servidor.';
    return {
      ok: false,
      status: 0,
      error: message,
    };
  }
}
