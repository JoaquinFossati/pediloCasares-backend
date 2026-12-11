const {
  obtenerComisionGlobal,
  actualizarComisionGlobal,
} = require('../services/configuracion.service');

const obtener = async (req, res) => {
  try {
    const comisionGlobal = await obtenerComisionGlobal();
    res.json({ comisionGlobal });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener la configuración' });
  }
};

const actualizarComision = async (req, res) => {
  try {
    const comisionGlobal = await actualizarComisionGlobal(req.body.comisionGlobal);
    res.json({ comisionGlobal });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Comisión inválida' });
  }
};

module.exports = { obtener, actualizarComision };
