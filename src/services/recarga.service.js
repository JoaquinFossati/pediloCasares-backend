const { Preference, Payment } = require('mercadopago');
const sequelize = require('../config/database');
const { RecargaBilletera, User } = require('../models');
const { getMPClient } = require('../utils/mpClient');
const { getIO } = require('../config/socketInstance');
const { mover } = require('./wallet.service');
const { crearNotificacion } = require('./notificacion.service');
const {
  referenciaDeRecarga,
  elegirPagoAprobado,
  montoCoincide,
} = require('../utils/recargas');

/**
 * URL pública del webhook. MercadoPago no puede llamar a una IP de red local,
 * así que en desarrollo (BASE_URL = http://192.168...) devolvemos null y la
 * acreditación se resuelve consultando el pago (ver sincronizarRecarga).
 */
const urlWebhookPublica = () => {
  const url = process.env.MP_WEBHOOK_URL
    || (process.env.BASE_URL ? `${process.env.BASE_URL}/api/pagos/mp/webhook` : null);
  return url && url.startsWith('https://') ? url : null;
};

const formatearMonto = (monto) => Number(monto).toLocaleString('es-AR');

/**
 * Crea una intención de carga y la preferencia de pago en MercadoPago.
 * Todavía NO acredita saldo: eso pasa cuando el pago es aprobado.
 */
const crearPreferenciaRecarga = async ({ usuario, monto }) => {
  const recarga = await RecargaBilletera.create({
    usuarioId: usuario.id,
    monto,
    estado: 'pendiente',
  });

  try {
    const preference = new Preference(getMPClient());

    const body = {
      items: [{
        id: recarga.id,
        title: 'Carga de saldo - Pintó',
        description: `Carga de saldo de ${usuario.nombre}`,
        quantity: 1,
        unit_price: Number(monto),
        currency_id: 'ARS',
      }],
      external_reference: referenciaDeRecarga(recarga.id),
      metadata: {
        tipo: 'recarga',
        recargaId: recarga.id,
        usuarioId: usuario.id,
      },
    };

    const webhookUrl = urlWebhookPublica();
    if (webhookUrl) {
      body.notification_url = webhookUrl;
      body.back_urls = {
        success: webhookUrl.replace('/webhook', '/back?status=approved'),
        failure: webhookUrl.replace('/webhook', '/back?status=rejected'),
        pending: webhookUrl.replace('/webhook', '/back?status=pending'),
      };
      body.auto_return = 'approved';
    }

    const response = await preference.create({ body });
    await recarga.update({ mpPreferenciaId: response.id });

    return { recarga, preference: response };
  } catch (err) {
    // No dejamos una recarga huérfana si MercadoPago no pudo crear la preferencia.
    await recarga.update({ estado: 'cancelada' }).catch(() => {});
    throw err;
  }
};

/**
 * Acredita el saldo de una recarga aprobada.
 *
 * Idempotente y seguro ante concurrencia: bloquea la fila de la recarga y,
 * si ya estaba aprobada, no vuelve a sumar saldo. Además verifica que el
 * monto cobrado por MercadoPago coincida con el monto de la carga.
 */
const acreditarRecarga = async (recargaId, pago = {}) => {
  let resultado;
  const t = await sequelize.transaction();

  try {
    const recarga = await RecargaBilletera.findByPk(recargaId, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!recarga) {
      const err = new Error('Recarga no encontrada');
      err.status = 404;
      throw err;
    }

    if (recarga.estado === 'aprobada') {
      const usuario = await User.findByPk(recarga.usuarioId, {
        attributes: ['saldo'],
        transaction: t,
      });
      resultado = {
        estado: 'aprobada',
        yaAcreditada: true,
        saldo: parseFloat(usuario.saldo),
        recarga,
      };
      await t.commit();
    } else {
      if (
        pago.transaction_amount !== undefined
        && pago.transaction_amount !== null
        && !montoCoincide(recarga.monto, pago.transaction_amount)
      ) {
        const err = new Error('El monto pagado no coincide con el monto de la carga');
        err.status = 409;
        throw err;
      }

      const saldoNuevo = await mover(
        recarga.usuarioId,
        parseFloat(recarga.monto),
        'deposito',
        `Carga de saldo MercadoPago: $${formatearMonto(recarga.monto)}`,
        null,
        t
      );

      await recarga.update({
        estado: 'aprobada',
        mpPaymentId: pago.id ? String(pago.id) : recarga.mpPaymentId,
      }, { transaction: t });

      resultado = {
        estado: 'aprobada',
        yaAcreditada: false,
        saldo: saldoNuevo,
        recarga,
      };
      await t.commit();
    }
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }

  // Avisamos en vivo sólo la primera vez que se acredita.
  if (!resultado.yaAcreditada) {
    const io = getIO();
    if (io) {
      io.to(`user:${resultado.recarga.usuarioId}`).emit('billetera:recarga', {
        recargaId: resultado.recarga.id,
        monto: parseFloat(resultado.recarga.monto),
        saldo: resultado.saldo,
      });
    }
    const monto = parseFloat(resultado.recarga.monto);
    crearNotificacion(resultado.recarga.usuarioId, {
      tipo: 'billetera',
      emoji: '💰',
      titulo: 'Saldo acreditado',
      mensaje: `Se acreditaron $${monto.toLocaleString('es-AR')} a tu billetera.`,
      data: { screen: 'Billetera' },
    }).catch(console.error);
  }

  return resultado;
};

/**
 * Consulta MercadoPago y acredita si el pago ya fue aprobado.
 * Es el camino que se usa en desarrollo, donde el webhook no puede llegar
 * a una IP local.
 */
const sincronizarRecarga = async (recarga) => {
  if (recarga.estado === 'aprobada') {
    const usuario = await User.findByPk(recarga.usuarioId, { attributes: ['saldo'] });
    return {
      estado: 'aprobada',
      yaAcreditada: true,
      saldo: parseFloat(usuario.saldo),
      recarga,
    };
  }

  const paymentApi = new Payment(getMPClient());
  const busqueda = await paymentApi.search({
    options: {
      external_reference: referenciaDeRecarga(recarga.id),
      sort: 'date_created',
      criteria: 'desc',
    },
  });

  const pago = elegirPagoAprobado(busqueda?.results);
  if (!pago) {
    return { estado: recarga.estado, saldo: null, recarga };
  }

  return acreditarRecarga(recarga.id, pago);
};

module.exports = {
  crearPreferenciaRecarga,
  acreditarRecarga,
  sincronizarRecarga,
  urlWebhookPublica,
};
