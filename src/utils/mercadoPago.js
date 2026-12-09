const crypto = require('crypto');

/**
 * Parsea el header x-signature de MercadoPago.
 * Formato esperado: "ts=1700000000,v1=abcdef123456..."
 */
const parseSignatureHeader = (header) => {
  return String(header || '')
    .split(',')
    .reduce((acc, part) => {
      const [key, value] = part.split('=');
      if (key && value) acc[key.trim()] = value.trim();
      return acc;
    }, {});
};

/**
 * Valida la firma HMAC de un webhook de MercadoPago.
 *
 * MercadoPago firma el manifest:
 *   id:<data.id>;request-id:<x-request-id>;ts:<ts>;
 *
 * @returns {boolean|null} true/false si se pudo validar; null si no hay secret configurado.
 */
const validarFirmaMP = ({ xSignature, xRequestId, dataId, secret }) => {
  if (!secret) return null;
  if (!xSignature || !xRequestId || dataId === undefined || dataId === null) return false;

  const { ts, v1 } = parseSignatureHeader(xSignature);
  if (!ts || !v1) return false;

  const manifest = `id:${String(dataId)};request-id:${xRequestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

  try {
    const expectedBuffer = Buffer.from(expected, 'hex');
    const receivedBuffer = Buffer.from(v1, 'hex');
    if (expectedBuffer.length !== receivedBuffer.length) return false;
    return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
  } catch {
    return false;
  }
};

module.exports = { parseSignatureHeader, validarFirmaMP };
