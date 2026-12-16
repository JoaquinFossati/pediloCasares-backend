const { Expo } = require('expo-server-sdk');

const expo = new Expo();

async function sendPush(tokens, title, body, data = {}) {
  const valid = (Array.isArray(tokens) ? tokens : [tokens])
    .filter(t => t && Expo.isExpoPushToken(t));
  if (!valid.length) return;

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

  for (const chunk of chunks) {
    try {
      const tickets = await expo.sendPushNotificationsAsync(chunk);
      (tickets || []).forEach((ticket, i) => {
        if (ticket.status === 'error') {
          console.error('[push] Error al enviar a', valid[i], '-', ticket.message || ticket.details?.error || JSON.stringify(ticket.details));
        }
      });
    } catch (err) {
      console.error('[push] Push error:', err.message || err);
    }
  }
}

module.exports = { sendPush };
