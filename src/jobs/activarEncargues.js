const { Op } = require('sequelize');
const { Pedido, Comercio, User } = require('../models');
const { crearNotificacion } = require('../services/notificacion.service');

const INTERVALO_MS = 60 * 1000;

async function activarEncargues(io) {
  try {
    const ahora = new Date();
    const encargues = await Pedido.findAll({
      where: {
        estado: 'programado',
        programadoPara: { [Op.lte]: ahora },
      },
      include: [
        { model: Comercio, as: 'comercio', attributes: ['id', 'usuarioId'] },
      ],
    });

    for (const pedido of encargues) {
      const expiraEn = new Date(Date.now() + 5 * 60 * 1000);
      await pedido.update({ estado: 'pendiente', expiraEn });

      if (io) {
        io.to(`user:${pedido.comercio.usuarioId}`).emit('pedido:nuevo', {
          pedidoId: pedido.id,
          numeroPedido: pedido.numeroPedido,
          total: pedido.total,
        });
        io.to(`pedido:${pedido.id}`).emit('pedido:estado-actualizado', { pedidoId: pedido.id, estado: 'pendiente' });
        io.to(`user:${pedido.clienteId}`).emit('pedido:estado-actualizado', { pedidoId: pedido.id, estado: 'pendiente' });
      }

      crearNotificacion(pedido.comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '🗓️',
        titulo: 'Nuevo encargue',
        mensaje: `Pedido #${pedido.numeroPedido} · $${pedido.total}`,
        data: { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);

      crearNotificacion(pedido.clienteId, {
        tipo: 'pedido',
        emoji: '🗓️',
        titulo: 'Encargue activado',
        mensaje: `Tu pedido #${pedido.numeroPedido} fue enviado al comercio.`,
        data: { pedidoId: pedido.id, screen: 'Tracking' },
      }).catch(console.error);

      console.log(`[job] Encargue activado: #${pedido.numeroPedido}`);
    }
  } catch (err) {
    console.error('[job] Error al activar encargues:', err.message);
  }
}

function iniciarJob(io) {
  activarEncargues(io);
  setInterval(() => activarEncargues(io), INTERVALO_MS);
  console.log('[job] Activación automática de encargues activa (cada 60s)');
}

module.exports = { iniciarJob };
