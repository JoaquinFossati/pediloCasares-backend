const { Notificacion, User } = require('../models');
const { sendPush } = require('../utils/notifications');

// GET /notificaciones — lista las últimas 50 del usuario
const listar = async (req, res) => {
  try {
    const notifs = await Notificacion.findAll({
      where:  { usuarioId: req.user.id },
      order:  [['createdAt', 'DESC']],
      limit:  50,
    });
    res.json(notifs);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener notificaciones' });
  }
};

// GET /notificaciones/no-leidas — devuelve el contador de no leídas
const contarNoLeidas = async (req, res) => {
  try {
    const count = await Notificacion.count({
      where: { usuarioId: req.user.id, leido: false },
    });
    res.json({ count });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al contar notificaciones' });
  }
};

// PATCH /notificaciones/:id/leer — marca una como leída
const marcarLeida = async (req, res) => {
  try {
    await Notificacion.update(
      { leido: true },
      { where: { id: req.params.id, usuarioId: req.user.id } }
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al marcar notificación' });
  }
};

// PATCH /notificaciones/leer-todo — marca todas como leídas
const marcarTodasLeidas = async (req, res) => {
  try {
    await Notificacion.update(
      { leido: true },
      { where: { usuarioId: req.user.id, leido: false } }
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al marcar notificaciones' });
  }
};

// POST /notificaciones/test-push — envía una notificación de prueba al usuario actual
// y devuelve el error real de Expo/FCM si falla (útil para diagnosticar).
const testPush = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id, { attributes: ['id', 'fcmToken'] });
    if (!user?.fcmToken) {
      return res.status(400).json({
        error: 'Tu usuario no tiene token de notificación guardado. Cerrá sesión, volvé a entrar y aceptá el permiso de notificaciones.',
      });
    }
    const result = await sendPush(
      user.fcmToken,
      '🔔 Prueba de notificación',
      'Si ves esto, las notificaciones de Pintó funcionan correctamente.',
      { test: true, screen: 'Notificaciones' }
    );
    if (result.error) {
      return res.status(502).json({
        error: result.error,
        details: result.details || null,
        tokenPreview: `${String(user.fcmToken).slice(0, 28)}...`,
      });
    }
    res.json({ ok: true, sent: result.sent });
  } catch (err) {
    console.error('[notif] testPush error:', err.message || err);
    res.status(500).json({ error: err.message || 'Error al enviar notificación de prueba' });
  }
};

module.exports = { listar, contarNoLeidas, marcarLeida, marcarTodasLeidas, testPush };
