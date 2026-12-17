const { Op } = require('sequelize');
const { SolicitudDevolucion, User } = require('../models');

const ESTADOS_ACTIVOS = ['pendiente', 'aceptada'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Devuelve todos los comprobantes de compra/transferencia asociados a un
 * pedido (el array nuevo `comprobantes` y, por compatibilidad, `comprobanteUrl`).
 */
const comprobantesDePedido = (pedido) => {
  const lista = [];
  const agregar = (url) => {
    if (typeof url !== 'string') return;
    const limpia = url.trim();
    if (limpia && !lista.includes(limpia)) lista.push(limpia);
  };
  if (Array.isArray(pedido?.comprobantes)) pedido.comprobantes.forEach(agregar);
  else if (typeof pedido?.comprobantes === 'string') {
    try {
      const parsed = JSON.parse(pedido.comprobantes);
      if (Array.isArray(parsed)) parsed.forEach(agregar);
    } catch {}
  }
  agregar(pedido?.comprobanteUrl);
  return lista;
};

const obtenerAliasCliente = async (clienteId, transaction) => {
  const cliente = await User.findByPk(clienteId, {
    attributes: ['aliasRetiro'],
    transaction,
  });
  const alias = typeof cliente?.aliasRetiro === 'string' ? cliente.aliasRetiro.trim() : '';
  return alias || null;
};

/**
 * Crea o actualiza la solicitud de devolución activa de un pedido para que
 * siempre refleje el monto adeudado y los comprobantes de la compra.
 *
 * - Si `monto` es 0, cancela cualquier solicitud activa del pedido.
 * - Si ya existe una solicitud activa (pendiente/aceptada), la actualiza.
 * - Si no existe, crea una nueva en estado 'pendiente'.
 *
 * Devuelve { solicitud, creada, cancelada }.
 */
const sincronizarSolicitudDevolucion = async ({
  pedido,
  monto,
  motivo = null,
  origen = 'ajuste',
  aliasCliente,
  transaction,
}) => {
  const montoNum = round2(monto);
  const activas = await SolicitudDevolucion.findAll({
    where: { pedidoId: pedido.id, estado: { [Op.in]: ESTADOS_ACTIVOS } },
    order: [['createdAt', 'DESC']],
    transaction,
  });

  if (montoNum <= 0.009) {
    for (const solicitud of activas) {
      await solicitud.update({
        estado: 'cancelada',
        resueltoEn: new Date(),
      }, { transaction });
    }
    return { solicitud: null, creada: false, cancelada: activas.length > 0 };
  }

  const comprobantes = comprobantesDePedido(pedido);
  let alias = aliasCliente;
  if (alias === undefined) {
    alias = await obtenerAliasCliente(pedido.clienteId, transaction);
  } else if (typeof alias === 'string') {
    alias = alias.trim() || null;
  }

  const [principal, ...sobrantes] = activas;
  for (const sobrante of sobrantes) {
    await sobrante.update({ estado: 'cancelada', resueltoEn: new Date() }, { transaction });
  }

  if (principal) {
    const updates = {
      monto: montoNum,
      comprobantes,
      origen,
    };
    if (motivo !== null && motivo !== undefined) updates.motivo = motivo;
    if (!principal.aliasCliente && alias) updates.aliasCliente = alias;
    await principal.update(updates, { transaction });
    return { solicitud: principal, creada: false, cancelada: false };
  }

  const solicitud = await SolicitudDevolucion.create({
    pedidoId: pedido.id,
    clienteId: pedido.clienteId,
    monto: montoNum,
    motivo: motivo || 'Devolución pendiente',
    origen,
    estado: 'pendiente',
    aliasCliente: alias || null,
    comprobantes,
  }, { transaction });

  return { solicitud, creada: true, cancelada: false };
};

/**
 * Marca como pagadas las solicitudes activas de un pedido. Se usa cuando el
 * admin resuelve el reembolso desde el flujo viejo (historial de pedidos).
 */
const marcarSolicitudPagadaPorPedido = async ({ pedidoId, adminId, transaction }) => {
  const activas = await SolicitudDevolucion.findAll({
    where: { pedidoId, estado: { [Op.in]: ESTADOS_ACTIVOS } },
    transaction,
  });
  const ahora = new Date();
  for (const solicitud of activas) {
    await solicitud.update({
      estado: 'pagada',
      pagadaEn: ahora,
      resueltoEn: ahora,
      resueltoPorId: adminId || null,
    }, { transaction });
  }
  return activas.length;
};

module.exports = {
  ESTADOS_ACTIVOS,
  comprobantesDePedido,
  obtenerAliasCliente,
  sincronizarSolicitudDevolucion,
  marcarSolicitudPagadaPorPedido,
};
