const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth.middleware');
const devolucionController = require('../controllers/devolucion.controller');

// Cliente: solicita una devolución con motivo obligatorio
router.post('/solicitar',             authenticate, authorize('cliente'), devolucionController.solicitarCliente);

// Rutas de administradores
router.get('/admin',                  authenticate, authorize('admin'), devolucionController.listarAdmin);
router.get('/admin/:id',              authenticate, authorize('admin'), devolucionController.obtenerAdmin);
router.patch('/admin/:id/aceptar',    authenticate, authorize('admin'), devolucionController.aceptarAdmin);
router.patch('/admin/:id/pagar',      authenticate, authorize('admin'), devolucionController.pagarAdmin);
router.patch('/admin/:id/rechazar',   authenticate, authorize('admin'), devolucionController.rechazarAdmin);
router.patch('/admin/:id/alias',      authenticate, authorize('admin'), devolucionController.actualizarAliasAdmin);

module.exports = router;
