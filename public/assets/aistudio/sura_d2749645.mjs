const MAX_HTML_BYTES = 512 * 1024;

// Immutable allowlist of official ARL SURA endpoints (prevents arbitrary URL fetching / SSRF)
const SURA_AFILIADO_URL = 'https://www.arlsura.com/index.php/com-es-afiliado?tmpl=component';
const SURA_ORIGIN = 'https://www.arlsura.com';
const SURA_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const ALLOWED_SURA_TARGETS = {
  com_es_afiliado: {
    label: 'Consulta de Afiliado (URL del script)',
    url: SURA_AFILIADO_URL,
  },
  certificados_inicio: {
    label: 'Portal Principal ARL SURA',
    url: 'https://www.arlsura.com/index.php/afiliados-arl',
  },
};

const SURA_DOC_TYPE_MAP = {
  CC: 'C',
  C: 'C',
  NIT: 'N',
  N: 'N',
  CE: 'E',
  E: 'E',
  TI: 'T',
  T: 'T',
  RC: 'I',
  I: 'I',
  PA: 'P',
  P: 'P',
  CD: 'D',
  D: 'D',
  PEP: 'Z',
  Z: 'Z',
  SC: 'S',
  S: 'S',
  PT: 'X',
  PPT: 'X',
  X: 'X',
};

function isAllowedSuraUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'arlsura.com' ||
      host.endsWith('.arlsura.com') ||
      host === 'sura.com' ||
      host.endsWith('.sura.com') ||
      host === 'sura.com.co' ||
      host.endsWith('.sura.com.co')
    );
  } catch {
    return false;
  }
}

function decodeBasicHtmlEntities(text) {
  return text
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&uuml;/gi, 'ü')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function mergeResponseCookies(jar, headers) {
  const getSetCookie = headers && typeof headers.getSetCookie === 'function' ? headers.getSetCookie : null;
  const rawList = getSetCookie ? getSetCookie.call(headers) : [];
  for (const cookieStr of rawList) {
    const firstPart = cookieStr.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const key = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (key) jar.set(key, val);
    }
  }
}

function serializeCookieJar(jar) {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function getAttr(tagHtml, attrName) {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = tagHtml.match(regex);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

function stripTags(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeCssIdent(value) {
  return value.replace(/[^a-zA-Z0-9_-]/g, '');
}

export async function fetchSuraCertificatePdf(tipoDocRaw, documentoRaw, downloadIfNotAffiliated) {
  const cleanTypeKey = String(tipoDocRaw ?? 'CC').trim().toUpperCase();
  const suraTipoDoc = SURA_DOC_TYPE_MAP[cleanTypeKey] ?? 'C';
  const cleanDoc = String(documentoRaw ?? '').trim().replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

  if (cleanDoc.length < 3 || cleanDoc.length > 20) {
    return {
      status: 'error',
      affiliated: false,
      message: 'El número de documento no tiene una longitud válida para ARL SURA.',
    };
  }

  // Enforce SURA's own client-side validation rules for CC so we give clear feedback
  if (suraTipoDoc === 'C') {
    if (!/^\d+$/.test(cleanDoc)) {
      return {
        status: 'error',
        affiliated: false,
        message: 'La Cédula de Ciudadanía en SURA solo debe contener números.',
      };
    }
    if (cleanDoc.length < 3 || cleanDoc.length > 10 || cleanDoc.length === 9) {
      return {
        status: 'error',
        affiliated: false,
        message: 'Verifica la cantidad de dígitos de la cédula (SURA admite de 3 a 8 o 10 dígitos).',
      };
    }
  }

  const tipoConsulta = suraTipoDoc === 'N' ? 'empresa' : 'persona';

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const jar = new Map();
      const baseHeaders = {
        'User-Agent': SURA_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,*/*;q=0.8',
        'Accept-Language': 'es-CO,es;q=0.9,en;q=0.8',
      };

      // Step 1: Initialize session cookies on official ARL SURA endpoint
      const initRes = await fetch(SURA_AFILIADO_URL, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
        headers: baseHeaders,
      });
      if (initRes.url && !isAllowedSuraUrl(initRes.url)) {
        return {
          status: 'error',
          affiliated: false,
          message: 'ARL SURA redirigió a un dominio no reconocido.',
        };
      }
      mergeResponseCookies(jar, initRes.headers);

      // Step 2: Submit affiliation lookup form (form2)
      const lookupBody = new URLSearchParams({
        tipo_consulta: tipoConsulta,
        tipo_doc: suraTipoDoc,
        numero_doc: cleanDoc,
        tipo: '2',
      });

      const lookupRes = await fetch(SURA_AFILIADO_URL, {
        method: 'POST',
        redirect: 'follow',
        signal: AbortSignal.timeout(18000),
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: SURA_ORIGIN,
          Referer: SURA_AFILIADO_URL,
          Cookie: serializeCookieJar(jar),
        },
        body: lookupBody.toString(),
      });
      if (lookupRes.url && !isAllowedSuraUrl(lookupRes.url)) {
        return {
          status: 'error',
          affiliated: false,
          message: 'ARL SURA redirigió a un dominio no reconocido.',
        };
      }
      mergeResponseCookies(jar, lookupRes.headers);
      const html = await lookupRes.text();

      // Extract frm_cert hidden fields and Joomla CSRF token
      const certFormMatch = html.match(/<form\b[^>]*id=["']frm_cert["'][^>]*>([\s\S]*?)<\/form>/i);

      // Extract SURA SweetAlert status message rendered after form2
      const afterForm2Idx = html.indexOf('</form>');
      const postFormHtml = afterForm2Idx >= 0 ? html.slice(afterForm2Idx) : html;
      const swalTextMatch = postFormHtml.match(/swal\(\{[\s\S]*?text:\s*"([\s\S]*?)"\s*,/i);
      const cleanSwalText = swalTextMatch
        ? decodeBasicHtmlEntities(stripTags(swalTextMatch[1]))
            .replace(/\s+/g, ' ')
            .trim()
        : '';

      if (!certFormMatch) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 700));
          continue;
        }
        return {
          status: 'error',
          affiliated: false,
          message:
            cleanSwalText ||
            'ARL SURA no devolvió el botón de certificado para este documento. Verifica los datos o intenta nuevamente.',
        };
      }

      const certFields = new URLSearchParams();
      const inputMatches = certFormMatch[1].matchAll(/<input\b([^>]*)>/gi);
      let crtType = '';
      for (const m of inputMatches) {
        const attrs = m[1] ?? '';
        const name = getAttr(attrs, 'name');
        const value = getAttr(attrs, 'value');
        if (name) {
          certFields.append(name, value);
          if (name === 'crt_tpe') {
            crtType = value;
          }
        }
      }

      const isAffiliated =
        crtType === '1' ||
        (crtType !== '0' &&
          cleanSwalText.toLowerCase().includes('se encuentra afiliad') &&
          !cleanSwalText.toLowerCase().includes('no se encuentra afiliad'));

      if (!isAffiliated && !downloadIfNotAffiliated) {
        return {
          status: 'no_afiliado',
          affiliated: false,
          message:
            cleanSwalText.slice(0, 180) ||
            `El documento ${cleanTypeKey} ${cleanDoc} no se encuentra afiliado a ARL SURA.`,
        };
      }

      // Step 3: Submit frm_cert to stream the official PDF directly from ARL SURA
      const pdfRes = await fetch(SURA_AFILIADO_URL, {
        method: 'POST',
        redirect: 'follow',
        signal: AbortSignal.timeout(25000),
        headers: {
          ...baseHeaders,
          Accept: 'application/pdf,application/octet-stream,*/*;q=0.8',
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: SURA_ORIGIN,
          Referer: SURA_AFILIADO_URL,
          Cookie: serializeCookieJar(jar),
        },
        body: certFields.toString(),
      });

      const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());
      const pdfHeader = pdfBuffer.subarray(0, 5).toString('utf8');

      if (!pdfRes.ok || pdfBuffer.length < 500 || pdfHeader !== '%PDF-') {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 700));
          continue;
        }
        return {
          status: 'error',
          affiliated: isAffiliated,
          message: 'ARL SURA no entregó un archivo PDF válido en este intento. Intenta de nuevo.',
        };
      }

      const disposition = pdfRes.headers.get('content-disposition') || '';
      const fileNameMatch = disposition.match(/filename="?([^";]+)"?/i);
      const suraFileName = fileNameMatch?.[1]?.trim() || `CertificadoAfiliadoARL_${cleanDoc}.pdf`;

      return {
        status: isAffiliated ? 'afiliado' : 'no_afiliado',
        affiliated: isAffiliated,
        message: isAffiliated
          ? 'Certificado ARL SURA descargado automáticamente.'
          : 'Constancia de No Afiliado descargada desde ARL SURA.',
        suraFileName,
        pdfBase64: pdfBuffer.toString('base64'),
        pdfSize: pdfBuffer.length,
      };
    } catch (error) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      const msg = error instanceof Error ? error.message : 'Error de conexión con ARL SURA';
      return {
        status: 'error',
        affiliated: false,
        message: `Error al consultar ARL SURA: ${msg}`,
      };
    }
  }

  return {
    status: 'error',
    affiliated: false,
    message: 'No se pudo completar la consulta en ARL SURA.',
  };
}

function parseSuraFormControls(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 140) : '';

  const lower = html.toLowerCase();
  const captchaHints = [];
  if (lower.includes('recaptcha') || lower.includes('g-recaptcha')) captchaHints.push('Google reCAPTCHA');
  if (lower.includes('hcaptcha')) captchaHints.push('hCaptcha');
  if (lower.includes('cf-turnstile') || lower.includes('cloudflare')) captchaHints.push('Cloudflare / Turnstile');
  if (lower.includes('captcha')) {
    if (captchaHints.length === 0) captchaHints.push('Verificación CAPTCHA');
  }

  const controls = [];

  // Extract <select> elements and their options
  const selectRegex = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  let match;
  while ((match = selectRegex.exec(html)) !== null && controls.length < 40) {
    const attrs = match[1] ?? '';
    const inner = match[2] ?? '';
    const id = getAttr(attrs, 'id');
    const name = getAttr(attrs, 'name');
    const ariaLabel = getAttr(attrs, 'aria-label') || getAttr(attrs, 'title');
    const options = [];
    const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let optMatch;
    while ((optMatch = optRegex.exec(inner)) !== null && options.length < 15) {
      const val = getAttr(optMatch[1] ?? '', 'value');
      const txt = stripTags(optMatch[2] ?? '').slice(0, 60);
      if (txt || val) {
        options.push({ value: val, text: txt || val });
      }
    }
    const safeId = escapeCssIdent(id);
    const safeName = name.replace(/["'\\]/g, '');
    const suggestedSelector = safeId
      ? `select#${safeId}`
      : safeName
        ? `select[name="${safeName}"]`
        : 'select';

    controls.push({
      tag: 'select',
      id,
      name,
      type: 'select',
      label: ariaLabel || name || id || 'Lista desplegable',
      suggestedSelector,
      options,
    });
  }

  // Extract visible <input> elements
  const inputRegex = /<input\b([^>]*)>/gi;
  while ((match = inputRegex.exec(html)) !== null && controls.length < 60) {
    const attrs = match[1] ?? '';
    const type = (getAttr(attrs, 'type') || 'text').toLowerCase();
    if (type === 'hidden') continue;
    const id = getAttr(attrs, 'id');
    const name = getAttr(attrs, 'name');
    const placeholder = getAttr(attrs, 'placeholder');
    const value = getAttr(attrs, 'value');
    const safeId = escapeCssIdent(id);
    const safeName = name.replace(/["'\\]/g, '');

    let suggestedSelector = `input[type="${type}"]`;
    if (safeId) suggestedSelector = `input#${safeId}`;
    else if (safeName) suggestedSelector = `input[name="${safeName}"]`;

    controls.push({
      tag: 'input',
      id,
      name,
      type,
      label: placeholder || value || name || id || `Campo ${type}`,
      suggestedSelector,
    });
  }

  // Extract <button> elements
  const buttonRegex = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  while ((match = buttonRegex.exec(html)) !== null && controls.length < 75) {
    const attrs = match[1] ?? '';
    const text = stripTags(match[2] ?? '').slice(0, 60);
    const id = getAttr(attrs, 'id');
    const name = getAttr(attrs, 'name');
    const type = getAttr(attrs, 'type') || 'button';
    const safeId = escapeCssIdent(id);
    const safeText = text.replace(/["'\\]/g, '');

    const suggestedSelector = safeId
      ? `button#${safeId}`
      : safeText
        ? `button:has-text("${safeText}")`
        : 'button[type="submit"]';

    controls.push({
      tag: 'button',
      id,
      name,
      type,
      label: text || id || name || 'Botón',
      suggestedSelector,
    });
  }

  // Extract <iframe> elements (SURA often embeds external apps in iframes)
  const iframeRegex = /<iframe\b([^>]*)>/gi;
  while ((match = iframeRegex.exec(html)) !== null && controls.length < 85) {
    const attrs = match[1] ?? '';
    const src = getAttr(attrs, 'src');
    const id = getAttr(attrs, 'id');
    const name = getAttr(attrs, 'name');
    const safeId = escapeCssIdent(id);
    controls.push({
      tag: 'iframe',
      id,
      name,
      type: 'iframe',
      label: name || id || 'Marco incrustado (iframe)',
      suggestedSelector: safeId ? `iframe#${safeId}` : 'iframe',
      src: src.startsWith('http://') || src.startsWith('https://') || src.startsWith('/') ? src : '',
    });
  }

  return {
    title,
    hasCaptcha: captchaHints.length > 0,
    captchaHints,
    controls,
  };
}

export async function inspectSuraTarget(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey : 'com_es_afiliado';
  const target = ALLOWED_SURA_TARGETS[key] ?? ALLOWED_SURA_TARGETS.com_es_afiliado;

  try {
    const response = await fetch(target.url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': SURA_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-CO,es;q=0.9,en;q=0.8',
      },
    });

    const finalUrl = response.url || target.url;
    if (!isAllowedSuraUrl(finalUrl)) {
      return {
        reachable: false,
        httpStatus: response.status,
        targetLabel: target.label,
        requestedUrl: target.url,
        finalUrl: target.url,
        contentType: '',
        title: '',
        hasCaptcha: false,
        captchaHints: [],
        controls: [],
        error: 'El portal redirigió a un dominio fuera de ARL SURA.',
        inspectedAt: new Date().toISOString(),
      };
    }

    const contentType = response.headers.get('content-type') || '';
    const buffer = await response.arrayBuffer();
    const sliced = buffer.byteLength > MAX_HTML_BYTES ? buffer.slice(0, MAX_HTML_BYTES) : buffer;
    const html = new TextDecoder('utf-8').decode(sliced);
    const parsed = parseSuraFormControls(html);

    return {
      reachable: response.ok,
      httpStatus: response.status,
      targetLabel: target.label,
      requestedUrl: target.url,
      finalUrl,
      contentType,
      title: parsed.title,
      hasCaptcha: parsed.hasCaptcha,
      captchaHints: parsed.captchaHints,
      controls: parsed.controls,
      inspectedAt: new Date().toISOString(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error de conexión al consultar ARL SURA';
    return {
      reachable: false,
      httpStatus: 0,
      targetLabel: target.label,
      requestedUrl: target.url,
      finalUrl: target.url,
      contentType: '',
      title: '',
      hasCaptcha: false,
      captchaHints: [],
      controls: [],
      error: message,
      inspectedAt: new Date().toISOString(),
    };
  }
}
