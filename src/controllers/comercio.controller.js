const { Comercio, Categoria, Producto, VarianteProducto, User, Pedido } = require('../models');
const { Op } = require('sequelize');
const { obtenerComisionGlobal, resolverComisionPorcentaje,
        obtenerCostoEnvioGlobal, resolverCostoEnvio } = require('../services/configuracion.service');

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
            horarioApertura, horarioCierre, costoEnvio, comisionPorcentaje, zonaCobertura } = req.body;

    const usuarioId = req.user.rol === 'admin' ? (req.body.usuarioId || req.user.id) : req.user.id;

    const comercio = await Comercio.create({
      nombre, descripcion, direccion, latitud, longitud, telefono,
      horarioApertura, horarioCierre,
      costoEnvio: normalizarCostoEnvio(costoEnvio),
      comisionPorcentaje: normalizarComision(comisionPorcentaje),
      zonaCobertura, usuarioId,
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
                           'colorFondo', 'colorTexto', 'colorAccento'];
    const campos = req.user.rol === 'admin'
      ? ['costoEnvio', 'comisionPorcentaje']
      : camposComunes;
    campos.forEach(c => {
      if (req.body[c] !== undefined) {
        if (c === 'comisionPorcentaje')        comercio[c] = normalizarComision(req.body[c]);
        else if (c === 'costoEnvio')           comercio[c] = normalizarCostoEnvio(req.body[c]);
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

module.exports = { listar, obtener, crear, actualizar, cambiarEstado, eliminar, stats, resetearCostosEnvio, resetearComisiones };
