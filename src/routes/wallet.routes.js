const express = require('express');
const router  = express.Router();
const { authenticate, authorize } = require('../middleware/auth.middleware');
const walletController = require('../controllers/wallet.controller');

router.get('/mi-billetera',  authenticate, authorize('admin', 'comerciante', 'delivery'), walletController.miBilletera);
router.post('/retiro',       authenticate, authorize('admin', 'comerciante', 'delivery'), walletController.retirar);

// Carga de saldo autoservicio con MercadoPago (delivery y comerciante).
// Sólo se acredita contra un pago real confirmado por MP.
router.post('/recargas',     authenticate, authorize('comerciante', 'delivery'), walletController.crearRecarga);
router.get('/recargas/:id',  authenticate, authorize('comerciante', 'delivery'), walletController.estadoRecarga);

// El cliente también puede configurar su alias/CBU para recibir devoluciones.
router.patch('/alias',       authenticate, authorize('admin', 'comerciante', 'delivery', 'cliente'), walletController.configurarAlias);

router.get('/admin/resumen',       authenticate, authorize('admin'), walletController.resumenAdmin);
router.post('/admin/ajuste',       authenticate, authorize('admin'), walletController.ajuste);
router.get('/admin/socios',        authenticate, authorize('admin'), walletController.listarSocios);
router.post('/admin/socios',       authenticate, authorize('admin'), walletController.guardarSocio);
router.delete('/admin/socios/:id', authenticate, authorize('admin'), walletController.eliminarSocio);
router.post('/admin/retiro-socio', authenticate, authorize('admin'), walletController.retirarSocio);

// Solicitudes de retiro manual de comerciantes/deliverys
router.get('/admin/retiros',                authenticate, authorize('admin'), walletController.listarRetirosAdmin);
router.get('/admin/retiros/:id',             authenticate, authorize('admin'), walletController.obtenerRetiroAdmin);
router.patch('/admin/retiros/:id/pagar',    authenticate, authorize('admin'), walletController.pagarRetiro);
router.patch('/admin/retiros/:id/rechazar', authenticate, authorize('admin'), walletController.rechazarRetiro);

module.exports = router;
