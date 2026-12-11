const {
  obtenerComisionGlobal,
  actualizarComisionGlobal,
  obtenerCostoEnvioGlobal,
  actualizarCostoEnvioGlobal,
} = require('../services/configuracion.service');

const obtener = async (req, res) => {
  try {
    const [comisionGlobal, costoEnvioGlobal] = await Promise.all([
      obtenerComisionGlobal(),
      obtenerCostoEnvioGlobal(),
    ]);
    res.json({ comisionGlobal, costoEnvioGlobal });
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

const actualizarCostoEnvio = async (req, res) => {
  try {
    const costoEnvioGlobal = await actualizarCostoEnvioGlobal(req.body.costoEnvioGlobal);
    res.json({ costoEnvioGlobal });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Costo de envío inválido' });
  }
};

module.exports = { obtener, actualizarComision, actualizarCostoEnvio };
