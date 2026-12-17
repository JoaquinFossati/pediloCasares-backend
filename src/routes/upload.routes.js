const express = require('express');
const multer  = require('multer');
const { v2: cloudinary } = require('cloudinary');
const { Readable } = require('stream');
const router  = express.Router();
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { Pedido, Comercio } = require('../models');
const { crearNotificacion } = require('../services/notificacion.service');
const { getIO } = require('../config/socketInstance');
const { comprobantesDePedido } = require('../services/devolucion.service');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key:    process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Guardamos en memoria (no en disco)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/jpeg|jpg|png|webp/.test(file.mimetype)) return cb(null, true);
    cb(new Error('Solo se permiten imágenes (jpg, png, webp)'));
  },
});

// Sube el buffer a Cloudinary y devuelve la URL segura
const subirACloudinary = (buffer, folder) => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: `pedilo-casares/${folder}`, transformation: [{ quality: 'auto', fetch_format: 'auto' }] },
      (error, result) => {
        if (error) return reject(error);
        resolve(result.secure_url);
      }
    );
    Readable.from(buffer).pipe(stream);
  });
};

const handleUpload = (folder) => async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se recibió ningún archivo' });
    const url = await subirACloudinary(req.file.buffer, folder);
    res.json({ url });
  } catch (err) {
    console.error('[UPLOAD ERROR]', JSON.stringify(err));
    res.status(500).json({ error: err.message || err.error || 'Error al subir imagen' });
  }
};

router.post('/producto', authenticate, authorize('comerciante', 'admin'), upload.single('foto'), handleUpload('productos'));
router.post('/comercio', authenticate, authorize('comerciante', 'admin'), upload.single('foto'), handleUpload('comercios'));

// Cliente sube el comprobante de transferencia de su pedido.
// Queda guardado en el pedido para que el comerciante y el admin puedan verlo.
router.post('/comprobante', authenticate, authorize('cliente'), upload.single('comprobante'), async (req, res) => {
  try {
    const pedidoId = req.body?.pedidoId;
    if (!pedidoId) return res.status(400).json({ error: 'Falta el pedido' });
    if (!req.file) return res.status(400).json({ error: 'No se recibió ningún comprobante' });

    const pedido = await Pedido.findOne({ where: { id: pedidoId, clienteId: req.user.id } });
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.metodoPago !== 'transferencia') {
      return res.status(400).json({ error: 'Este pedido no es por transferencia' });
    }
    if (['entregado', 'cancelado'].includes(pedido.estado)) {
      return res.status(400).json({ error: 'El pedido ya no admite comprobantes' });
    }

    const url = await subirACloudinary(req.file.buffer, 'comprobantes');

    const total = parseFloat(pedido.total) || 0;
    const montoPagado = parseFloat(pedido.montoPagado) || 0;
    const montoComprobante = Math.max(0, Math.round((total - montoPagado) * 100) / 100);

    const comprobantesPrevios = comprobantesDePedido(pedido);
    const comprobantes = [...comprobantesPrevios.filter((u) => u !== url), url];

    const updates = {
      comprobanteUrl: url,
      comprobantes,
      comprobanteMonto: montoComprobante,
      comprobanteAt: new Date(),
    };
    if (pedido.pagoEstado !== 'pagado') {
      updates.pagoEstado = 'informado';
      updates.montoInformado = total;
    }
    await pedido.update(updates);
    const pedidoActualizado = await Pedido.findByPk(pedido.id);

    // Avisar al comerciante que llegó un comprobante
    const comercio = await Comercio.findByPk(pedido.comercioId, { attributes: ['id', 'usuarioId', 'nombre'] });
    const io = getIO();
    if (comercio?.usuarioId) {
      crearNotificacion(comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '🧾',
        titulo: 'Comprobante recibido',
        mensaje: `El cliente compartió el comprobante del pedido #${pedido.numeroPedido}`,
        data: { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);

      if (io) {
        io.to(`user:${comercio.usuarioId}`).emit('comprobante:subido', {
          pedidoId: pedido.id,
          numeroPedido: pedido.numeroPedido,
        });
        io.to(`pedido:${pedido.id}`).emit('pedido:actualizado', { pedidoId: pedido.id });
      }
    }

    // Avisar al cliente que su comprobante fue compartido correctamente
    crearNotificacion(pedido.clienteId, {
      tipo: 'pedido',
      emoji: '🧾',
      titulo: 'Comprobante enviado',
      mensaje: `Tu comprobante del pedido #${pedido.numeroPedido} fue compartido con el comerciante.`,
      data: { pedidoId: pedido.id, screen: 'PedidoConfirmado' },
    }).catch(console.error);

    if (io) {
      io.to(`user:${pedido.clienteId}`).emit('comprobante:subido', {
        pedidoId: pedido.id,
        numeroPedido: pedido.numeroPedido,
        comprobanteUrl: url,
        comprobanteMonto: montoComprobante,
        pagoEstado: pedidoActualizado?.pagoEstado || pedido.pagoEstado,
      });
      io.to(`user:${pedido.clienteId}`).emit('pedido:actualizado', { pedidoId: pedido.id });
    }

    res.json({
      ok: true,
      comprobanteUrl: url,
      comprobantes,
      comprobanteMonto: montoComprobante,
      pagoEstado: pedidoActualizado?.pagoEstado || pedido.pagoEstado,
    });
  } catch (err) {
    console.error('[UPLOAD COMPROBANTE ERROR]', err.message || err);
    res.status(500).json({ error: err.message || 'Error al subir el comprobante' });
  }
});

module.exports = router;
