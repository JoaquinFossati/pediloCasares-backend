const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const controller = require('../controllers/configuracion.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');

// La comisión general es pública (la app la usa para mostrar totales).
router.get('/', controller.obtener);

// Solo el admin puede cambiarla.
router.put(
  '/comision',
  authenticate,
  authorize('admin'),
  body('comisionGlobal').isFloat({ min: 0, max: 100 }),
  validate,
  controller.actualizarComision
);

module.exports = router;
