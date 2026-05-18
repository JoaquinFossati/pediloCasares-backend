const express = require('express');
const router  = express.Router();
const cuponController = require('../controllers/cupon.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');

// Cliente: validar código (antes de /:id para evitar conflicto)
router.post('/validar', authenticate, authorize('cliente'), cuponController.validar);

// Comerciante: gestión
router.get('/',              authenticate, authorize('comerciante', 'admin'), cuponController.listar);
router.post('/',             authenticate, authorize('comerciante', 'admin'), cuponController.crear);
router.patch('/:id/toggle',  authenticate, authorize('comerciante', 'admin'), cuponController.toggleActivo);
router.delete('/:id',        authenticate, authorize('comerciante', 'admin'), cuponController.eliminar);

module.exports = router;
