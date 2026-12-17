const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const controller = require('../controllers/configuracion.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');

// La comisión general es pública (la app la usa para mostrar totales).
router.get('/', controller.obtener);

// Cartel de Servicio técnico: lectura pública (lo usa la app cliente),
// configuración solo admin desde su perfil.
router.get('/servicio-tecnico', controller.obtenerServicioTecnico);
router.put('/servicio-tecnico', authenticate, authorize('admin'), controller.actualizarServicioTecnico);

// Solo el admin puede cambiarla.
router.put(
  '/comision',
  authenticate,
  authorize('admin'),
  body('comisionGlobal').isFloat({ min: 0, max: 100 }),
  validate,
  controller.actualizarComision
);

// Costo de envío general; cada comercio puede pisarlo con el suyo.
router.put(
  '/costo-envio',
  authenticate,
  authorize('admin'),
  body('costoEnvioGlobal').isFloat({ min: 0 }),
  validate,
  controller.actualizarCostoEnvio
);

module.exports = router;
