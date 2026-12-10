// Reglas puras del flujo de carga de saldo con MercadoPago.
// Viven acá (sin base de datos ni red) para poder testearlas aisladas.

const REF_PREFIX = 'recarga:';

const MONTO_MIN = 100;
const MONTO_MAX = 500000;

/** Referencia que viaja a MercadoPago para identificar la recarga. */
const referenciaDeRecarga = (id) => `${REF_PREFIX}${id}`;

/**
 * Distingue si un external_reference de MercadoPago corresponde a una recarga
 * de billetera o a un pedido.
 *
 * @returns {{tipo: 'recarga'|'pedido'|'desconocida', id: string|null}}
 */
const parsearReferencia = (referencia) => {
  const ref = String(referencia ?? '').trim();
  if (!ref) return { tipo: 'desconocida', id: null };

  if (ref.startsWith(REF_PREFIX)) {
    const id = ref.slice(REF_PREFIX.length).trim();
    return id ? { tipo: 'recarga', id } : { tipo: 'desconocida', id: null };
  }

  return { tipo: 'pedido', id: ref };
};

/**
 * Sólo un pago aprobado acredita saldo.
 * Rechazado/pendiente deja la recarga como pendiente: el usuario puede
 * reintentar el pago con la misma preferencia sin perder la carga.
 */
const estadoSegunPago = (status) => (status === 'approved' ? 'aprobada' : 'pendiente');

/**
 * Valida el monto que el usuario pide cargar.
 *
 * @returns {{valido: boolean, monto?: number, error?: string}}
 */
const validarMonto = (montoRaw) => {
  const monto = Number(montoRaw);
  if (!Number.isFinite(monto) || monto <= 0) {
    return { valido: false, error: 'Ingresá un monto válido mayor a $0' };
  }
  if (monto < MONTO_MIN) {
    return { valido: false, error: `El monto mínimo de carga es $${MONTO_MIN}` };
  }
  if (monto > MONTO_MAX) {
    return {
      valido: false,
      error: `El monto máximo por carga es $${MONTO_MAX.toLocaleString('es-AR')}`,
    };
  }
  return { valido: true, monto: Math.round(monto * 100) / 100 };
};

/** Compara el monto de la recarga con el monto realmente cobrado por MP. */
const montoCoincide = (esperado, pagado, tolerancia = 0.01) => {
  const a = Number(esperado);
  const b = Number(pagado);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= tolerancia;
};

/**
 * De los resultados de búsqueda de MercadoPago devuelve el pago aprobado
 * más reciente, o null si no hay ninguno.
 */
const elegirPagoAprobado = (resultados = []) => {
  if (!Array.isArray(resultados)) return null;
  return resultados.find((p) => p && p.status === 'approved') || null;
};

module.exports = {
  REF_PREFIX,
  MONTO_MIN,
  MONTO_MAX,
  referenciaDeRecarga,
  parsearReferencia,
  estadoSegunPago,
  validarMonto,
  montoCoincide,
  elegirPagoAprobado,
};
