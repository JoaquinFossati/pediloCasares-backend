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
 * La paga el CLIENTE: se suma al total y NO se descuenta del comerciante.
 *
 * @param {number|string} subtotal
 * @param {number|string} comisionPorcentaje  (ej: 2 = 2%)
 * @returns {number} monto de la comisión, redondeado a 2 decimales
 */
const calcularComision = (subtotal, comisionPorcentaje) => {
  const sub = round2(subtotal || 0);
  const pct = Number(comisionPorcentaje ?? 2);
  return round2(sub * pct / 100);
};

/**
 * Reparto de un pedido entregado.
 *
 *   comision         = comisión que pagó el cliente (queda para el admin)
 *   comercianteShare = subtotal completo (el comercio no paga la comisión)
 *   deliveryShare    = costoEnvio
 *
 * @returns {{ comision: number, comercianteShare: number, deliveryShare: number }}
 */
const calcularDistribucion = ({ subtotal, costoEnvio, comision }) => {
  return {
    comision:         round2(comision || 0),
    comercianteShare: round2(subtotal || 0),
    deliveryShare:    round2(costoEnvio || 0),
  };
};

/**
 * Total que paga el cliente:
 *
 *   total = subtotal + envío + comisión − descuento
 *
 * @returns {number} total redondeado a 2 decimales
 */
const calcularTotalPedido = ({ subtotal, costoEnvio, descuento, comision }) => {
  return round2(
    (Number(subtotal) || 0) +
    (Number(costoEnvio) || 0) +
    (Number(comision) || 0) -
    (Number(descuento) || 0)
  );
};

/**
 * Efectivo que el delivery debe rendir al sistema en un pedido en efectivo.
 *
 * El cliente paga el total (pedido + envío + comisión), pero el delivery se
 * queda el envío en mano. Por eso rinde solo `total − envío`.
 *
 * @returns {number} monto a rendir, redondeado a 2 decimales
 */
const calcularEfectivoARendir = ({ total, costoEnvio }) => {
  return round2((Number(total) || 0) - (Number(costoEnvio) || 0));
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

module.exports = {
  round2,
  calcularComision,
  calcularDistribucion,
  calcularTotalPedido,
  calcularEfectivoARendir,
  calcularDescuentoCupon,
};
