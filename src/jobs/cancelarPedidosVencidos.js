const { Op } = require('sequelize');
const { Pedido, Comercio } = require('../models');
const { crearNotificacion } = require('../services/notificacion.service');

const INTERVALO_MS = 60 * 1000; // cada 60 segundos

async function cancelarVencidos(io) {
  try {
    const vencidos = await Pedido.findAll({
      where: {
        estado: 'pendiente',
        expiraEn: { [Op.lt]: new Date() },
      },
      include: [{ model: Comercio, as: 'comercio', attributes: ['usuarioId'] }],
    });

    for (const pedido of vencidos) {
      await pedido.update({ estado: 'cancelado' });

      if (io) {
        const payload = { pedidoId: pedido.id, numeroPedido: pedido.numeroPedido, estado: 'cancelado' };
        io.to(`pedido:${pedido.id}`).emit('pedido:estado-actualizado', payload);
        io.to(`user:${pedido.clienteId}`).emit('pedido:estado-actualizado', payload);
      }

      crearNotificacion(pedido.clienteId, {
        tipo: 'pedido',
        emoji: '❌',
        titulo: 'Pedido cancelado',
        mensaje: `Tu pedido #${pedido.numeroPedido} fue cancelado porque el comercio no respondió a tiempo.`,
        data: { pedidoId: pedido.id, screen: 'Tracking' },
      }).catch(console.error);
      if (pedido.comercio?.usuarioId) {
        crearNotificacion(pedido.comercio.usuarioId, {
          tipo: 'pedido',
          emoji: '⏰',
          titulo: 'Pedido cancelado por vencimiento',
          mensaje: `El pedido #${pedido.numeroPedido} se canceló automáticamente porque no fue aceptado a tiempo.`,
          data: { pedidoId: pedido.id, screen: 'Historial' },
        }).catch(console.error);
      }

      console.log(`[job] Pedido vencido cancelado: #${pedido.numeroPedido}`);
    }
  } catch (err) {
    console.error('[job] Error al cancelar pedidos vencidos:', err.message);
  }
}

function iniciarJob(io) {
  // Ejecutar inmediatamente al arrancar y luego cada 60s
  cancelarVencidos(io);
  setInterval(() => cancelarVencidos(io), INTERVALO_MS);
  console.log('[job] Cancelación automática de pedidos vencidos activa (cada 60s)');
}

module.exports = { iniciarJob };
