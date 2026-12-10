const { Op } = require('sequelize');
const { User, MovimientoWallet, Pedido, AdminSocio, RecargaBilletera } = require('../models');
const { mover } = require('../services/wallet.service');
const { crearPreferenciaRecarga, sincronizarRecarga } = require('../services/recarga.service');
const { validarMonto } = require('../utils/recargas');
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

    res.json({
      saldo:       parseFloat(usuario.saldo),
      aliasRetiro: usuario.aliasRetiro || null,
      movimientos,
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
    const { usuarioId, monto, descripcion } = req.body;
    if (!usuarioId || monto === undefined || !descripcion) {
      await t.rollback();
      return res.status(400).json({ error: 'Faltan datos: usuarioId, monto, descripcion' });
    }

    const usuario = await User.findByPk(usuarioId);
    if (!usuario) {
      await t.rollback();
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    const saldoNuevo = await mover(usuarioId, parseFloat(monto), 'ajuste', descripcion, null, t);
    await t.commit();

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
    const monto = parseFloat(req.body.monto);
    if (!monto || monto <= 0) {
      await t.rollback();
      return res.status(400).json({ error: 'El monto debe ser mayor a $0' });
    }

    const usuario = await User.findByPk(req.user.id, {
      attributes: ['id', 'saldo', 'aliasRetiro'],
      transaction: t,
    });

    if (parseFloat(usuario.saldo) < monto) {
      await t.rollback();
      return res.status(400).json({ error: 'Saldo insuficiente para realizar el retiro' });
    }

    const destino = usuario.aliasRetiro
      ? ` → ${usuario.aliasRetiro}`
      : '';

    const saldoNuevo = await mover(
      req.user.id,
      -monto,
      'retiro',
      `Retiro de fondos${destino}: $${monto.toLocaleString('es-AR')}`,
      null,
      t
    );

    await t.commit();
    res.json({ saldoNuevo, mensaje: `Se retiraron $${monto.toLocaleString('es-AR')} de tu billetera` });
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
      User.findByPk(req.user.id, { attributes: ['id', 'saldo'], transaction: t }),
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
};
