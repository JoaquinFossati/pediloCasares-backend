const { Comercio, Categoria, Producto, VarianteProducto, User, Pedido, ReporteResena } = require('../models');
const { crearNotificacion } = require('../services/notificacion.service');
const { Op } = require('sequelize');
const { obtenerComisionGlobal, resolverComisionPorcentaje,
        obtenerCostoEnvioGlobal, resolverCostoEnvio } = require('../services/configuracion.service');
const { normalizarRedesSociales } = require('../utils/redesSociales');

// '' o null significa "heredar la comisión general de la plataforma".
const normalizarComision = (valor) => {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    const err = new Error('La comisión debe ser un número entre 0 y 100');
    err.status = 400;
    throw err;
  }
  return n;
};

// '' o null significa "heredar el costo de envío general de la plataforma".
const normalizarCostoEnvio = (valor) => {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0) {
    const err = new Error('El costo de envío debe ser un número mayor o igual a 0');
    err.status = 400;
    throw err;
  }
  return n;
};

const listar = async (req, res) => {
  try {
    const { todos } = req.query;
    const where = todos === 'true' ? {} : { estado: ['abierto', 'cerrado'] };
    const comercios = await Comercio.findAll({
      where,
      include: [{ model: User, as: 'propietario', attributes: ['id', 'nombre', 'email', 'telefono'] }],
      order: [['rating', 'DESC']],
    });
    const [comisionGlobal, costoEnvioGlobal] = await Promise.all([
      obtenerComisionGlobal(),
      obtenerCostoEnvioGlobal(),
    ]);
    comercios.forEach((c) => {
      c.setDataValue('comisionPorcentajeEfectivo', c.comisionPorcentaje ?? comisionGlobal);
      c.setDataValue('costoEnvioEfectivo', c.costoEnvio ?? costoEnvioGlobal);
    });
    res.json(comercios);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener comercios' });
  }
};

const obtener = async (req, res) => {
  try {
    const comercio = await Comercio.findByPk(req.params.id, {
      include: [
        { model: User, as: 'propietario', attributes: ['id', 'nombre', 'email', 'telefono'] },
        {
          model: Categoria, as: 'categorias',
          include: [{
            model: Producto, as: 'productos', where: { disponible: true }, required: false,
            include: [{ model: VarianteProducto, as: 'variantes', attributes: ['id', 'nombre', 'orden', 'precio'], order: [['orden', 'ASC']] }],
          }],
          order: [['orden', 'ASC']],
        },
      ],
    });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });
    comercio.setDataValue('comisionPorcentajeEfectivo', await resolverComisionPorcentaje(comercio));
    comercio.setDataValue('costoEnvioEfectivo', await resolverCostoEnvio(comercio));
    res.json(comercio);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener comercio' });
  }
};

const crear = async (req, res) => {
  try {
    const { nombre, descripcion, direccion, latitud, longitud, telefono,
            horarioApertura, horarioCierre, costoEnvio, comisionPorcentaje, zonaCobertura,
            redesSociales } = req.body;

    const usuarioId = req.user.rol === 'admin' ? (req.body.usuarioId || req.user.id) : req.user.id;

    const comercio = await Comercio.create({
      nombre, descripcion, direccion, latitud, longitud, telefono,
      horarioApertura, horarioCierre,
      costoEnvio: normalizarCostoEnvio(costoEnvio),
      comisionPorcentaje: normalizarComision(comisionPorcentaje),
      zonaCobertura, usuarioId,
      redesSociales: normalizarRedesSociales(redesSociales),
    });
    comercio.setDataValue('comisionPorcentajeEfectivo', await resolverComisionPorcentaje(comercio));
    comercio.setDataValue('costoEnvioEfectivo', await resolverCostoEnvio(comercio));
    res.status(201).json(comercio);
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Error al crear comercio' });
  }
};

const actualizar = async (req, res) => {
  try {
    const comercio = await Comercio.findByPk(req.params.id);
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    if (req.user.rol !== 'admin' && comercio.usuarioId !== req.user.id) {
      return res.status(403).json({ error: 'Sin permiso para editar este comercio' });
    }

    // El comerciante administra los datos del local. El admin solo puede
    // ajustar el costo de envío y la comisión; el resto lo ve en modo lectura.
    const camposComunes = ['nombre', 'descripcion', 'foto', 'logo', 'tipo', 'direccion', 'latitud', 'longitud',
                           'telefono', 'horarioApertura', 'horarioCierre', 'horariosSemana',
                           'colorFondo', 'colorTexto', 'colorAccento', 'redesSociales'];
    const campos = req.user.rol === 'admin'
      ? ['costoEnvio', 'comisionPorcentaje', 'redesSociales']
      : camposComunes;
    campos.forEach(c => {
      if (req.body[c] !== undefined) {
        if (c === 'comisionPorcentaje')        comercio[c] = normalizarComision(req.body[c]);
        else if (c === 'costoEnvio')           comercio[c] = normalizarCostoEnvio(req.body[c]);
        else if (c === 'redesSociales')        comercio[c] = normalizarRedesSociales(req.body[c]);
        else                                   comercio[c] = req.body[c];
      }
    });

    await comercio.save();
    comercio.setDataValue('comisionPorcentajeEfectivo', await resolverComisionPorcentaje(comercio));
    comercio.setDataValue('costoEnvioEfectivo', await resolverCostoEnvio(comercio));
    res.json(comercio);
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Error al actualizar comercio' });
  }
};

const cambiarEstado = async (req, res) => {
  try {
    const comercio = await Comercio.findByPk(req.params.id);
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    if (req.user.rol !== 'admin' && comercio.usuarioId !== req.user.id) {
      return res.status(403).json({ error: 'Sin permiso' });
    }

    const { estado } = req.body;
    const estadosValidos = req.user.rol === 'admin'
      ? ['abierto', 'cerrado', 'inactivo']
      : ['abierto', 'cerrado'];

    if (!estadosValidos.includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido' });
    }

    await comercio.update({ estado });
    res.json({ id: comercio.id, estado: comercio.estado });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al cambiar estado' });
  }
};

const eliminar = async (req, res) => {
  try {
    const comercio = await Comercio.findByPk(req.params.id);
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    await comercio.update({ estado: 'inactivo' });
    res.json({ message: 'Comercio desactivado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al eliminar comercio' });
  }
};

// Deja a todos los comercios heredando el costo de envío general.
const resetearCostosEnvio = async (req, res) => {
  try {
    const [afectados] = await Comercio.update(
      { costoEnvio: null },
      { where: { costoEnvio: { [Op.not]: null } } }
    );
    res.json({ afectados });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al limpiar los costos de envío propios' });
  }
};

// Deja a todos los comercios heredando la comisión general.
const resetearComisiones = async (req, res) => {
  try {
    const [afectados] = await Comercio.update(
      { comisionPorcentaje: null },
      { where: { comisionPorcentaje: { [Op.not]: null } } }
    );
    res.json({ afectados });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al limpiar las comisiones propias' });
  }
};

// Endpoint público: cantidad de comercios abiertos, deliverys en línea y clientes activos
// Calificaciones publicas de un comercio (con comentario opcional del cliente)
const calificaciones = async (req, res) => {
  try {
    const { id } = req.params;
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);
    const offset = parseInt(req.query.offset, 10) || 0;
    const { desde, hasta } = req.query;

    const comercio = await Comercio.findByPk(id, { attributes: ['id', 'nombre', 'rating', 'numCalificaciones'] });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const where = {
      comercioId: id,
      estado: 'entregado',
      calificacionComercio: { [Op.not]: null },
    };
    if (desde || hasta) {
      where.createdAt = {};
      if (desde) where.createdAt[Op.gte] = new Date(desde);
      if (hasta) {
        const hastaFin = new Date(hasta);
        hastaFin.setHours(23, 59, 59, 999);
        where.createdAt[Op.lte] = hastaFin;
      }
    }

    const { rows, count } = await Pedido.findAndCountAll({
      where,
      attributes: ['id', 'numeroPedido', 'calificacionComercio', 'comentarioCliente', 'createdAt'],
      include: [{ model: User, as: 'cliente', attributes: ['id', 'nombre'] }],
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    const resenas = rows.map(p => ({
      id: p.id,
      numeroPedido: p.numeroPedido,
      calificacion: p.calificacionComercio,
      comentario: p.comentarioCliente || '',
      fecha: p.createdAt,
      cliente: p.cliente?.nombre || 'Cliente',
    }));

    res.json({
      comercio: { id: comercio.id, nombre: comercio.nombre, rating: comercio.rating, numCalificaciones: comercio.numCalificaciones },
      resenas,
      total: count,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener calificaciones' });
  }
};

const stats = async (req, res) => {
  try {
    const hace15min = new Date(Date.now() - 15 * 60 * 1000);
    const [comerciosAbiertos, deliverysEnLinea, clientesActivos] = await Promise.all([
      Comercio.count({ where: { estado: 'abierto' } }),
      User.count({ where: { rol: 'delivery', enLinea: true } }),
      // Clientes que hicieron algún request en los últimos 15 minutos
      User.count({ where: { rol: 'cliente', ultimaActividad: { [Op.gte]: hace15min } } }),
    ]);
    res.json({ comerciosAbiertos, deliverysEnLinea, clientesActivos });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener estadísticas' });
  }
};


const reportarResena = async (req, res) => {
  try {
    const { pedidoId } = req.params;
    const motivo = String((req.body && req.body.motivo) || '').trim();
    if (!motivo) return res.status(400).json({ error: 'Indicá el motivo del reporte' });
    if (motivo.length > 500) return res.status(400).json({ error: 'El motivo es demasiado largo (máx. 500)' });

    const pedido = await Pedido.findByPk(pedidoId, {
      include: [
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'usuarioId'] },
        { model: User, as: 'cliente', attributes: ['id', 'nombre'] },
      ],
    });
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (!pedido.comercio || pedido.comercio.usuarioId !== req.user.id) {
      return res.status(403).json({ error: 'Sin permiso sobre esta reseña' });
    }
    if (!pedido.calificacionComercio && !pedido.comentarioCliente) {
      return res.status(400).json({ error: 'Este pedido no tiene una reseña para reportar' });
    }

    const existente = await ReporteResena.findOne({ where: { pedidoId, estado: 'pendiente' } });
    if (existente) return res.status(409).json({ error: 'Esta reseña ya tiene un reporte pendiente' });

    const reporte = await ReporteResena.create({
      pedidoId,
      comercioId: pedido.comercioId,
      reportadoPorId: req.user.id,
      motivo,
      estado: 'pendiente',
    });

    // Notificar a admins
    const admins = await User.findAll({ where: { rol: 'admin', estado: true }, attributes: ['id'] });
    const notifMsg = pedido.comercio.nombre + ' reportó un comentario de ' + ((pedido.cliente && pedido.cliente.nombre) || 'un cliente') + ' (pedido ' + pedido.numeroPedido + ').';
    await Promise.all(admins.map(a => crearNotificacion(a.id, {
      tipo: 'sistema',
      emoji: '🚩',
      titulo: 'Reseña reportada',
      mensaje: notifMsg,
      data: { tipo: 'reporte_resena', reporteId: reporte.id, pedidoId, comercioId: pedido.comercioId, screen: 'ReportesResenas' },
    })));

    res.status(201).json({ ok: true, reporte });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al reportar la reseña' });
  }
};

// Admin: listar reportes de resenas
const listarReportesResenas = async (req, res) => {
  try {
    const { estado } = req.query;
    const where = {};
    if (estado) where.estado = estado;
    const reportes = await ReporteResena.findAll({
      where,
      include: [
        { model: Pedido, as: 'pedido', attributes: ['id', 'numeroPedido', 'calificacionComercio', 'comentarioCliente', 'createdAt'], include: [{ model: User, as: 'cliente', attributes: ['id', 'nombre'] }] },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre'] },
        { model: User, as: 'reportadoPor', attributes: ['id', 'nombre', 'email'] },
        { model: User, as: 'resueltoPor', attributes: ['id', 'nombre'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: 200,
    });
    res.json(reportes);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al listar reportes' });
  }
};

// Admin: resolver reporte (eliminar comentario y/o calificacion, o descartar)
const resolverReporteResena = async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};
    const accion = body.accion;
    const nota = body.nota;
    const eliminarCalificacion = !!body.eliminarCalificacion;
    if (!['eliminar_comentario', 'descartar'].includes(accion)) {
      return res.status(400).json({ error: 'Acción inválida' });
    }

    const reporte = await ReporteResena.findByPk(id, {
      include: [
        { model: Pedido, as: 'pedido' },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'usuarioId'] },
      ],
    });
    if (!reporte) return res.status(404).json({ error: 'Reporte no encontrado' });
    if (reporte.estado !== 'pendiente') return res.status(409).json({ error: 'Este reporte ya fue resuelto' });

    if (accion === 'eliminar_comentario') {
      if (reporte.pedido) {
        const cambios = { comentarioCliente: null };
        if (eliminarCalificacion) {
          cambios.calificacionComercio = null;
          // tambien limpiamos calificacionDelivery? no: es del delivery, no del comentario reportado
        }
        await reporte.pedido.update(cambios);

        // Si se eliminó la calificación, recalcular rating del comercio
        if (eliminarCalificacion) {
          const calificados = await Pedido.findAll({
            where: { comercioId: reporte.comercioId, estado: 'entregado', calificacionComercio: { [Op.not]: null } },
            attributes: ['calificacionComercio'],
          });
          const num = calificados.length;
          const avg = num ? (calificados.reduce((s, p) => s + Number(p.calificacionComercio || 0), 0) / num) : 0;
          await Comercio.update({ rating: avg, numCalificaciones: num }, { where: { id: reporte.comercioId } });
        }
      }
      await reporte.update({
        estado: 'comentario_eliminado',
        resueltoPorId: req.user.id,
        resolucionNota: nota || (eliminarCalificacion ? 'Comentario y calificación eliminados' : null),
        resueltoAt: new Date(),
      });
    } else {
      await reporte.update({
        estado: 'descartado',
        resueltoPorId: req.user.id,
        resolucionNota: nota || null,
        resueltoAt: new Date(),
      });
    }

    // Notificar al comerciante
    if (reporte.comercio && reporte.comercio.usuarioId) {
      let msg;
      if (accion === 'eliminar_comentario' && eliminarCalificacion) {
        msg = 'Tu reporte sobre una reseña de "' + reporte.comercio.nombre + '" fue revisado y se eliminaron el comentario y la calificación.';
      } else if (accion === 'eliminar_comentario') {
        msg = 'Tu reporte sobre un comentario de "' + reporte.comercio.nombre + '" fue revisado y el comentario fue eliminado (la calificación se mantuvo).';
      } else {
        msg = 'Tu reporte sobre un comentario de "' + reporte.comercio.nombre + '" fue revisado y se decidió conservar el comentario.';
      }
      await crearNotificacion(reporte.comercio.usuarioId, {
        tipo: 'sistema',
        emoji: '✅',
        titulo: 'Reporte de reseña resuelto',
        mensaje: msg,
        data: { tipo: 'reporte_resena_resuelto', reporteId: reporte.id, pedidoId: reporte.pedidoId, accion, eliminarCalificacion, screen: 'Dashboard' },
      });
    }

    res.json({ ok: true, reporte });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al resolver el reporte' });
  }
};

module.exports = { listar, obtener, crear, actualizar, cambiarEstado, eliminar, stats, resetearCostosEnvio, resetearComisiones, calificaciones, reportarResena, listarReportesResenas, resolverReporteResena };
