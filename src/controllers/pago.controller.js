const { Preference, Payment } = require('mercadopago');
const { Pedido, Comercio } = require('../models');
const { crearNotificacion } = require('../services/notificacion.service');
const { getIO } = require('../config/socketInstance');
const { acreditarPagoAdmin, acreditarPagoAdicionalAdmin } = require('../services/wallet.service');
const { acreditarRecarga } = require('../services/recarga.service');
const { getMPClient } = require('../utils/mpClient');
const { validarFirmaMP } = require('../utils/mercadoPago');
const { parsearReferencia } = require('../utils/recargas');
const { round2 } = require('../utils/money');
const sequelize = require('../config/database');

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── POST /pagos/mp/preferencia ─────────────────────────────────────────────
// Cliente pide el link de pago para su pedido (se llama desde PedidoConfirmadoScreen)
const crearPreferencia = async (req, res) => {
  const { pedidoId } = req.body;
  const clienteId    = req.user.id;

  // Pago automático con MercadoPago deshabilitado: la comisión de MP supera
  // la comisión de la plataforma. Los pedidos se pagan por transferencia manual.
  return res.status(410).json({
    error: 'El pago automático con MercadoPago está deshabilitado. Transferí al alias/CBU y avisá desde la app.',
  });

  try {
    const pedido = await Pedido.findOne({ where: { id: pedidoId, clienteId } });
    if (!pedido)                          return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.billetera !== 'mercadopago') return res.status(400).json({ error: 'Este pedido no usa MercadoPago' });
    if (pedido.pagoEstado === 'pagado')   return res.status(400).json({ error: 'El pedido ya fue pagado' });

    const client     = getMPClient();
    const preference = new Preference(client);

    const webhookUrl = process.env.MP_WEBHOOK_URL ||
      `${process.env.BASE_URL}/api/pagos/mp/webhook`;

    const response = await preference.create({
      body: {
        items: [{
          id:          pedido.id,
          title:       'Pedido - Pintó',
          quantity:    1,
          unit_price:  parseFloat(pedido.total),
          currency_id: 'ARS',
        }],
        external_reference:   pedido.id,
        notification_url:     webhookUrl,
        back_urls: {
          success: webhookUrl.replace('/webhook', '/back?status=approved'),
          failure: webhookUrl.replace('/webhook', '/back?status=rejected'),
          pending: webhookUrl.replace('/webhook', '/back?status=pending'),
        },
        auto_return: 'approved',
      },
    });

    // Guardar el ID de la preferencia en el pedido
    await pedido.update({ mpPreferenciaId: response.id });

    res.json({
      preferenceId:     response.id,
      initPoint:        response.init_point,         // producción
      sandboxInitPoint: response.sandbox_init_point,  // testing
    });
  } catch (err) {
    // Log completo para diagnóstico
    console.error('[MP] crearPreferencia error:', JSON.stringify({
      message: err.message,
      status:  err.status,
      cause:   err.cause,
      error:   err.error,
    }, null, 2));
    const detail = err.cause?.message || err.error || err.message || 'Error desconocido';
    res.status(500).json({ error: `No se pudo generar el link de pago: ${detail}` });
  }
};

// ── POST /pagos/mp/webhook ─────────────────────────────────────────────────
// Recibe notificaciones IPN/Webhook de MercadoPago (sin autenticación)
const webhook = async (req, res) => {
  // MercadoPago puede mandar el id en el body o en el query string.
  const dataId = req.query['data.id'] ?? req.body?.data?.id;
  const firmaValida = validarFirmaMP({
    xSignature: req.headers['x-signature'],
    xRequestId: req.headers['x-request-id'],
    dataId,
    secret:     process.env.MP_WEBHOOK_SECRET,
  });

  if (firmaValida === false) {
    console.warn('[MP] Webhook rechazado: firma inválida');
    return res.status(401).json({ error: 'Firma inválida' });
  }

  if (firmaValida === null) {
    // Sin secret configurado no se puede validar. En producción se rechaza para
    // no aceptar pagos falsos; en desarrollo se permite para poder probar.
    if (process.env.NODE_ENV === 'production') {
      console.error('[MP] MP_WEBHOOK_SECRET no configurado: webhook rechazado en producción');
      return res.status(503).json({ error: 'Webhook no configurado' });
    }
    console.warn('[MP] MP_WEBHOOK_SECRET no configurado: validación de firma omitida en desarrollo');
  }

  // Respondemos 200 INMEDIATAMENTE para que MP no reintente
  res.sendStatus(200);

  try {
    const { type, data, action } = req.body;

    // Sólo nos importan los eventos de pago aprobado/rechazado
    if (type !== 'payment' && action !== 'payment.updated' && action !== 'payment.created') return;

    const paymentId = data?.id;
    if (!paymentId) return;

    const client     = getMPClient();
    const paymentApi = new Payment(client);
    const payment    = await paymentApi.get({ id: paymentId });

    if (!payment?.external_reference) return;

    const referencia = parsearReferencia(payment.external_reference);
    const status     = payment.status; // 'approved' | 'rejected' | 'pending' | 'in_process'

    // Carga de saldo de billetera: sólo acredita si el pago fue aprobado.
    if (referencia.tipo === 'recarga') {
      if (status === 'approved') {
        try {
          await acreditarRecarga(referencia.id, payment); // idempotente
          console.log(`[MP] Recarga ${referencia.id} acreditada en la billetera`);
        } catch (recargaErr) {
          console.error('[MP] Error al acreditar recarga:', recargaErr.message);
        }
      }
      return;
    }

    const pedidoId = referencia.id;
    if (referencia.tipo !== 'pedido' || !pedidoId) return;

    const pedido = await Pedido.findByPk(pedidoId);
    if (!pedido) return;

    let nuevoEstado = 'pendiente';
    if (status === 'approved') nuevoEstado = 'pagado';
    else if (status === 'rejected' || status === 'cancelled') nuevoEstado = 'rechazado';

    await pedido.update({
      pagoEstado:  nuevoEstado,
      mpPaymentId: String(paymentId),
    });

    console.log(`[MP] Pedido ${pedidoId} → pagoEstado: ${nuevoEstado} (status MP: ${status})`);

    // Cuando el pago es aprobado: acreditar el total al admin (standby) y notificar
    if (nuevoEstado === 'pagado') {
      // Recargar pedido para tener pagoAcreditadoAdmin actualizado
      const pedidoActualizado = await Pedido.findByPk(pedidoId);
      try {
        await acreditarPagoAdmin(pedidoActualizado); // idempotente
        console.log(`[MP] Pago #${pedidoId} acreditado en wallet admin (standby)`);
      } catch (walletErr) {
        console.error('[MP] Error al acreditar pago en wallet:', walletErr.message);
      }

      const io = getIO();
      if (io) {
        io.to(`user:${pedido.comercioId}`).emit('pago:confirmado', {
          pedidoId,
          numeroPedido: pedido.numeroPedido,
        });
        io.to(`user:${pedido.clienteId}`).emit('pago:confirmado', { pedidoId });
      }
    }
  } catch (err) {
    console.error('[MP] webhook error:', err.message || err);
  }
};

// ── GET /pagos/mp/back ──────────────────────────────────────────────────────
// Back URL de MP después de pagar en el browser (solo informativo)
const back = (req, res) => {
  res.json({ ok: true, message: 'Volvé a la app para ver el estado de tu pedido.' });
};

// ── GET /pagos/info-cuenta ───────────────────────────────────────────────────
// Datos bancarios para transferencias manuales. Salen del entorno del backend,
// nunca del bundle de la app.
const infoCuenta = (req, res) => {
  res.json({
    alias:   process.env.CUENTA_ALIAS   || null,
    cbu:     process.env.CUENTA_CBU     || null,
    titular: process.env.CUENTA_TITULAR || null,
    banco:   process.env.CUENTA_BANCO   || null,
  });
};

// ── PATCH /pagos/:pedidoId/informar-transferencia ───────────────────────────
// Cliente avisa que ya transfirió. El pedido queda "informado" para que el
// comerciante/admin verifique el ingreso en la cuenta y confirme el pago.
const informarTransferencia = async (req, res) => {
  const { pedidoId } = req.params;
  const clienteId    = req.user.id;

  try {
    const pedido = await Pedido.findOne({ where: { id: pedidoId, clienteId } });
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.metodoPago !== 'transferencia') {
      return res.status(400).json({ error: 'Este pedido no es por transferencia' });
    }
    if (pedido.pagoEstado === 'pagado') {
      return res.json({ ok: true, pagoEstado: 'pagado' });
    }

    const yaInformado = pedido.pagoEstado === 'informado';

    await pedido.update({
      pagoEstado: 'informado',
      montoInformado: parseFloat(pedido.total) || 0,
    });

    const comercio = await Comercio.findByPk(pedido.comercioId, { attributes: ['usuarioId'] });
    const io = getIO();
    if (io && comercio?.usuarioId) {
      io.to(`user:${comercio.usuarioId}`).emit('pago:informado', {
        pedidoId: pedido.id,
        numeroPedido: pedido.numeroPedido,
      });
    }
    if (!yaInformado && comercio?.usuarioId) {
      const monto = parseFloat(pedido.total) || 0;
      crearNotificacion(comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '💳',
        titulo: 'Transferencia informada',
        mensaje: `El cliente informó que transfirió $${monto.toLocaleString('es-AR')} del pedido #${pedido.numeroPedido}. Revisá el comprobante y confirmá el pago.`,
        data: { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);
    }

    res.json({ ok: true, pagoEstado: 'informado' });
  } catch (err) {
    console.error('[pago] informarTransferencia error:', err.message || err);
    res.status(500).json({ error: 'No se pudo informar la transferencia' });
  }
};

// ── PATCH /pagos/:pedidoId/confirmar ─────────────────────────────────────
// Comerciante o admin confirma un pago manual (transferencia bancaria)
const confirmarManual = async (req, res) => {
  const { pedidoId } = req.params;
  const { rol, id: userId } = req.user;
  const t = await sequelize.transaction();

  try {
    let where = { id: pedidoId };
    if (rol !== 'admin') {
      // Comerciante: sólo puede confirmar pedidos de su propio comercio
      const comercio = await Comercio.findOne({
        where: { usuarioId: userId },
        attributes: ['id'],
        transaction: t,
      });
      if (!comercio) {
        await t.rollback();
        return res.status(403).json({ error: 'No tenés un comercio' });
      }
      where = { id: pedidoId, comercioId: comercio.id };
    }

    const pedido = await Pedido.findOne({ where, transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.metodoPago === 'efectivo') {
      await t.rollback();
      return res.status(400).json({ error: 'El pago en efectivo no necesita confirmación' });
    }
    if (pedido.pagoEstado === 'pagado') {
      await t.rollback();
      return res.status(400).json({ error: 'El pago ya fue confirmado' });
    }
    if (pedido.estado === 'cancelado') {
      await t.rollback();
      return res.status(400).json({ error: 'El pedido está cancelado' });
    }

    const totalActual = parseFloat(pedido.total) || 0;
    const montoPagadoPrevio = parseFloat(pedido.montoPagado) || 0;
    const montoInformadoPrevio = parseFloat(pedido.montoInformado) || 0;
    let montoRecibido;

    // Acreditar en standby al admin (misma transacción que confirma el pago):
    // - primer pago: lo realmente recibido. Si el cliente ya había informado un
    //   monto mayor (pedido editado a la baja), se acredita ese monto y la
    //   devolución pendiente lo descuenta cuando el admin la paga.
    // - pago adicional por edición: solo la diferencia que todavía no estaba acreditada.
    if (pedido.pagoAcreditadoAdmin) {
      const diferencia = round2(totalActual - montoPagadoPrevio);
      if (diferencia > 0) {
        await acreditarPagoAdicionalAdmin(pedido, diferencia, t);
      }
      montoRecibido = round2(montoPagadoPrevio + Math.max(0, diferencia));
    } else {
      montoRecibido = round2(Math.max(totalActual, montoInformadoPrevio));
      await acreditarPagoAdmin(pedido, montoRecibido, t);
    }

    await pedido.update({
      pagoEstado: 'pagado',
      montoPagado: montoRecibido,
      montoInformado: montoRecibido,
    }, { transaction: t });

    await t.commit();

    crearNotificacion(pedido.clienteId, {
      tipo: 'pedido',
      emoji: '✅',
      titulo: 'Pago confirmado',
      mensaje: 'Confirmaron tu pago.',
      data: { pedidoId: pedido.id, screen: 'Tracking' },
    }).catch(console.error);

    const io = getIO();
    if (io) {
      io.to(`user:${pedido.clienteId}`).emit('pago:confirmado', { pedidoId });
    }

    res.json({ ok: true, pagoEstado: 'pagado' });
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('[pago] confirmarManual error:', err.message || err);
    res.status(500).json({ error: 'Error al confirmar el pago' });
  }
};

// ── PATCH /pagos/:pedidoId/rechazar ─────────────────────────────────────
// Admin rechaza / anula un pago
const rechazarManual = async (req, res) => {
  const { pedidoId } = req.params;

  try {
    const pedido = await Pedido.findByPk(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.pagoEstado === 'pagado') {
      return res.status(400).json({ error: 'El pago ya fue confirmado; si corresponde, gestioná una devolución.' });
    }

    await pedido.update({ pagoEstado: 'rechazado', montoInformado: 0 });
    crearNotificacion(pedido.clienteId, {
      tipo: 'pedido',
      emoji: '❌',
      titulo: 'Pago rechazado',
      mensaje: 'El pago de tu pedido fue rechazado. Transferí nuevamente y compartí el comprobante.',
      data: { pedidoId: pedido.id, screen: 'Tracking' },
    }).catch(console.error);
    res.json({ ok: true, pagoEstado: 'rechazado' });
  } catch (err) {
    console.error('[pago] rechazarManual error:', err.message || err);
    res.status(500).json({ error: 'Error al rechazar el pago' });
  }
};

module.exports = { crearPreferencia, webhook, back, infoCuenta, informarTransferencia, confirmarManual, rechazarManual };
