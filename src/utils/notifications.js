const { Expo } = require('expo-server-sdk');

const expo = new Expo();

async function sendPush(tokens, title, body, data = {}) {
  const raw = (Array.isArray(tokens) ? tokens : [tokens]).filter(Boolean);
  if (!raw.length) return { sent: 0, error: 'Sin token de notificación registrado' };

  const valid = raw.filter(t => Expo.isExpoPushToken(t));
  if (!valid.length) return { sent: 0, error: 'El token guardado no es un ExpoPushToken válido' };

  const messages = valid.map(to => ({
    to,
    sound: 'default',
    title,
    body,
    data,
    priority: 'high',
    channelId: 'default',
  }));
  const chunks = expo.chunkPushNotifications(messages);
  const allTickets = [];

  for (const chunk of chunks) {
    try {
      const tickets = await expo.sendPushNotificationsAsync(chunk);
      (tickets || []).forEach((ticket, i) => {
        allTickets.push(ticket);
        if (ticket.status === 'error') {
          console.error('[push] Error al enviar a', valid[i], '-', ticket.message || ticket.details?.error || JSON.stringify(ticket.details));
        }
      });
    } catch (err) {
      console.error('[push] Push error:', err.message || err);
      return { sent: 0, error: err.message || String(err), tickets: allTickets };
    }
  }

  const firstError = allTickets.find(t => t.status === 'error');
  if (firstError) {
    return {
      sent: 0,
      error: firstError.message || firstError.details?.error || 'Expo Push rechazó el envío',
      details: firstError.details || null,
      tickets: allTickets,
    };
  }
  return { sent: allTickets.length, tickets: allTickets };
}

module.exports = { sendPush };
