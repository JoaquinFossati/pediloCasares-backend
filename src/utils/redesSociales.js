const CAMPOS_REDES = ['instagram', 'facebook', 'whatsapp', 'tiktok', 'web'];

/**
 * Normaliza un objeto de redes sociales (usado en users.redesSociales y
 * comercios.redesSociales). Acepta un objeto o un string JSON.
 * Devuelve un objeto solo con strings recortados, o {} si queda vacío.
 */
const normalizarRedesSociales = (input) => {
  if (input === null || input === undefined) return null;
  let obj = input;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return {};
    }
  }
  if (typeof obj !== 'object' || Array.isArray(obj)) return {};

  const salida = {};
  for (const campo of CAMPOS_REDES) {
    if (obj[campo] === undefined || obj[campo] === null) continue;
    const valor = String(obj[campo]).trim().slice(0, 200);
    if (valor) salida[campo] = valor;
  }
  return salida;
};

module.exports = { CAMPOS_REDES, normalizarRedesSociales };
