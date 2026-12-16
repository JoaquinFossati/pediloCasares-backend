const express = require('express');
const router  = express.Router();
const pagoController = require('../controllers/pago.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');

// ── MercadoPago ───────────────────────────────────────────────────────────────
// Webhook IPN — sin auth, MP llama directamente desde sus servidores
router.post('/mp/webhook', pagoController.webhook);

// Back URL tras el pago en browser (sin auth, informativo)
router.get('/mp/back', pagoController.back);

// Datos bancarios para transferencias (salen del entorno del backend)
router.get('/info-cuenta', authenticate, pagoController.infoCuenta);

// Cliente: crear preferencia de pago MP para un pedido suyo
router.post('/mp/preferencia', authenticate, authorize('cliente'), pagoController.crearPreferencia);

// ── Pagos manuales ─────────────────────────────────────────────────────────
// Cliente avisa que ya hizo la transferencia manual
router.patch('/:pedidoId/informar-transferencia', authenticate, authorize('cliente'), pagoController.informarTransferencia);

// Comerciante/admin confirma que recibió la transferencia
router.patch('/:pedidoId/confirmar', authenticate, authorize('comerciante', 'admin'), pagoController.confirmarManual);

// Admin rechaza/anula un pago
router.patch('/:pedidoId/rechazar', authenticate, authorize('admin'), pagoController.rechazarManual);

module.exports = router;
