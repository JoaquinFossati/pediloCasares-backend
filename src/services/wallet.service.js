const sequelize = require('../config/database');
const { User, MovimientoWallet } = require('../models');
const { calcularDistribucion, calcularComision, calcularEfectivoARendir, round2 } = require('../utils/money');
const { resolverComisionPorcentaje } = require('./configuracion.service');

/**
 * Registra un movimiento en la wallet de un usuario.
 * Actualiza el saldo atómicamente y guarda el historial.
 */
const mover = async (usuarioId, monto, concepto, descripcion, pedidoId = null, t) => {
  const usuario = await User.findByPk(usuarioId, {
    attributes: ['id', 'saldo'],
    lock: t.LOCK.UPDATE,
    transaction: t,
  });
  if (!usuario) throw new Error(`Usuario ${usuarioId} no encontrado`);

  const saldoAnterior = parseFloat(usuario.saldo);
  const saldoNuevo    = parseFloat((saldoAnterior + monto).toFixed(2));

  await usuario.update({ saldo: saldoNuevo }, { transaction: t });

  await MovimientoWallet.create({
    usuarioId,
    pedidoId,
    tipo:        monto >= 0 ? 'credito' : 'debito',
    concepto,
    monto:       Math.abs(monto),
    descripcion,
    saldoAnterior,
    saldoNuevo,
  }, { transaction: t });

  return saldoNuevo;
};

// ── Helper para obtener el admin principal ────────────────────────────────────
const getAdmin = async (t) => {
  const admin = await User.findOne({
    where: { rol: 'admin' },
    order: [['createdAt', 'ASC']],
    attributes: ['id'],
    transaction: t,
  });
  if (!admin) throw new Error('No hay admin configurado');
  return admin;
};

// ── Comisión del pedido ──────────────────────────────────────────────────────
// Pedidos nuevos guardan la comisión cobrada al cliente en `pedido.comision`.
// Pedidos viejos (columna NULL) mantienen el cálculo histórico, donde la
// comisión se descontaba de la parte del comerciante.
const comisionDelPedido = async (pedido, subtotal) => {
  if (pedido.comision !== null && pedido.comision !== undefined) {
    return { comision: round2(pedido.comision), legado: false };
  }
  const pct = await resolverComisionPorcentaje(pedido.comercio);
  return { comision: calcularComision(subtotal, pct), legado: true };
};

/**
 * PASO 1 — Acredita el total del pedido en la wallet del admin.
 * Se llama cuando el pago online es confirmado (MP webhook / confirmarManual).
 * El dinero queda en "standby" en el admin hasta que el pedido sea entregado.
 *
 * Idempotente: si pagoAcreditadoAdmin ya es true no hace nada.
 */
const acreditarPagoAdmin = async (pedido) => {
  // Idempotencia: no acreditar dos veces
  if (pedido.pagoAcreditadoAdmin) return;

  const t = await sequelize.transaction();
  try {
    const admin = await getAdmin(t);

    await mover(
      admin.id,
      +parseFloat(pedido.total),
      'pago_recibido',
      `Pago recibido pedido #${pedido.numeroPedido}`,
      pedido.id,
      t
    );

    await pedido.update({
      pagoAcreditadoAdmin: true,
      montoPagado: parseFloat(pedido.total) || 0,
      montoInformado: parseFloat(pedido.total) || 0,
    }, { transaction: t });

    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error al acreditar pago al admin:', err.message);
    throw err;
  }
};

/**
 * Acredita al admin un pago adicional (diferencia por edición de pedido).
 * El saldo queda en standby hasta que el pedido se entregue.
 */
const acreditarPagoAdicionalAdmin = async (pedido, monto) => {
  if (!monto || monto <= 0) return;
  const t = await sequelize.transaction();
  try {
    const admin = await getAdmin(t);
    await mover(
      admin.id,
      +round2(monto),
      'pago_recibido',
      `Pago adicional pedido #${pedido.numeroPedido}`,
      pedido.id,
      t
    );
    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error al acreditar pago adicional al admin:', err.message);
    throw err;
  }
};

/**
 * PASO 2 — Distribuye los fondos de un pedido entregado con delivery.
 * Se llama cuando el delivery confirma la entrega con el código.
 *
 * Reparto actual (el cliente pagó subtotal + envío + comisión):
 *   comercianteShare = subtotal completo
 *   deliveryShare    = costoEnvio
 *   adminNeto        = comisión (incluida en el total que pagó el cliente)
 *
 * Pedidos viejos (comision NULL) mantienen el reparto histórico:
 *   comercianteShare = subtotal − comisión calculada
 *
 * Efectivo: el delivery cobró el total en mano y se queda el envío.
 *   Debe rendir solo pedido + comisión (total − envío):
 *   1. delivery −(total − envío) (efectivo_cobrado) + admin +(total − envío)
 *   2. admin −comercianteShare → comerciante
 *   (el envío NO se acredita online: ya lo cobró en efectivo)
 *
 * Transferencia: admin ya recibió el total vía acreditarPagoAdmin →
 *   1. admin −comercianteShare → comerciante
 *   2. admin −deliveryShare   → delivery
 *   (sin acreditar al admin de nuevo)
 */
const distribuirPedido = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const subtotal         = parseFloat(pedido.subtotal);
    const total            = parseFloat(pedido.total);
    const costoEnvio       = parseFloat(pedido.costoEnvio) || 0;
    const { comision, legado } = await comisionDelPedido(pedido, subtotal);
    const { comercianteShare, deliveryShare } = legado
      ? { comercianteShare: round2(subtotal - comision), deliveryShare: round2(costoEnvio) }
      : calcularDistribucion({ subtotal, costoEnvio, comision });
    const num              = pedido.numeroPedido;
    const pid              = pedido.id;
    const deliveryId       = pedido.deliveryId;
    const comercianteUserId = pedido.comercio.usuarioId;

    const admin = await getAdmin(t);

    if (pedido.metodoPago === 'efectivo') {
      // El delivery cobró el total en efectivo y se queda el envío.
      // Solo rinde al sistema el pedido + la comisión.
      const efectivoARendir = calcularEfectivoARendir({ total, costoEnvio });
      await mover(deliveryId, -efectivoARendir, 'efectivo_cobrado', `Efectivo cobrado pedido #${num}`, pid, t);
      await mover(admin.id,  +efectivoARendir, 'pago_recibido',    `Efectivo pedido #${num}`,          pid, t);
    }
    // Para transferencia: admin ya tiene el dinero desde acreditarPagoAdmin (standby)
    // No acreditar de nuevo.

    // Admin distribuye al comerciante
    await mover(admin.id,           -comercianteShare, 'comision', `Pago a comercio pedido #${num}`,  pid, t);
    await mover(comercianteUserId, +comercianteShare, 'venta',    `Venta pedido #${num}`,             pid, t);

    // Admin distribuye al delivery solo si el envío no se cobró en efectivo.
    // En efectivo ya lo tiene en mano: acreditarlo sería pagarlo dos veces.
    if (pedido.metodoPago !== 'efectivo') {
      await mover(admin.id,   -deliveryShare, 'comision', `Pago delivery pedido #${num}`,  pid, t);
      await mover(deliveryId, +deliveryShare, 'delivery', `Tarifa entrega pedido #${num}`, pid, t);
    }

    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error al distribuir pedido:', err.message);
    throw err;
  }
};

/**
 * Retiro + transferencia (PASO 2):
 * Admin ya recibió el total vía acreditarPagoAdmin (incluye la comisión).
 * Distribuye al comerciante el subtotal completo (sin costoEnvio porque no
 * hay delivery). La comisión queda para el admin.
 */
const distribuirRetiroOnline = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const subtotal         = parseFloat(pedido.subtotal);
    const { comision, legado } = await comisionDelPedido(pedido, subtotal);
    const comercianteShare = legado ? round2(subtotal - comision) : round2(subtotal);
    const num              = pedido.numeroPedido;
    const pid              = pedido.id;
    const comercianteUserId = pedido.comercio.usuarioId;

    const admin = await getAdmin(t);

    // Admin ya tiene el total (standby), solo distribuye al comerciante
    await mover(admin.id,           -comercianteShare, 'comision', `Pago a comercio pedido #${num}`, pid, t);
    await mover(comercianteUserId, +comercianteShare, 'venta',    `Venta pedido #${num}`,            pid, t);

    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error en distribución retiro online:', err.message);
    throw err;
  }
};

/**
 * Retiro + efectivo:
 * El comerciante cobró en mano el total (que ya incluye la comisión).
 * Solo debe transferirle la comisión al admin; se queda con el subtotal.
 */
const distribuirRetiroEfectivo = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const subtotal      = parseFloat(pedido.subtotal);
    const { comision }  = await comisionDelPedido(pedido, subtotal);
    const num           = pedido.numeroPedido;
    const pid           = pedido.id;
    const comercianteUserId = pedido.comercio.usuarioId;

    const admin = await getAdmin(t);

    await mover(comercianteUserId, -comision, 'comision',      `Comisión retiro efectivo pedido #${num}`, pid, t);
    await mover(admin.id,         +comision, 'pago_recibido', `Comisión retiro efectivo pedido #${num}`, pid, t);

    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error en distribución retiro efectivo:', err.message);
    throw err;
  }
};

module.exports = { acreditarPagoAdmin, acreditarPagoAdicionalAdmin, distribuirPedido, distribuirRetiroOnline, distribuirRetiroEfectivo, mover };
