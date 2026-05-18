const { Cupon, Comercio } = require('../models');

/* ── Comerciante: listar sus cupones ─────────────────────────────── */
const listar = async (req, res) => {
  try {
    const comercio = await Comercio.findOne({ where: { usuarioId: req.user.id } });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const cupones = await Cupon.findAll({
      where: { comercioId: comercio.id },
      order: [['createdAt', 'DESC']],
    });
    res.json(cupones);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al listar cupones' });
  }
};

/* ── Comerciante: crear cupón ────────────────────────────────────── */
const crear = async (req, res) => {
  try {
    const comercio = await Comercio.findOne({ where: { usuarioId: req.user.id } });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const { codigo, descripcion, tipo, valor, minimoCompra, usosMaximos, fechaVencimiento } = req.body;
    const codigoUpper = String(codigo).toUpperCase().trim();

    const existe = await Cupon.findOne({ where: { codigo: codigoUpper, comercioId: comercio.id } });
    if (existe) return res.status(409).json({ error: 'Ya existe un cupón con ese código en tu comercio' });

    const cupon = await Cupon.create({
      codigo:           codigoUpper,
      descripcion:      descripcion || null,
      tipo,
      valor:            parseFloat(valor),
      comercioId:       comercio.id,
      minimoCompra:     minimoCompra  ? parseFloat(minimoCompra)  : null,
      usosMaximos:      usosMaximos   ? parseInt(usosMaximos)     : null,
      fechaVencimiento: fechaVencimiento || null,
    });
    res.status(201).json(cupon);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al crear cupón' });
  }
};

/* ── Comerciante: activar / desactivar ───────────────────────────── */
const toggleActivo = async (req, res) => {
  try {
    const comercio = await Comercio.findOne({ where: { usuarioId: req.user.id } });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const cupon = await Cupon.findOne({ where: { id: req.params.id, comercioId: comercio.id } });
    if (!cupon) return res.status(404).json({ error: 'Cupón no encontrado' });

    await cupon.update({ activo: !cupon.activo });
    res.json(cupon);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al actualizar cupón' });
  }
};

/* ── Comerciante: eliminar cupón ─────────────────────────────────── */
const eliminar = async (req, res) => {
  try {
    const comercio = await Comercio.findOne({ where: { usuarioId: req.user.id } });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const cupon = await Cupon.findOne({ where: { id: req.params.id, comercioId: comercio.id } });
    if (!cupon) return res.status(404).json({ error: 'Cupón no encontrado' });

    await cupon.destroy();
    res.json({ message: 'Cupón eliminado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al eliminar cupón' });
  }
};

/* ── Cliente: validar y calcular descuento ───────────────────────── */
const validar = async (req, res) => {
  try {
    const { codigo, comercioId, subtotal } = req.body;
    if (!codigo || !comercioId) return res.status(400).json({ error: 'Faltan datos' });

    const codigoUpper = String(codigo).toUpperCase().trim();
    const cupon = await Cupon.findOne({
      where: { codigo: codigoUpper, comercioId, activo: true },
    });

    if (!cupon) return res.status(404).json({ error: 'Cupón inválido o no disponible para este comercio' });

    if (cupon.fechaVencimiento && new Date() > new Date(cupon.fechaVencimiento)) {
      return res.status(400).json({ error: 'Este cupón está vencido' });
    }

    if (cupon.usosMaximos !== null && cupon.usosActuales >= cupon.usosMaximos) {
      return res.status(400).json({ error: 'Este cupón ya alcanzó su límite de usos' });
    }

    const sub = parseFloat(subtotal) || 0;
    if (cupon.minimoCompra !== null && sub < parseFloat(cupon.minimoCompra)) {
      return res.status(400).json({
        error: `El subtotal mínimo para este cupón es $${parseFloat(cupon.minimoCompra).toLocaleString('es-AR')}`,
      });
    }

    let descuento = 0;
    if (cupon.tipo === 'porcentaje') {
      descuento = Math.round(sub * parseFloat(cupon.valor) / 100 * 100) / 100;
    } else {
      descuento = Math.min(parseFloat(cupon.valor), sub);
    }

    res.json({
      cuponId:     cupon.id,
      codigo:      cupon.codigo,
      tipo:        cupon.tipo,
      valor:       cupon.valor,
      descuento,
      descripcion: cupon.descripcion,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al validar cupón' });
  }
};

module.exports = { listar, crear, toggleActivo, eliminar, validar };
