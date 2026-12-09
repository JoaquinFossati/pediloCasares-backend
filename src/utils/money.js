/**
 * Cálculos de dinero compartidos por la wallet, los pedidos y los cupones.
 *
 * Están aislados de Sequelize para poder testearlos sin base de datos.
 * Todos los montos se redondean a 2 decimales para evitar errores de punto
 * flotante al acreditar o debitar saldos.
 */

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Comisión de la plataforma sobre el subtotal de un pedido.
 *
 * @param {number|string} subtotal
 * @param {number|string} comisionPorcentaje  (ej: 10 = 10%)
 * @returns {{ comision: number, comercianteShare: number }}
 */
const calcularComision = (subtotal, comisionPorcentaje) => {
  const sub = round2(subtotal || 0);
  const pct = Number(comisionPorcentaje ?? 10);
  const comision = round2(sub * pct / 100);
  const comercianteShare = round2(sub - comision);
  return { comision, comercianteShare };
};

/**
 * Reparto de un pedido con delivery.
 *
 *   comision         = subtotal × pct / 100
 *   comercianteShare = subtotal − comision
 *   deliveryShare    = costoEnvio
 *
 * @returns {{ comision: number, comercianteShare: number, deliveryShare: number }}
 */
const calcularDistribucion = ({ subtotal, costoEnvio, comisionPorcentaje }) => {
  const { comision, comercianteShare } = calcularComision(subtotal, comisionPorcentaje);
  const deliveryShare = round2(costoEnvio || 0);
  return { comision, comercianteShare, deliveryShare };
};

/**
 * Descuento de un cupón sobre un subtotal.
 * - porcentaje: subtotal × valor / 100
 * - fijo: valor, nunca mayor al subtotal
 *
 * @returns {number} descuento redondeado a 2 decimales
 */
const calcularDescuentoCupon = ({ tipo, valor, subtotal }) => {
  const sub = round2(subtotal || 0);
  if (sub <= 0) return 0;

  if (tipo === 'porcentaje') {
    return round2(sub * Number(valor) / 100);
  }

  return round2(Math.min(Number(valor) || 0, sub));
};

module.exports = { round2, calcularComision, calcularDistribucion, calcularDescuentoCupon };
