const { Op } = require('sequelize');
const { User, MovimientoWallet, Pedido, AdminSocio } = require('../models');
const { mover } = require('../services/wallet.service');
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

// POST /wallet/deposito  (solo delivery)
// Body: { monto }
const depositar = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const monto = parseFloat(req.body.monto);
    if (!monto || monto <= 0) {
      await t.rollback();
      return res.status(400).json({ error: 'El monto debe ser mayor a $0' });
    }

    const saldoNuevo = await mover(
      req.user.id,
      monto,
      'deposito',
      `Carga de saldo: $${monto.toLocaleString('es-AR')}`,
      null,
      t
    );

    await t.commit();
    res.json({ saldoNuevo, mensaje: `Se acreditaron $${monto.toLocaleString('es-AR')} a tu billetera` });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al cargar saldo' });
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
  depositar,
  retirar,
  configurarAlias,
  listarSocios,
  guardarSocio,
  eliminarSocio,
  retirarSocio,
};
