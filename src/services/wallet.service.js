const sequelize = require('../config/database');
const { User, Pedido, Comercio, MovimientoWallet } = require('../models');
const { calcularDistribucion, calcularComision, calcularEfectivoARendir, round2 } = require('../utils/money');
const { resolverComisionPorcentaje } = require('./configuracion.service');

/**
 * Registra un movimiento en la wallet de un usuario.
 * Actualiza el saldo atómicamente y guarda el historial.
 */
const mover = async (usuarioId, monto, concepto, descripcion, pedidoId = null, t) => {
  if (!t) throw new Error('mover requiere una transacción');
  const montoR = round2(monto);
  if (!Number.isFinite(montoR)) throw new Error('Monto inválido');

  const usuario = await User.findByPk(usuarioId, {
    attributes: ['id', 'saldo'],
    lock: t.LOCK.UPDATE,
    transaction: t,
  });
  if (!usuario) throw new Error(`Usuario ${usuarioId} no encontrado`);

  const saldoAnterior = round2(usuario.saldo);
  const saldoNuevo    = round2(saldoAnterior + montoR);

  await usuario.update({ saldo: saldoNuevo }, { transaction: t });

  await MovimientoWallet.create({
    usuarioId,
    pedidoId,
    tipo:        montoR >= 0 ? 'credito' : 'debito',
    concepto,
    monto:       Math.abs(montoR),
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
const comisionDelPedido = async (pedido, subtotal, comercio) => {
  if (pedido.comision !== null && pedido.comision !== undefined) {
    return { comision: round2(pedido.comision), legado: false };
  }
  const pct = await resolverComisionPorcentaje(comercio);
  return { comision: calcularComision(subtotal, pct), legado: true };
};

// Bloquea el pedido y devuelve también su comercio. No usamos include con
// lock porque Postgres no permite FOR UPDATE sobre el lado nullable del JOIN.
const pedidoConComercio = async (pedidoId, t) => {
  const pedido = await Pedido.findByPk(pedidoId, {
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  if (!pedido) throw new Error('Pedido no encontrado');
  const comercio = await Comercio.findByPk(pedido.comercioId, {
    attributes: ['id', 'usuarioId', 'comisionPorcentaje'],
    transaction: t,
  });
  if (!comercio) throw new Error('Comercio del pedido no encontrado');
  return { pedido, comercio };
};

const errorYaDistribuido = () => {
  const err = new Error('Este pedido ya fue distribuido');
  err.code = 'PEDIDO_YA_DISTRIBUIDO';
  return err;
};

/**
 * PASO 1 — Acredita el pago del pedido en la wallet del admin.
 * Se llama cuando el pago online/transferencia es confirmado.
 * El dinero queda en "standby" en el admin hasta que el pedido sea entregado.
 *
 * Idempotente: bloquea el pedido y si pagoAcreditadoAdmin ya es true no hace nada.
 *
 * @param {object} pedido
 * @param {number|null} montoRecibido monto realmente recibido (por defecto total o
 *   el monto informado si es mayor, p.ej. pedido editado a la baja con devolución).
 * @param {object|null} tExistente transacción del llamador (si existe, no se commitea acá).
 */
const acreditarPagoAdmin = async (pedido, montoRecibido = null, tExistente = null) => {
  const t = tExistente || await sequelize.transaction();
  try {
    const locked = await Pedido.findByPk(pedido.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!locked) throw new Error('Pedido no encontrado');

    if (locked.pagoAcreditadoAdmin) {
      if (!tExistente) await t.commit();
      return false;
    }

    const total = parseFloat(locked.total) || 0;
    const informado = parseFloat(locked.montoInformado) || 0;
    const monto = round2(
      montoRecibido !== null && montoRecibido !== undefined
        ? montoRecibido
        : Math.max(total, informado)
    );
    if (!Number.isFinite(monto) || monto < 0) throw new Error('Monto de pago inválido');

    if (monto > 0) {
      const admin = await getAdmin(t);
      await mover(
        admin.id,
        monto,
        'pago_recibido',
        `Pago recibido pedido #${locked.numeroPedido}`,
        locked.id,
        t
      );
    }

    await locked.update({
      pagoAcreditadoAdmin: true,
      montoPagado: monto,
      montoInformado: monto,
    }, { transaction: t });

    if (!tExistente) await t.commit();
    return true;
  } catch (err) {
    if (!tExistente && !t.finished) await t.rollback();
    console.error('[wallet] Error al acreditar pago al admin:', err.message);
    throw err;
  }
};

/**
 * Acredita al admin un pago adicional (diferencia por edición de pedido).
 * El saldo queda en standby hasta que el pedido se entregue.
 */
const acreditarPagoAdicionalAdmin = async (pedido, monto, tExistente = null) => {
  const montoR = round2(monto);
  if (!Number.isFinite(montoR) || montoR <= 0) return 0;

  const t = tExistente || await sequelize.transaction();
  try {
    const admin = await getAdmin(t);
    await mover(
      admin.id,
      montoR,
      'pago_recibido',
      `Pago adicional pedido #${pedido.numeroPedido}`,
      pedido.id,
      t
    );
    if (!tExistente) await t.commit();
    return montoR;
  } catch (err) {
    if (!tExistente && !t.finished) await t.rollback();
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
 *
 * Idempotente y atómico: bloquea el pedido y marca pagoDistribuido en la
 * misma transacción que los movimientos.
 */
const distribuirPedido = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const { pedido: locked, comercio } = await pedidoConComercio(pedido.id, t);
    if (locked.pagoDistribuido) throw errorYaDistribuido();

    const subtotal         = parseFloat(locked.subtotal);
    const total            = parseFloat(locked.total);
    const costoEnvio       = parseFloat(locked.costoEnvio) || 0;
    const { comision, legado } = await comisionDelPedido(locked, subtotal, comercio);
    const { comercianteShare, deliveryShare } = legado
      ? { comercianteShare: round2(subtotal - comision), deliveryShare: round2(costoEnvio) }
      : calcularDistribucion({ subtotal, costoEnvio, comision });
    const num              = locked.numeroPedido;
    const pid              = locked.id;
    const deliveryId       = locked.deliveryId;
    const comercianteUserId = comercio.usuarioId;

    const admin = await getAdmin(t);

    if (locked.metodoPago === 'efectivo') {
      // El delivery cobró el total en efectivo y se queda el envío.
      // Solo rinde al sistema el pedido + la comisión (o menos si hubo cupón).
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
    if (locked.metodoPago !== 'efectivo') {
      await mover(admin.id,   -deliveryShare, 'comision', `Pago delivery pedido #${num}`,  pid, t);
      await mover(deliveryId, +deliveryShare, 'delivery', `Tarifa entrega pedido #${num}`, pid, t);
    }

    await locked.update({ pagoDistribuido: true }, { transaction: t });
    await t.commit();
    return true;
  } catch (err) {
    if (!t.finished) await t.rollback();
    if (err.code !== 'PEDIDO_YA_DISTRIBUIDO') {
      console.error('[wallet] Error al distribuir pedido:', err.message);
    }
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
    const { pedido: locked, comercio } = await pedidoConComercio(pedido.id, t);
    if (locked.pagoDistribuido) throw errorYaDistribuido();

    const subtotal         = parseFloat(locked.subtotal);
    const { comision, legado } = await comisionDelPedido(locked, subtotal, comercio);
    const comercianteShare = legado ? round2(subtotal - comision) : round2(subtotal);
    const num              = locked.numeroPedido;
    const pid              = locked.id;
    const comercianteUserId = comercio.usuarioId;

    const admin = await getAdmin(t);

    // Admin ya tiene el total (standby), solo distribuye al comerciante
    await mover(admin.id,           -comercianteShare, 'comision', `Pago a comercio pedido #${num}`, pid, t);
    await mover(comercianteUserId, +comercianteShare, 'venta',    `Venta pedido #${num}`,            pid, t);

    await locked.update({ pagoDistribuido: true }, { transaction: t });
    await t.commit();
    return true;
  } catch (err) {
    if (!t.finished) await t.rollback();
    if (err.code !== 'PEDIDO_YA_DISTRIBUIDO') {
      console.error('[wallet] Error en distribución retiro online:', err.message);
    }
    throw err;
  }
};

/**
 * Retiro + efectivo:
 * El comerciante cobró en mano el total (subtotal + comisión − cupón).
 * Lo que corresponde al sistema es la comisión menos el cupón:
 *   netoAdmin = comisión − descuento
 * - Si netoAdmin > 0: el comerciante transfiere esa diferencia al admin.
 * - Si netoAdmin < 0 (el cupón supera la comisión): el admin absorbe la
 *   diferencia y se la acredita al comerciante para que igual cobre el subtotal.
 */
const distribuirRetiroEfectivo = async (pedido) => {
  const t = await sequelize.transaction();
  try {
    const { pedido: locked, comercio } = await pedidoConComercio(pedido.id, t);
    if (locked.pagoDistribuido) throw errorYaDistribuido();

    const subtotal      = parseFloat(locked.subtotal);
    const descuento     = parseFloat(locked.descuento) || 0;
    const { comision }  = await comisionDelPedido(locked, subtotal, comercio);
    const netoAdmin     = round2(comision - descuento);
    const num           = locked.numeroPedido;
    const pid           = locked.id;
    const comercianteUserId = comercio.usuarioId;

    const admin = await getAdmin(t);

    if (netoAdmin >= 0) {
      if (netoAdmin > 0) {
        await mover(comercianteUserId, -netoAdmin, 'comision',      `Comisión retiro efectivo pedido #${num}`, pid, t);
        await mover(admin.id,         +netoAdmin, 'pago_recibido', `Comisión retiro efectivo pedido #${num}`, pid, t);
      }
    } else {
      const absorbe = round2(-netoAdmin);
      await mover(admin.id,         -absorbe, 'ajuste', `Cupón absorbido retiro efectivo pedido #${num}`,    pid, t);
      await mover(comercianteUserId, +absorbe, 'ajuste', `Diferencia cupón retiro efectivo pedido #${num}`, pid, t);
    }

    await locked.update({ pagoDistribuido: true }, { transaction: t });
    await t.commit();
    return true;
  } catch (err) {
    if (!t.finished) await t.rollback();
    if (err.code !== 'PEDIDO_YA_DISTRIBUIDO') {
      console.error('[wallet] Error en distribución retiro efectivo:', err.message);
    }
    throw err;
  }
};

/**
 * Debita de la billetera del admin una devolución ya transferida al cliente.
 * Solo debe llamarse si el pago original había sido acreditado al admin
 * (standby) y dentro de la misma transacción que marca la devolución como
 * pagada/resuelta (para que sea idempotente).
 */
const debitarDevolucionAdmin = async ({ monto, descripcion, pedidoId = null }, t) => {
  const montoR = round2(monto);
  if (!Number.isFinite(montoR) || montoR <= 0) return null;
  const admin = await getAdmin(t);
  return mover(admin.id, -montoR, 'ajuste', descripcion, pedidoId, t);
};

module.exports = {
  acreditarPagoAdmin,
  acreditarPagoAdicionalAdmin,
  distribuirPedido,
  distribuirRetiroOnline,
  distribuirRetiroEfectivo,
  debitarDevolucionAdmin,
  mover,
  getAdmin,
};
