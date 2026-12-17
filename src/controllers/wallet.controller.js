const { Op } = require('sequelize');
const { User, MovimientoWallet, Pedido, AdminSocio, RecargaBilletera, SolicitudRetiro } = require('../models');
const { mover } = require('../services/wallet.service');
const { crearNotificacion } = require('../services/notificacion.service');
const { crearPreferenciaRecarga, sincronizarRecarga } = require('../services/recarga.service');
const { validarMonto } = require('../utils/recargas');
const { round2 } = require('../utils/money');
const sequelize = require('../config/database');

// GET /wallet/mi-billetera
const miBilletera = async (req, res) => {
  try {
    const usuario = await User.findByPk(req.user.id, {
      attributes: ['id', 'nombre', 'rol', 'saldo', 'aliasRetiro'],
    });

    const movimientos = await MovimientoWallet.findAll({
      where: { usuarioId: req.user.id },
      order: [['createdAt', 'DESC']],
      limit: 50,
      include: [{ model: Pedido, as: 'pedido', attributes: ['id', 'numeroPedido'], required: false }],
    });

    const retiros = await SolicitudRetiro.findAll({
      where: { usuarioId: req.user.id },
      order: [['createdAt', 'DESC']],
      limit: 20,
    });

    res.json({
      saldo:       parseFloat(usuario.saldo),
      aliasRetiro: usuario.aliasRetiro || null,
      movimientos,
      retiros: retiros.map(r => ({
        ...r.toJSON(),
        monto: parseFloat(r.monto),
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener billetera' });
  }
};

// GET /wallet/admin/resumen  (solo admin)
const resumenAdmin = async (req, res) => {
  try {
    const admin = await User.findByPk(req.user.id, { attributes: ['id', 'saldo'] });

    const [comerciantes, deliverys, socios] = await Promise.all([
      User.findAll({
        where: { rol: 'comerciante' },
        attributes: ['id', 'nombre', 'email', 'saldo', 'aliasRetiro'],
        order: [['nombre', 'ASC']],
      }),
      User.findAll({
        where: { rol: 'delivery' },
        attributes: ['id', 'nombre', 'email', 'saldo', 'aliasRetiro'],
        order: [['nombre', 'ASC']],
      }),
      AdminSocio.findAll({ order: [['createdAt', 'ASC']] }),
    ]);

    const movimientos = await MovimientoWallet.findAll({
      where: { usuarioId: req.user.id },
      order: [['createdAt', 'DESC']],
      limit: 50,
      include: [{ model: Pedido, as: 'pedido', attributes: ['id', 'numeroPedido'], required: false }],
    });

    const saldoAdmin = parseFloat(admin.saldo);

    res.json({
      saldoAdmin,
      socios: socios.map(s => ({
        ...s.toJSON(),
        porcentaje:  parseFloat(s.porcentaje),
        disponible:  parseFloat(s.porcentaje) * saldoAdmin / 100,
      })),
      comerciantes: comerciantes.map(c => ({ ...c.toJSON(), saldo: parseFloat(c.saldo) })),
      deliverys:    deliverys.map(d => ({ ...d.toJSON(), saldo: parseFloat(d.saldo) })),
      movimientos,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener resumen' });
  }
};

// POST /wallet/admin/ajuste  (solo admin)
// Body: { usuarioId, monto, descripcion }
const ajuste = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { usuarioId, descripcion } = req.body;
    const monto = Number(req.body?.monto);
    if (!usuarioId || !Number.isFinite(monto) || monto === 0 || !descripcion) {
      await t.rollback();
      return res.status(400).json({ error: 'Ingresá un usuario, un monto distinto de 0 y una descripción' });
    }

    const usuario = await User.findByPk(usuarioId);
    if (!usuario) {
      await t.rollback();
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    const saldoNuevo = await mover(usuarioId, monto, 'ajuste', descripcion, null, t);
    await t.commit();

    const montoNum = round2(monto) || 0;
    crearNotificacion(usuarioId, {
      tipo: 'wallet',
      emoji: '⚖️',
      titulo: 'Ajuste en tu billetera',
      mensaje: `${descripcion} (${montoNum >= 0 ? '+' : '-'}$${Math.abs(montoNum).toLocaleString('es-AR')})`,
      data: { screen: 'Billetera' },
    }).catch(console.error);

    res.json({ saldoNuevo, mensaje: `Ajuste de $${monto} aplicado a ${usuario.nombre}` });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al aplicar ajuste' });
  }
};

// ── Carga de saldo con MercadoPago ───────────────────────────────────────────
// Cualquier usuario que pueda tener saldo negativo (delivery / comerciante)
// puede cargar saldo por su cuenta. El saldo se acredita únicamente cuando
// MercadoPago confirma el pago: no existe auto-acreditación.

// POST /wallet/recargas   Body: { monto }
const crearRecarga = async (req, res) => {
  const { valido, monto, error } = validarMonto(req.body?.monto);
  if (!valido) return res.status(400).json({ error });

  try {
    const usuario = await User.findByPk(req.user.id, { attributes: ['id', 'nombre'] });
    if (!usuario) return res.status(404).json({ error: 'Usuario no encontrado' });

    const { recarga, preference } = await crearPreferenciaRecarga({ usuario, monto });

    res.status(201).json({
      recargaId:        recarga.id,
      monto:            parseFloat(recarga.monto),
      estado:           recarga.estado,
      initPoint:        preference.init_point,
      sandboxInitPoint: preference.sandbox_init_point,
    });
  } catch (err) {
    console.error('[wallet] crearRecarga error:', err.message || err);
    const detalle = err.cause?.message || err.error || err.message;
    res.status(500).json({ error: `No se pudo iniciar la carga de saldo: ${detalle || 'error desconocido'}` });
  }
};

// GET /wallet/recargas/:id
// Devuelve el estado de la carga y, si el pago ya está aprobado, acredita.
const estadoRecarga = async (req, res) => {
  try {
    const recarga = await RecargaBilletera.findOne({
      where: { id: req.params.id, usuarioId: req.user.id },
    });
    if (!recarga) return res.status(404).json({ error: 'Recarga no encontrada' });

    let resultado = { estado: recarga.estado, saldo: null };

    if (recarga.estado !== 'aprobada') {
      try {
        resultado = await sincronizarRecarga(recarga);
      } catch (mpErr) {
        // Si MercadoPago no responde, igual devolvemos lo que sabemos.
        console.warn('[wallet] no se pudo sincronizar la recarga:', mpErr.message || mpErr);
      }
    }

    const usuario = await User.findByPk(req.user.id, { attributes: ['saldo'] });

    res.json({
      recargaId: recarga.id,
      monto:     parseFloat(recarga.monto),
      estado:    resultado.estado || recarga.estado,
      saldo:     resultado.saldo ?? parseFloat(usuario.saldo),
    });
  } catch (err) {
    console.error('[wallet] estadoRecarga error:', err.message || err);
    res.status(500).json({ error: 'Error al consultar la carga de saldo' });
  }
};

// POST /wallet/retiro  (admin, comerciante, delivery)
// Body: { monto }
const retirar = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const monto = round2(req.body?.monto);
    if (!Number.isFinite(monto) || monto <= 0) {
      await t.rollback();
      return res.status(400).json({ error: 'El monto debe ser mayor a $0' });
    }

    const usuario = await User.findByPk(req.user.id, {
      attributes: ['id', 'nombre', 'rol', 'saldo', 'aliasRetiro'],
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (parseFloat(usuario.saldo) < monto) {
      await t.rollback();
      return res.status(400).json({ error: 'Saldo insuficiente para realizar el retiro' });
    }
    if (!usuario.aliasRetiro || !usuario.aliasRetiro.trim()) {
      await t.rollback();
      return res.status(400).json({ error: 'Configurá tu alias de retiro antes de solicitar un retiro' });
    }

    const solicitud = await SolicitudRetiro.create({
      usuarioId: req.user.id,
      monto,
      alias: usuario.aliasRetiro.trim(),
      estado: 'pendiente',
    }, { transaction: t });

    const saldoNuevo = await mover(
      req.user.id,
      -monto,
      'retiro',
      `Solicitud de retiro a ${usuario.aliasRetiro.trim()}: $${monto.toLocaleString('es-AR')}`,
      null,
      t
    );

    await t.commit();

    // Avisar a los admins que hay una solicitud de retiro pendiente
    const admins = await User.findAll({ where: { rol: 'admin' }, attributes: ['id'] });
    for (const adminUser of admins) {
      crearNotificacion(adminUser.id, {
        tipo: 'wallet',
        emoji: '📤',
        titulo: 'Nueva solicitud de retiro',
        mensaje: `${usuario.nombre || 'Usuario'} (${usuario.rol || ''}) pidió retirar $${monto.toLocaleString('es-AR')} a ${usuario.aliasRetiro.trim()}.`,
        data: { solicitudRetiroId: solicitud.id, screen: 'RetiroPago' },
      }).catch(console.error);
    }

    res.json({
      saldoNuevo,
      solicitud: {
        ...solicitud.toJSON(),
        monto: parseFloat(solicitud.monto),
      },
      mensaje: 'Solicitud de retiro enviada. El admin la va a revisar y transferir; puede demorar.',
    });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al procesar el retiro' });
  }
};

// ── Alias ─────────────────────────────────────────────────────────────────────

// PATCH /wallet/alias
// Body: { alias }
const configurarAlias = async (req, res) => {
  try {
    const { alias } = req.body;
    if (!alias || !alias.trim()) {
      return res.status(400).json({ error: 'El alias no puede estar vacío' });
    }
    await User.update({ aliasRetiro: alias.trim() }, { where: { id: req.user.id } });
    res.json({ ok: true, aliasRetiro: alias.trim() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al guardar el alias' });
  }
};

// ── AdminSocios ───────────────────────────────────────────────────────────────

// GET /wallet/admin/socios
const listarSocios = async (req, res) => {
  try {
    const admin  = await User.findByPk(req.user.id, { attributes: ['saldo'] });
    const socios = await AdminSocio.findAll({ order: [['createdAt', 'ASC']] });
    const saldo  = parseFloat(admin.saldo);

    res.json(socios.map(s => ({
      ...s.toJSON(),
      porcentaje: parseFloat(s.porcentaje),
      disponible: parseFloat(s.porcentaje) * saldo / 100,
    })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al listar socios' });
  }
};

// POST /wallet/admin/socios  — create or update
// Body: { id?, nombre, alias, porcentaje }
const guardarSocio = async (req, res) => {
  try {
    const { id, nombre, alias, porcentaje } = req.body;
    if (!nombre || !alias || porcentaje === undefined) {
      return res.status(400).json({ error: 'Faltan datos: nombre, alias, porcentaje' });
    }
    const pct = parseFloat(porcentaje);
    if (isNaN(pct) || pct < 0 || pct > 100) {
      return res.status(400).json({ error: 'El porcentaje debe estar entre 0 y 100' });
    }

    let socio;
    if (id) {
      socio = await AdminSocio.findByPk(id);
      if (!socio) return res.status(404).json({ error: 'Socio no encontrado' });

      // Validate total % excluding this socio
      const otros = await AdminSocio.sum('porcentaje', { where: { id: { [Op.ne]: id } } });
      if ((parseFloat(otros) || 0) + pct > 100) {
        return res.status(400).json({ error: `La suma de porcentajes supera el 100%. Disponible: ${(100 - (parseFloat(otros) || 0)).toFixed(0)}%` });
      }
      await socio.update({ nombre, alias, porcentaje: pct });
    } else {
      const total = await AdminSocio.sum('porcentaje') || 0;
      if (parseFloat(total) + pct > 100) {
        return res.status(400).json({ error: `La suma de porcentajes supera el 100%. Disponible: ${(100 - parseFloat(total)).toFixed(0)}%` });
      }
      socio = await AdminSocio.create({ nombre, alias, porcentaje: pct });
    }

    res.json({ ...socio.toJSON(), porcentaje: parseFloat(socio.porcentaje) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al guardar el socio' });
  }
};

// DELETE /wallet/admin/socios/:id
const eliminarSocio = async (req, res) => {
  try {
    const socio = await AdminSocio.findByPk(req.params.id);
    if (!socio) return res.status(404).json({ error: 'Socio no encontrado' });
    await socio.destroy();
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al eliminar el socio' });
  }
};

// POST /wallet/admin/retiro-socio
// Body: { socioId, monto }
const retirarSocio = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { socioId, monto: montoRaw } = req.body;
    const monto = parseFloat(montoRaw);

    if (!socioId) {
      await t.rollback();
      return res.status(400).json({ error: 'Falta socioId' });
    }
    if (!monto || monto <= 0) {
      await t.rollback();
      return res.status(400).json({ error: 'El monto debe ser mayor a $0' });
    }

    const [admin, socio] = await Promise.all([
      User.findByPk(req.user.id, { attributes: ['id', 'saldo'], transaction: t, lock: t.LOCK.UPDATE }),
      AdminSocio.findByPk(socioId, { transaction: t }),
    ]);

    if (!socio) {
      await t.rollback();
      return res.status(404).json({ error: 'Socio no encontrado' });
    }

    const saldoAdmin = parseFloat(admin.saldo);
    const disponible = parseFloat(socio.porcentaje) * saldoAdmin / 100;

    if (monto > disponible) {
      await t.rollback();
      return res.status(400).json({
        error: `${socio.nombre} sólo puede retirar hasta $${Math.floor(disponible).toLocaleString('es-AR')} (${socio.porcentaje}% de $${Math.floor(saldoAdmin).toLocaleString('es-AR')})`,
      });
    }

    const saldoNuevo = await mover(
      req.user.id,
      -monto,
      'retiro',
      `Retiro socio ${socio.nombre} → ${socio.alias}: $${monto.toLocaleString('es-AR')}`,
      null,
      t
    );

    await t.commit();
    res.json({
      saldoNuevo,
      disponibleRestante: disponible - monto,
      mensaje: `Retiro de $${monto.toLocaleString('es-AR')} para ${socio.nombre}`,
    });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al procesar el retiro' });
  }
};

// Include y serialización compartidos para las solicitudes de retiro del admin.
const includeRetiroAdmin = [
  {
    model: User,
    as: 'usuario',
    attributes: ['id', 'nombre', 'email', 'telefono', 'rol', 'aliasRetiro', 'saldo'],
  },
  {
    model: User,
    as: 'resueltoPor',
    attributes: ['id', 'nombre'],
  },
];

const serializarRetiroAdmin = (retiro) => {
  const json = retiro.toJSON();
  return {
    ...json,
    monto: parseFloat(json.monto) || 0,
    usuario: json.usuario
      ? { ...json.usuario, saldo: parseFloat(json.usuario.saldo) || 0 }
      : null,
  };
};

// GET /wallet/admin/retiros  (solo admin)
// Lista de solicitudes de retiro de comerciantes/deliverys (pendientes primero).
const listarRetirosAdmin = async (req, res) => {
  try {
    const retiros = await SolicitudRetiro.findAll({
      include: includeRetiroAdmin,
      order: [['createdAt', 'DESC']],
      limit: 150,
    });

    const mapped = retiros.map(serializarRetiroAdmin);
    mapped.sort((a, b) => {
      const pa = a.estado === 'pendiente' ? 0 : 1;
      const pb = b.estado === 'pendiente' ? 0 : 1;
      return pa - pb;
    });
    res.json(mapped);
  } catch (err) {
    console.error('[wallet] listarRetirosAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al obtener los retiros' });
  }
};

// GET /wallet/admin/retiros/:id  (solo admin)
const obtenerRetiroAdmin = async (req, res) => {
  try {
    const retiro = await SolicitudRetiro.findByPk(req.params.id, {
      include: includeRetiroAdmin,
    });
    if (!retiro) return res.status(404).json({ error: 'Solicitud de retiro no encontrada' });
    res.json(serializarRetiroAdmin(retiro));
  } catch (err) {
    console.error('[wallet] obtenerRetiroAdmin error:', err.message || err);
    res.status(500).json({ error: 'Error al obtener la solicitud de retiro' });
  }
};

// PATCH /wallet/admin/retiros/:id/pagar  (solo admin)
// El admin confirma que transfirió el dinero desde su banco al alias del usuario.
const pagarRetiro = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const solicitud = await SolicitudRetiro.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!solicitud) {
      await t.rollback();
      return res.status(404).json({ error: 'Solicitud de retiro no encontrada' });
    }
    if (solicitud.estado !== 'pendiente') {
      await t.rollback();
      return res.status(400).json({ error: 'La solicitud ya fue procesada' });
    }

    await solicitud.update({
      estado: 'pagado',
      resueltoPorId: req.user.id,
      resueltoEn: new Date(),
    }, { transaction: t });

    await t.commit();

    crearNotificacion(solicitud.usuarioId, {
      tipo: 'wallet',
      emoji: '✅',
      titulo: 'Retiro pagado',
      mensaje: `Transferimos $${parseFloat(solicitud.monto).toLocaleString('es-AR')} a ${solicitud.alias}`,
      data: { solicitudRetiroId: solicitud.id, screen: 'Billetera' },
    }).catch(console.error);

    res.json({
      ok: true,
      solicitud: { ...solicitud.toJSON(), monto: parseFloat(solicitud.monto) },
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('[wallet] pagarRetiro error:', err.message || err);
    res.status(500).json({ error: 'Error al marcar el retiro como pagado' });
  }
};

// PATCH /wallet/admin/retiros/:id/rechazar  (solo admin)
// Body: { motivo? }. Devuelve el saldo al usuario (el monto estaba retenido).
const rechazarRetiro = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const solicitud = await SolicitudRetiro.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!solicitud) {
      await t.rollback();
      return res.status(404).json({ error: 'Solicitud de retiro no encontrada' });
    }
    if (solicitud.estado !== 'pendiente') {
      await t.rollback();
      return res.status(400).json({ error: 'La solicitud ya fue procesada' });
    }

    const motivo = (req.body?.motivo || '').trim() || null;
    const monto = parseFloat(solicitud.monto);

    await solicitud.update({
      estado: 'rechazado',
      motivoRechazo: motivo,
      resueltoPorId: req.user.id,
      resueltoEn: new Date(),
    }, { transaction: t });

    const saldoNuevo = await mover(
      solicitud.usuarioId,
      monto,
      'ajuste',
      `Reintegro retiro rechazado: $${monto.toLocaleString('es-AR')}`,
      null,
      t
    );

    await t.commit();

    crearNotificacion(solicitud.usuarioId, {
      tipo: 'wallet',
      emoji: '↩️',
      titulo: 'Retiro rechazado',
      mensaje: motivo
        ? `Te devolvimos $${monto.toLocaleString('es-AR')} a tu billetera. Motivo: ${motivo}`
        : `Te devolvimos $${monto.toLocaleString('es-AR')} a tu billetera.`,
      data: { solicitudRetiroId: solicitud.id, screen: 'Billetera' },
    }).catch(console.error);

    res.json({
      ok: true,
      saldoNuevo,
      solicitud: { ...solicitud.toJSON(), monto },
    });
  } catch (err) {
    await t.rollback();
    console.error('[wallet] rechazarRetiro error:', err.message || err);
    res.status(500).json({ error: 'Error al rechazar el retiro' });
  }
};

module.exports = {
  miBilletera,
  resumenAdmin,
  ajuste,
  retirar,
  configurarAlias,
  crearRecarga,
  estadoRecarga,
  listarSocios,
  guardarSocio,
  eliminarSocio,
  retirarSocio,
  listarRetirosAdmin,
  obtenerRetiroAdmin,
  pagarRetiro,
  rechazarRetiro,
};
