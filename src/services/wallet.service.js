const sequelize = require('../config/database');
const { User, MovimientoWallet } = require('../models');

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

    await pedido.update({ pagoAcreditadoAdmin: true }, { transaction: t });

    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error al acreditar pago al admin:', err.message);
    throw err;
  }
};

/**
 * PASO 2 — Distribuye los fondos de un pedido entregado con delivery.
 * Se llama cuando el delivery confirma la entrega con el código.
 *
 * Fórmulas:
 *   comision         = subtotal × (comisionPorcentaje / 100)
 *   comercianteShare = subtotal − comision
 *   deliveryShare    = costoEnvio
 *   adminNeto        = comision
 *
 * Efectivo: delivery cobró el cash físicamente →
 *   1. delivery −total (efectivo_cobrado) + admin +total (pago_recibido)
 *   2. admin −comercianteShare → comerciante
 *   3. admin −deliveryShare   → delivery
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
    const costoEnvio       = parseFloat(pedido.costoEnvio);
    const total            = parseFloat(pedido.total);
    const comisionPct      = parseFloat(pedido.comercio?.comisionPorcentaje ?? 10);
    const comision         = parseFloat((subtotal * comisionPct / 100).toFixed(2));
    const comercianteShare = parseFloat((subtotal - comision).toFixed(2));
    const deliveryShare    = costoEnvio;
    const num              = pedido.numeroPedido;
    const pid              = pedido.id;
    const deliveryId       = pedido.deliveryId;
    const comercianteUserId = pedido.comercio.usuarioId;

    const admin = await getAdmin(t);

    if (pedido.metodoPago === 'efectivo') {
      // Delivery cobró el efectivo físicamente → debe el total al sistema
      await mover(deliveryId, -total,  'efectivo_cobrado', `Efectivo cobrado pedido #${num}`, pid, t);
      // Admin recibe ese total (efectivo entra al sistema)
      await mover(admin.id,  +total,  'pago_recibido',    `Efectivo pedido #${num}`,          pid, t);
    }
    // Para transferencia: admin ya tiene el dinero desde acreditarPagoAdmin (standby)
    // No acreditar de nuevo.

    // Admin distribuye al comerciante
    await mover(admin.id,           -comercianteShare, 'comision', `Pago a comercio pedido #${num}`,  pid, t);
    await mover(comercianteUserId, +comercianteShare, 'venta',    `Venta pedido #${num}`,             pid, t);

    // Admin distribuye al delivery
    await mover(admin.id,   -deliveryShare, 'comision', `Pago delivery pedido #${num}`,  pid, t);
    await mover(deliveryId, +deliveryShare, 'delivery', `Tarifa entrega pedido #${num}`, pid, t);

    await t.commit();
  } catch (err) {
    await t.rollback();
    console.error('[wallet] Error al distribuir pedido:', err.message);
    throw err;
  }
};

/**
 * Retiro + transferencia (PASO 2):
 * Admin ya recibió el total vía acreditarPagoAdmin.
 * Distribuye al comerciante su parte (sin costoEnvio porque no hay delivery).
 */
const distribuirRetiroOnline = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const subtotal         = parseFloat(pedido.subtotal);
    const comisionPct      = parseFloat(pedido.comercio?.comisionPorcentaje ?? 10);
    const comision         = parseFloat((subtotal * comisionPct / 100).toFixed(2));
    const comercianteShare = parseFloat((subtotal - comision).toFixed(2));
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
 * Comerciante cobró en mano directamente al cliente.
 * Solo debe la comisión al admin.
 */
const distribuirRetiroEfectivo = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const subtotal      = parseFloat(pedido.subtotal);
    const comisionPct   = parseFloat(pedido.comercio?.comisionPorcentaje ?? 10);
    const comision      = parseFloat((subtotal * comisionPct / 100).toFixed(2));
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

module.exports = { acreditarPagoAdmin, distribuirPedido, distribuirRetiroOnline, distribuirRetiroEfectivo, mover };
