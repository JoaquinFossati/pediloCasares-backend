const { Op } = require('sequelize');
const sequelize = require('../config/database');
const { SolicitudDevolucion, Pedido, Comercio, User } = require('../models');
const { crearNotificacion } = require('../services/notificacion.service');
const { debitarDevolucionAdmin } = require('../services/wallet.service');
const { getIO } = require('../config/socketInstance');
const { ESTADOS_ACTIVOS, comprobantesDePedido, obtenerAliasCliente } = require('../services/devolucion.service');

const includeBase = [
  {
    model: Pedido,
    as: 'pedido',
    attributes: [
      'id', 'numeroPedido', 'estado', 'subtotal', 'costoEnvio', 'descuento',
      'comision', 'total', 'metodoPago', 'pagoEstado', 'reembolsoPendiente',
      'comprobanteUrl', 'comprobantes', 'comprobanteMonto', 'comprobanteAt', 'createdAt',
    ],
    include: [{ model: Comercio, as: 'comercio', attributes: ['id', 'nombre'] }],
  },
  {
    model: User,
    as: 'cliente',
    attributes: ['id', 'nombre', 'email', 'telefono', 'aliasRetiro'],
  },
  {
    model: User,
    as: 'resueltoPor',
    attributes: ['id', 'nombre'],
  },
];

const obtenerConIncludes = (id) => SolicitudDevolucion.findByPk(id, { include: includeBase });

const serializarDevolucion = (solicitud) => {
  const json = solicitud.toJSON();
  const cliente = json.cliente || null;
  const pedido = json.pedido || null;

  // Unimos los comprobantes guardados en la solicitud con los del pedido para
  // que el admin siempre vea el o los comprobantes de la compra.
  const comprobantes = [];
  const agregar = (url) => {
    if (typeof url !== 'string') return;
    const limpia = url.trim();
    if (limpia && !comprobantes.includes(limpia)) comprobantes.push(limpia);
  };
  if (Array.isArray(json.comprobantes)) json.comprobantes.forEach(agregar);
  if (pedido) comprobantesDePedido(pedido).forEach(agregar);
  if (Array.isArray(pedido?.comprobantes)) pedido.comprobantes.forEach(agregar);
  agregar(pedido?.comprobanteUrl);

  return {
    ...json,
    monto: parseFloat(json.monto) || 0,
    aliasCliente: (typeof json.aliasCliente === 'string' && json.aliasCliente.trim()) || cliente?.aliasRetiro || '',
    comprobantes,
    cliente,
    pedido: pedido ? {
      ...pedido,
      reembolsoPendiente: parseFloat(pedido.reembolsoPendiente) || 0,
      comprobantes,
    } : null,
  };
};

const avisarCliente = async (solicitud, { estado, titulo, emoji, mensaje }) => {
  const io = getIO();
  if (io) {
    io.to(`user:${solicitud.clienteId}`).emit('devolucion:actualizada', {
      solicitudDevolucionId: solicitud.id,
      pedidoId: solicitud.pedidoId,
      estado,
    });
    io.to(`user:${solicitud.clienteId}`).emit('pedido:actualizado', {
      pedidoId: solicitud.pedidoId,
    });
  }

  await crearNotificacion(solicitud.clienteId, {
    tipo: 'pedido',
    emoji,
    titulo,
    mensaje,
    data: {
      pedidoId: solicitud.pedidoId,
      solicitudDevolucionId: solicitud.id,
      screen: 'Tracking',
    },
  });
};

// GET /api/devoluciones/admin
const listarAdmin = async (req, res) => {
  try {
    const where = {};
    if (req.query.estado) {
      const estados = String(req.query.estado).split(',').map(e => e.trim()).filter(Boolean);
      if (estados.length === 1) where.estado = estados[0];
      else if (estados.length > 1) where.estado = { [Op.in]: estados };
    }

    const solicitudes = await SolicitudDevolucion.findAll({
      where,
      include: includeBase,
      order: [['createdAt', 'DESC']],
      limit: 200,
    });

    const mapped = solicitudes.map(serializarDevolucion);
    const prioridad = { pendiente: 0, aceptada: 1, pagada: 2, rechazada: 3, cancelada: 4 };
    mapped.sort((a, b) => {
      const pa = prioridad[a.estado] ?? 9;
      const pb = prioridad[b.estado] ?? 9;
      if (pa !== pb) return pa - pb;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    res.json(mapped);
  } catch (err) {
    console.error('[devoluciones] listarAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al obtener las devoluciones' });
  }
};

// GET /api/devoluciones/admin/:id
const obtenerAdmin = async (req, res) => {
  try {
    const solicitud = await obtenerConIncludes(req.params.id);
    if (!solicitud) return res.status(404).json({ error: 'Devolución no encontrada' });
    res.json(serializarDevolucion(solicitud));
  } catch (err) {
    console.error('[devoluciones] obtenerAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al obtener la devolución' });
  }
};

// PATCH /api/devoluciones/admin/:id/aceptar
// Acepta la devolución y avisa (push + in-app) al cliente que fue aceptada.
const aceptarAdmin = async (req, res) => {
  try {
    const solicitud = await obtenerConIncludes(req.params.id);
    if (!solicitud) return res.status(404).json({ error: 'Devolución no encontrada' });

    if (['pagada', 'rechazada', 'cancelada'].includes(solicitud.estado)) {
      return res.status(400).json({ error: 'La solicitud ya fue resuelta' });
    }

    if (solicitud.estado === 'aceptada') {
      return res.json({ ok: true, yaAceptada: true, devolucion: serializarDevolucion(solicitud) });
    }

    await solicitud.update({
      estado: 'aceptada',
      aceptadaEn: new Date(),
    });

    const monto = parseFloat(solicitud.monto) || 0;
    const alias = solicitud.aliasCliente || solicitud.cliente?.aliasRetiro || '';
    const aliasTxt = alias ? ` Te vamos a transferir a ${alias}.` : '';

    await avisarCliente(solicitud, {
      estado: 'aceptada',
      emoji: '✅',
      titulo: 'Devolución aceptada',
      mensaje: `Aceptamos tu devolución de $${monto.toLocaleString('es-AR')}.${aliasTxt}`,
    });

    const actualizada = await obtenerConIncludes(solicitud.id);
    res.json({ ok: true, yaAceptada: false, devolucion: serializarDevolucion(actualizada) });
  } catch (err) {
    console.error('[devoluciones] aceptarAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al aceptar la devolución' });
  }
};

// PATCH /api/devoluciones/admin/:id/pagar
// El admin confirma que ya transfirió la devolución al cliente.
const pagarAdmin = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const solicitud = await SolicitudDevolucion.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!solicitud) {
      await t.rollback();
      return res.status(404).json({ error: 'Devolución no encontrada' });
    }
    if (!ESTADOS_ACTIVOS.includes(solicitud.estado)) {
      await t.rollback();
      return res.status(400).json({ error: 'La solicitud ya fue resuelta' });
    }

    const ahora = new Date();
    await solicitud.update({
      estado: 'pagada',
      pagadaEn: ahora,
      resueltoEn: ahora,
      resueltoPorId: req.user.id,
    }, { transaction: t });

    // Cancelar cualquier otra solicitud activa duplicada del mismo pedido
    await SolicitudDevolucion.update(
      { estado: 'cancelada', resueltoEn: ahora },
      {
        where: {
          pedidoId: solicitud.pedidoId,
          id: { [Op.ne]: solicitud.id },
          estado: { [Op.in]: ESTADOS_ACTIVOS },
        },
        transaction: t,
      }
    );

    // El pedido ya no tiene devolución pendiente
    const pedido = await Pedido.findByPk(solicitud.pedidoId, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    const updatesPedido = { reembolsoPendiente: 0 };

    const monto = parseFloat(solicitud.monto) || 0;
    if (pedido?.pagoAcreditadoAdmin) {
      // El pago original estaba acreditado en la billetera del admin: se
      // descuenta la devolución transferida al cliente.
      await debitarDevolucionAdmin({
        monto,
        descripcion: `Devolución a cliente pedido #${pedido.numeroPedido}`,
        pedidoId: pedido.id,
      }, t);
    } else if (pedido) {
      // Pago todavía no acreditado (p.ej. "informado"): si se devolvió parte de
      // lo transferido, al confirmar el pago solo debe acreditarse el total vigente.
      const totalPedido = parseFloat(pedido.total) || 0;
      const informado = parseFloat(pedido.montoInformado) || 0;
      if (informado > totalPedido + 0.009) updatesPedido.montoInformado = totalPedido;
    }
    await Pedido.update(
      updatesPedido,
      { where: { id: solicitud.pedidoId }, transaction: t }
    );

    await t.commit();

    const conIncludes = await obtenerConIncludes(solicitud.id);
    const alias = conIncludes?.aliasCliente || conIncludes?.cliente?.aliasRetiro || '';
    const destinoTxt = alias ? ` a ${alias}` : ' a tu cuenta';

    await avisarCliente(solicitud, {
      estado: 'pagada',
      emoji: '💸',
      titulo: 'Devolución realizada',
      mensaje: `Transferimos $${monto.toLocaleString('es-AR')}${destinoTxt} por la devolución de tu pedido.`,
    });

    res.json({ ok: true, devolucion: serializarDevolucion(conIncludes) });
  } catch (err) {
    await t.rollback();
    console.error('[devoluciones] pagarAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al marcar la devolución como pagada' });
  }
};

// PATCH /api/devoluciones/admin/:id/rechazar
const rechazarAdmin = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const solicitud = await SolicitudDevolucion.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!solicitud) {
      await t.rollback();
      return res.status(404).json({ error: 'Devolución no encontrada' });
    }
    if (!ESTADOS_ACTIVOS.includes(solicitud.estado)) {
      await t.rollback();
      return res.status(400).json({ error: 'La solicitud ya fue resuelta' });
    }

    const motivoRechazo = (req.body?.motivo || '').trim() || null;
    const ahora = new Date();

    await solicitud.update({
      estado: 'rechazada',
      motivoRechazo,
      resueltoEn: ahora,
      resueltoPorId: req.user.id,
    }, { transaction: t });

    await Pedido.update(
      { reembolsoPendiente: 0 },
      { where: { id: solicitud.pedidoId }, transaction: t }
    );

    await t.commit();

    const conIncludes = await obtenerConIncludes(solicitud.id);
    const monto = parseFloat(solicitud.monto) || 0;
    const motivoTxt = motivoRechazo ? ` Motivo: ${motivoRechazo}` : '';

    await avisarCliente(solicitud, {
      estado: 'rechazada',
      emoji: '❌',
      titulo: 'Devolución rechazada',
      mensaje: `Rechazamos la devolución de $${monto.toLocaleString('es-AR')}.${motivoTxt}`,
    });

    res.json({ ok: true, devolucion: serializarDevolucion(conIncludes) });
  } catch (err) {
    await t.rollback();
    console.error('[devoluciones] rechazarAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al rechazar la devolución' });
  }
};

// PATCH /api/devoluciones/admin/:id/alias
// Body: { alias }
const actualizarAliasAdmin = async (req, res) => {
  try {
    const alias = typeof req.body?.alias === 'string' ? req.body.alias.trim() : '';
    if (!alias) return res.status(400).json({ error: 'Ingresá un alias/CBU válido' });

    const solicitud = await SolicitudDevolucion.findByPk(req.params.id);
    if (!solicitud) return res.status(404).json({ error: 'Devolución no encontrada' });

    await solicitud.update({ aliasCliente: alias });
    const actualizada = await obtenerConIncludes(solicitud.id);
    res.json({ ok: true, devolucion: serializarDevolucion(actualizada) });
  } catch (err) {
    console.error('[devoluciones] actualizarAliasAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al guardar el alias' });
  }
};

// POST /api/devoluciones/solicitar  (cliente)
// El cliente solicita la devolución de un pedido entregado y pagado por
// transferencia. El motivo/mensaje es OBLIGATORIO y queda guardado en la
// solicitud para que lo vea el admin.
const solicitarCliente = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { pedidoId } = req.body || {};
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
    if (!pedidoId) {
      await t.rollback();
      return res.status(400).json({ error: 'Falta el pedido' });
    }
    if (!motivo) {
      await t.rollback();
      return res.status(400).json({ error: 'Contá el motivo de la devolución' });
    }
    if (motivo.length > 600) {
      await t.rollback();
      return res.status(400).json({ error: 'El motivo es demasiado largo (máx. 600 caracteres)' });
    }

    const pedido = await Pedido.findOne({
      where: { id: pedidoId, clienteId: req.user.id },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.metodoPago !== 'transferencia' || pedido.pagoEstado !== 'pagado') {
      await t.rollback();
      return res.status(400).json({ error: 'Solo podés solicitar devolución de pedidos pagados por transferencia' });
    }
    if (pedido.estado !== 'entregado') {
      await t.rollback();
      return res.status(400).json({ error: 'Solo podés solicitar devolución de pedidos entregados' });
    }

    const existentes = await SolicitudDevolucion.findAll({
      where: { pedidoId: pedido.id },
      transaction: t,
    });
    if (existentes.some(s => ['pendiente', 'aceptada'].includes(s.estado))) {
      await t.rollback();
      return res.status(409).json({ error: 'Ya hay una solicitud de devolución en curso para este pedido' });
    }
    if (existentes.some(s => s.estado === 'pagada')) {
      await t.rollback();
      return res.status(409).json({ error: 'Este pedido ya tiene una devolución realizada' });
    }

    const monto = Math.round((parseFloat(pedido.total) || 0) * 100) / 100;
    if (monto <= 0) {
      await t.rollback();
      return res.status(400).json({ error: 'El pedido no tiene monto para devolver' });
    }

    const alias = await obtenerAliasCliente(pedido.clienteId, t);
    const solicitud = await SolicitudDevolucion.create({
      pedidoId: pedido.id,
      clienteId: pedido.clienteId,
      monto,
      motivo,
      origen: 'solicitud',
      estado: 'pendiente',
      aliasCliente: alias || null,
      comprobantes: comprobantesDePedido(pedido),
    }, { transaction: t });

    await pedido.update({ reembolsoPendiente: monto }, { transaction: t });
    await t.commit();

    const montoTxt = monto.toLocaleString('es-AR');
    const numeroPedido = pedido.numeroPedido;
    const nombreCliente = req.user.nombre || 'Un cliente';

    const admins = await User.findAll({ where: { rol: 'admin', estado: true }, attributes: ['id'] });
    for (const adminUser of admins) {
      crearNotificacion(adminUser.id, {
        tipo: 'pedido',
        emoji: '💸',
        titulo: 'Nueva solicitud de devolución',
        mensaje: `${nombreCliente} pidió una devolución de $${montoTxt} del pedido #${numeroPedido}. Motivo: ${motivo}`,
        data: {
          pedidoId: pedido.id,
          solicitudDevolucionId: solicitud.id,
          screen: 'DevolucionPago',
        },
      }).catch(console.error);
    }

    crearNotificacion(pedido.clienteId, {
      tipo: 'pedido',
      emoji: '📨',
      titulo: 'Solicitud de devolución enviada',
      mensaje: `Recibimos tu solicitud de devolución de $${montoTxt}. El admin la va a revisar.`,
      data: {
        pedidoId: pedido.id,
        solicitudDevolucionId: solicitud.id,
        screen: 'Tracking',
      },
    }).catch(console.error);

    const conIncludes = await obtenerConIncludes(solicitud.id);
    res.status(201).json({ ok: true, devolucion: serializarDevolucion(conIncludes) });
  } catch (err) {
    await t.rollback();
    console.error('[devoluciones] solicitarCliente error:', err.message || err);
    res.status(500).json({ error: 'No se pudo enviar la solicitud de devolución' });
  }
};

module.exports = {
  listarAdmin,
  obtenerAdmin,
  aceptarAdmin,
  pagarAdmin,
  rechazarAdmin,
  actualizarAliasAdmin,
  solicitarCliente,
};
