const { Op } = require('sequelize');
const sequelize = require('../config/database');
const { Pedido, DetallePedido, Producto, Comercio, User, VarianteProducto, Cupon, SolicitudDevolucion } = require('../models');
const { sendPush } = require('../utils/notifications');
const { acreditarPagoAdmin, distribuirPedido, distribuirRetiroOnline, distribuirRetiroEfectivo, debitarDevolucionAdmin } = require('../services/wallet.service');
const { crearNotificacion } = require('../services/notificacion.service');
const { sincronizarSolicitudDevolucion, marcarSolicitudPagadaPorPedido } = require('../services/devolucion.service');
const { calcularComision, calcularTotalPedido, calcularEfectivoARendir } = require('../utils/money');
const { resolverComisionPorcentaje, resolverCostoEnvio } = require('../services/configuracion.service');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const generarCodigo = () => String(Math.floor(1000 + Math.random() * 9000));

const haversineMetros = (lat1, lon1, lat2, lon2) => {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Genera número de pedido único: CS-2024-XXXXX
const generarNumeroPedido = () => {
  const year = new Date().getFullYear();
  const random = Math.floor(10000 + Math.random() * 90000);
  return `CS-${year}-${random}`;
};

const ESTADOS_ACTIVOS = ['pendiente', 'preparando', 'listo', 'en_entrega'];

// Transiciones válidas de estado
const TRANSICIONES = {
  pendiente:   { siguiente: 'preparando', cancelable: true },
  preparando:  { siguiente: 'listo',      cancelable: true },
  listo:       { siguiente: 'en_entrega', cancelable: false },
  en_entrega:  { siguiente: 'entregado',  cancelable: false },
  entregado:   { siguiente: null,         cancelable: false },
  cancelado:   { siguiente: null,         cancelable: false },
};

// Quién puede cambiar a qué estado
const PERMISOS_ESTADO = {
  preparando: ['comerciante', 'admin'],
  listo:      ['comerciante', 'admin'],
  en_entrega: ['delivery', 'admin'],
  entregado:  ['delivery', 'admin', 'comerciante'],
  cancelado:  ['cliente', 'comerciante', 'admin'],
};

const crear = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { comercioId, items, direccionEntrega, latitudEntrega, longitudEntrega, metodoPago, billetera, notas, tipoEntrega = 'delivery', programadoPara, forzar, cuponCodigo } = req.body;
    const clienteId = req.user.id;

    // Validar comercio abierto
    const comercio = await Comercio.findByPk(comercioId);
    if (!comercio || comercio.estado !== 'abierto') {
      await t.rollback();
      return res.status(400).json({ error: 'El comercio no está disponible' });
    }

    // Validar zona de cobertura (solo delivery con coordenadas)
    if (tipoEntrega === 'delivery' && latitudEntrega != null && longitudEntrega != null && comercio.latitud != null && comercio.longitud != null) {
      const distancia = haversineMetros(comercio.latitud, comercio.longitud, latitudEntrega, longitudEntrega);
      const zonaMax = comercio.zonaCobertura || 5000;
      if (distancia > zonaMax) {
        await t.rollback();
        return res.status(400).json({ error: `Tu dirección está fuera de la zona de cobertura (máx ${Math.round(zonaMax / 1000)} km)` });
      }
    }

    // Validar que el cliente no tenga pedido activo en este comercio (salvo que fuerce)
    const pedidoActivo = await Pedido.findOne({
      where: { clienteId, comercioId, estado: { [Op.in]: ESTADOS_ACTIVOS } },
    });
    if (pedidoActivo && !forzar) {
      await t.rollback();
      return res.status(409).json({
        error: 'Ya tenés un pedido activo en este comercio',
        pedidoActivoId: pedidoActivo.id,
        pedidoActivoEstado: pedidoActivo.estado,
      });
    }

    // Validar productos y calcular subtotal
    let subtotal = 0;
    const detallesData = [];
    for (const item of items) {
      const producto = await Producto.findOne({
        where: { id: item.productoId, comercioId, disponible: true },
      });
      if (!producto) {
        await t.rollback();
        return res.status(400).json({ error: `Producto ${item.productoId} no disponible` });
      }
      let itemSubtotal;
      let precioUnitario;

      if (producto.precioVariable && item.variantes?.length) {
        // Calcular desde los precios individuales de cada variante en la DB
        const variantesDB = await VarianteProducto.findAll({ where: { productoId: producto.id } });
        const precioMap = {};
        variantesDB.forEach(v => { precioMap[v.id] = parseFloat(v.precio) || 0; });
        itemSubtotal = item.variantes.reduce((sum, v) => sum + (precioMap[v.varianteId] || 0) * v.cantidad, 0);
        precioUnitario = itemSubtotal;
      } else {
        itemSubtotal = parseFloat(producto.precio) * item.cantidad;
        precioUnitario = parseFloat(producto.precio);
      }

      subtotal += itemSubtotal;
      detallesData.push({
        productoId: producto.id,
        nombreProducto: producto.nombre,
        cantidad: item.cantidad,
        precioUnitario,
        subtotal: itemSubtotal,
        tiempoPreparacion: producto.tiempoPreparacion || null,
        variantes: item.variantes || null,
        observaciones: item.observaciones?.trim() || null,
      });
    }

    const costoEnvio = tipoEntrega === 'retiro' ? 0 : await resolverCostoEnvio(comercio);
    const expiraEn   = new Date(Date.now() + 5 * 60 * 1000);

    // Aplicar cupón si se proporcionó
    let descuento = 0;
    let cuponId   = null;
    if (cuponCodigo) {
      const cupon = await Cupon.findOne({
        where: { codigo: String(cuponCodigo).toUpperCase().trim(), comercioId, activo: true },
      });
      if (cupon) {
        const ahora       = new Date();
        const vigente     = !cupon.fechaVencimiento || ahora <= new Date(cupon.fechaVencimiento);
        const conUsos     = cupon.usosMaximos === null || cupon.usosActuales < cupon.usosMaximos;
        const cumpleMin   = !cupon.minimoCompra || subtotal >= parseFloat(cupon.minimoCompra);
        if (vigente && conUsos && cumpleMin) {
          descuento = cupon.tipo === 'porcentaje'
            ? Math.round(subtotal * parseFloat(cupon.valor) / 100 * 100) / 100
            : Math.min(parseFloat(cupon.valor), subtotal);
          cuponId = cupon.id;
        }
      }
    }

    const comisionPct = await resolverComisionPorcentaje(comercio);
    const comision = calcularComision(subtotal, comisionPct);
    const total = calcularTotalPedido({
      subtotal,
      costoEnvio,
      descuento,
      comision,
    });

    const pedido = await Pedido.create({
      clienteId,
      comercioId,
      direccionEntrega,
      ...(latitudEntrega  != null ? { latitudEntrega }  : {}),
      ...(longitudEntrega != null ? { longitudEntrega } : {}),
      subtotal,
      costoEnvio,
      descuento,
      comision,
      cuponId,
      total,
      metodoPago,
      billetera:    billetera || null,
      pagoEstado:   metodoPago === 'efectivo' ? null : 'pendiente',
      notas,
      tipoEntrega,
      programadoPara: programadoPara ? new Date(programadoPara) : null,
      numeroPedido: generarNumeroPedido(),
      estado: programadoPara ? 'programado' : 'pendiente',
      expiraEn: programadoPara ? null : expiraEn,
      codigoRetiro:  generarCodigo(),
      codigoEntrega: generarCodigo(),
    }, { transaction: t });

    await DetallePedido.bulkCreate(
      detallesData.map(d => ({ ...d, pedidoId: pedido.id })),
      { transaction: t }
    );

    await t.commit();

    // Registrar uso del cupón (fuera de la transacción para no bloquear)
    if (cuponId) {
      Cupon.increment('usosActuales', { where: { id: cuponId } }).catch(console.error);
    }

    const pedidoCompleto = await Pedido.findByPk(pedido.id, {
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'direccion'] },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
      ],
    });

    // Notificar al comerciante en tiempo real
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${comercio.usuarioId}`).emit('pedido:nuevo', {
        pedidoId: pedidoCompleto.id,
        numeroPedido: pedidoCompleto.numeroPedido,
        total: pedidoCompleto.total,
      });
    }

    // Notificación al comerciante (in-app + push en un solo envío)
    const esProgramado = !!pedidoCompleto.programadoPara;
    const mensajePedido = esProgramado
      ? `Pedido #${pedidoCompleto.numeroPedido} para el ${new Date(pedidoCompleto.programadoPara).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
      : `${pedidoCompleto.cliente?.nombre || 'Cliente'} — #${pedidoCompleto.numeroPedido} · $${pedidoCompleto.total}`;
    crearNotificacion(comercio.usuarioId, {
      tipo:    'pedido',
      emoji:   esProgramado ? '🗓️' : '🛒',
      titulo:  esProgramado ? 'Nuevo encargue' : 'Nuevo pedido',
      mensaje: mensajePedido,
      data:    { pedidoId: pedidoCompleto.id, screen: esProgramado ? 'Historial' : 'PedidosActivos' },
    }).catch(console.error);

    res.status(201).json(pedidoCompleto);
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al crear pedido' });
  }
};

const obtener = async (req, res) => {
  try {
    const pedido = await Pedido.findByPk(req.params.id, {
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'direccion', 'telefono', 'latitud', 'longitud'] },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
        { model: User, as: 'delivery', attributes: ['id', 'nombre', 'telefono', 'foto', 'rating'] },
      ],
    });
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });

    // Solo puede ver su propio pedido (o admin, o el comerciante dueño del comercio)
    const { id, rol } = req.user;
    const esPropio = pedido.clienteId === id || pedido.deliveryId === id;
    const esComerciantePropietario = rol === 'comerciante' && pedido.comercio?.usuarioId === id;
    if (rol !== 'admin' && !esPropio && !esComerciantePropietario) {
      return res.status(403).json({ error: 'Sin permiso' });
    }

    // Última devolución del pedido (para mostrar estado en seguimiento/pago)
    let devolucion = null;
    try {
      const ultima = await SolicitudDevolucion.findOne({
        where: { pedidoId: pedido.id },
        order: [['createdAt', 'DESC']],
      });
      if (ultima) {
        devolucion = {
          id: ultima.id,
          estado: ultima.estado,
          monto: parseFloat(ultima.monto) || 0,
          motivo: ultima.motivo || null,
          origen: ultima.origen || null,
          aliasCliente: ultima.aliasCliente || null,
          aceptadaEn: ultima.aceptadaEn,
          pagadaEn: ultima.pagadaEn,
          createdAt: ultima.createdAt,
        };
      }
    } catch {}

    res.json({ ...pedido.toJSON(), devolucion });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener pedido' });
  }
};

const listarMisPedidos = async (req, res) => {
  try {
    const { estado, limit = 20, offset = 0 } = req.query;
    const where = { clienteId: req.user.id };
    if (estado) where.estado = estado;

    const pedidos = await Pedido.findAndCountAll({
      where,
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'foto', 'comisionPorcentaje'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: parseInt(limit),
      offset: parseInt(offset),
    });

    // Adjuntar la última devolución de cada pedido (el frontend la usa para
    // mostrar el estado y ocultar el botón "Solicitar devolución").
    const ids = pedidos.rows.map(p => p.id);
    const ultimas = new Map();
    if (ids.length) {
      const devs = await SolicitudDevolucion.findAll({
        where: { pedidoId: { [Op.in]: ids } },
        order: [['createdAt', 'DESC']],
      });
      for (const d of devs) {
        if (!ultimas.has(d.pedidoId)) ultimas.set(d.pedidoId, d);
      }
    }
    const rows = pedidos.rows.map(p => {
      const d = ultimas.get(p.id);
      return {
        ...p.toJSON(),
        devolucion: d ? {
          id: d.id,
          estado: d.estado,
          monto: parseFloat(d.monto) || 0,
          motivo: d.motivo || null,
          aliasCliente: d.aliasCliente || null,
          aceptadaEn: d.aceptadaEn,
          pagadaEn: d.pagadaEn,
          createdAt: d.createdAt,
        } : null,
      };
    });
    res.json({ count: pedidos.count, rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
};

const listarPedidosComercio = async (req, res) => {
  try {
    const { comercioId } = req.params;
    const { estado } = req.query;

    const comercio = await Comercio.findByPk(comercioId);
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    if (req.user.rol !== 'admin' && comercio.usuarioId !== req.user.id) {
      return res.status(403).json({ error: 'Sin permiso' });
    }

    const where = { comercioId };
    if (estado) {
      where.estado = { [Op.in]: estado.split(',') };
    } else {
      where.estado = { [Op.in]: ESTADOS_ACTIVOS };
    }

    const pedidos = await Pedido.findAll({
      where,
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
        { model: User, as: 'delivery', attributes: ['id', 'nombre', 'telefono'] },
      ],
      order: [['createdAt', 'DESC']],
    });
    res.json(pedidos);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener pedidos del comercio' });
  }
};

const listarPedidosDelivery = async (req, res) => {
  try {
    const { estado, limit = 20, offset = 0 } = req.query;
    const where = { deliveryId: req.user.id };
    if (estado) where.estado = { [Op.in]: estado.split(',') };

    const pedidos = await Pedido.findAndCountAll({
      where,
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'direccion', 'telefono'] },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: parseInt(limit),
      offset: parseInt(offset),
    });
    res.json(pedidos);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener entregas' });
  }
};

const cambiarEstado = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { estado, motivoCancelacion } = req.body;
    const { id: userId, rol } = req.user;

    const pedido = await Pedido.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    // Verificar permiso para este estado
    const rolesPermitidos = PERMISOS_ESTADO[estado];
    if (!rolesPermitidos || !rolesPermitidos.includes(rol)) {
      await t.rollback();
      return res.status(403).json({ error: 'No podés cambiar a ese estado' });
    }

    // Validar transición válida
    const transicion = TRANSICIONES[pedido.estado];
    const esCancelacion = estado === 'cancelado';
    // Retiro: se salta "en_entrega", va directo listo → entregado
    const esRetiroDirecto = estado === 'entregado' && pedido.tipoEntrega === 'retiro' && pedido.estado === 'listo';
    if (!esCancelacion && !esRetiroDirecto && transicion.siguiente !== estado) {
      await t.rollback();
      return res.status(400).json({ error: `No se puede pasar de "${pedido.estado}" a "${estado}"` });
    }
    if (esCancelacion && !transicion.cancelable) {
      await t.rollback();
      return res.status(400).json({ error: 'Este pedido ya no se puede cancelar' });
    }

    // Validaciones específicas por rol
    if (rol === 'comerciante') {
      const comercio = await Comercio.findByPk(pedido.comercioId);
      if (comercio.usuarioId !== userId) {
        await t.rollback();
        return res.status(403).json({ error: 'Sin permiso sobre este pedido' });
      }
      // Comerciante solo puede marcar "entregado" en pedidos de retiro
      if (estado === 'entregado' && pedido.tipoEntrega !== 'retiro') {
        await t.rollback();
        return res.status(403).json({ error: 'Solo el delivery puede confirmar la entrega a domicilio' });
      }
    }

    // Retiro: verificar código del cliente antes de marcar entregado
    if (estado === 'entregado' && pedido.tipoEntrega === 'retiro') {
      const { codigoVerificacion } = req.body;
      if (!codigoVerificacion || String(pedido.codigoEntrega) !== String(codigoVerificacion)) {
        await t.rollback();
        return res.status(400).json({ error: 'Código de verificación incorrecto' });
      }
    }
    if (rol === 'delivery' && pedido.deliveryId !== userId) {
      await t.rollback();
      return res.status(403).json({ error: 'Este pedido no es tuyo' });
    }
    if (rol === 'cliente' && pedido.clienteId !== userId) {
      await t.rollback();
      return res.status(403).json({ error: 'Este pedido no es tuyo' });
    }

    // Retiro por transferencia: no se puede entregar sin el pago confirmado
    if (
      estado === 'entregado' &&
      pedido.tipoEntrega === 'retiro' &&
      pedido.metodoPago === 'transferencia' &&
      pedido.pagoEstado !== 'pagado'
    ) {
      await t.rollback();
      return res.status(400).json({
        error: 'El pago aún no fue confirmado. Confirmá la transferencia antes de marcar el retiro como entregado.',
      });
    }

    const updates = { estado };
    if (estado === 'entregado') updates.horaEntregaReal = new Date();
    if (estado === 'cancelado' && motivoCancelacion) updates.motivoCancelacion = motivoCancelacion;

    // Si se cancela un pedido por transferencia ya pagado/informado, queda
    // una devolución pendiente al cliente para que el admin la resuelva.
    const motivoCancelacionTxt = typeof motivoCancelacion === 'string' ? motivoCancelacion.trim() : '';
    const reembolsoCancelacion =
      estado === 'cancelado' &&
      pedido.metodoPago === 'transferencia' &&
      ['pagado', 'informado'].includes(pedido.pagoEstado)
        ? parseFloat(pedido.total) || 0
        : 0;

    // Si el cliente cancela un pedido que genera devolución, debe dejar el motivo.
    if (reembolsoCancelacion > 0 && rol === 'cliente' && !motivoCancelacionTxt) {
      await t.rollback();
      return res.status(400).json({ error: 'Contá el motivo de la devolución' });
    }
    if (motivoCancelacionTxt.length > 600) {
      await t.rollback();
      return res.status(400).json({ error: 'El motivo es demasiado largo (máx. 600 caracteres)' });
    }

    let solicitudCancelacion = null;
    if (reembolsoCancelacion > 0) updates.reembolsoPendiente = reembolsoCancelacion;
    if (estado === 'cancelado' && motivoCancelacionTxt) updates.motivoCancelacion = motivoCancelacionTxt;

    await pedido.update(updates, { transaction: t });

    // Crear/actualizar la solicitud de devolución en la bandeja del admin
    if (reembolsoCancelacion > 0) {
      const syncCancelacion = await sincronizarSolicitudDevolucion({
        pedido,
        monto: reembolsoCancelacion,
        motivo: motivoCancelacionTxt || 'Cancelación del pedido',
        origen: 'cancelacion',
        transaction: t,
      });
      solicitudCancelacion = syncCancelacion.solicitud;
    }

    await t.commit();

    // Distribución de fondos en retiros (sin delivery)
    if (estado === 'entregado' && pedido.tipoEntrega === 'retiro') {
      const pedidoConComercio = await Pedido.findByPk(pedido.id, {
        include: [{ model: Comercio, as: 'comercio', attributes: ['id', 'usuarioId', 'comisionPorcentaje'] }],
      });
      const comisionPct = await resolverComisionPorcentaje(pedidoConComercio.comercio);
      const esLegado    = pedidoConComercio.comision === null || pedidoConComercio.comision === undefined;
      const comision    = esLegado
        ? parseFloat((parseFloat(pedido.subtotal) * comisionPct / 100).toFixed(2))
        : parseFloat(pedidoConComercio.comision);
      const comercianteNet = esLegado
        ? parseFloat((parseFloat(pedido.subtotal) - comision).toFixed(2))
        : parseFloat(pedido.subtotal);

      if (pedido.metodoPago === 'efectivo') {
        // Comerciante cobró en mano → solo debe la comisión al admin
        try {
          await distribuirRetiroEfectivo(pedidoConComercio);
          crearNotificacion(pedidoConComercio.comercio.usuarioId, {
            tipo:    'wallet',
            emoji:   '💸',
            titulo:  'Comisión descontada',
            mensaje: `-$${comision.toFixed(2)} por pedido #${pedido.numeroPedido} (retiro efectivo)`,
            data:    { screen: 'Billetera' },
          }).catch(console.error);
        } catch (walletErr) {
          console.error('[wallet] Fallo en distribución retiro efectivo:', walletErr.message);
        }
      } else {
        // Transferencia/online → admin recibió el pago, distribuye al comerciante
        try {
          await distribuirRetiroOnline(pedidoConComercio);
          crearNotificacion(pedidoConComercio.comercio.usuarioId, {
            tipo:    'wallet',
            emoji:   '💰',
            titulo:  'Pago acreditado',
            mensaje: `+$${comercianteNet.toFixed(2)} por pedido #${pedido.numeroPedido} (retiro online)`,
            data:    { screen: 'Billetera' },
          }).catch(console.error);
        } catch (walletErr) {
          console.error('[wallet] Fallo en distribución retiro online:', walletErr.message);
        }
      }
    }

    // Notificar en tiempo real
    const io = req.app.get('io');
    if (io) {
      const payload = { pedidoId: pedido.id, numeroPedido: pedido.numeroPedido, estado: pedido.estado };

      // Sala del pedido (tracking)
      io.to(`pedido:${pedido.id}`).emit('pedido:estado-actualizado', payload);

      // Sala personal del cliente
      io.to(`user:${pedido.clienteId}`).emit('pedido:estado-actualizado', payload);

      // Cuando pasa a "listo" y es delivery, notificar a los repartidores
      if (estado === 'listo' && pedido.tipoEntrega === 'delivery') {
        io.emit('pedido:nuevo-disponible', { pedidoId: pedido.id });
      }
    }

    // Avisar a repartidores disponibles cuando el pedido está listo
    if (estado === 'listo' && pedido.tipoEntrega === 'delivery') {
      const deliverys = await User.findAll({
        where: { rol: 'delivery', enLinea: true, fcmToken: { [Op.not]: null } },
        attributes: ['fcmToken'],
      });
      sendPush(deliverys.map(d => d.fcmToken), '📦 Nuevo pedido disponible', `Hay un pedido listo para retirar cerca tuyo.`, { pedidoId: pedido.id, screen: 'Disponibles' });
    }

    // Notificación al cliente (in-app + push en un solo envío)
    // Los mensajes al cliente nunca incluyen el número/ID del pedido.
    const NOTIF_CLIENTE = {
      preparando: { emoji: '👨‍🍳', titulo: 'Pedido en preparación', mensaje: 'Tu pedido está en preparación' },
      listo:      { emoji: pedido.tipoEntrega === 'retiro' ? '✅' : '⏳', titulo: pedido.tipoEntrega === 'retiro' ? 'Listo para retirar' : 'Pedido listo', mensaje: pedido.tipoEntrega === 'retiro' ? 'Tu pedido está listo para retirar en el local' : 'Tu pedido está esperando al repartidor' },
      en_entrega: { emoji: '🛵', titulo: 'En camino', mensaje: 'Tu pedido ya va en camino' },
      entregado:  { emoji: '🎉', titulo: '¡Pedido entregado!', mensaje: 'Tu pedido fue entregado.' },
      cancelado:  { emoji: '❌', titulo: 'Pedido cancelado', mensaje: `Tu pedido fue cancelado${motivoCancelacion ? ': ' + motivoCancelacion : ''}` },
    };
    const notifCfg = NOTIF_CLIENTE[estado];
    if (notifCfg) {
      crearNotificacion(pedido.clienteId, { tipo: 'pedido', ...notifCfg, data: { pedidoId: pedido.id, screen: 'Tracking' } }).catch(console.error);
    }

    // Avisar al comerciante (y admin) cuando se cancela un pedido
    if (estado === 'cancelado') {
      try {
        const comercioPedido = await Comercio.findByPk(pedido.comercioId, { attributes: ['id', 'usuarioId', 'nombre'] });
        const clientePedido = await User.findByPk(pedido.clienteId, { attributes: ['nombre'] });
        const quien = rol === 'cliente' ? `El cliente ${clientePedido?.nombre || ''}`.trim() : 'Se';
        const motivoTxt = motivoCancelacion ? `: ${motivoCancelacion}` : '';
        const reembolsoTxt = reembolsoCancelacion > 0
          ? ` Hay que devolver $${reembolsoCancelacion.toLocaleString('es-AR')} al cliente.`
          : '';
        // Al comerciante NO se le informa el monto a devolver: la devolución
        // la gestiona y paga el administrador.
        const mensajeComercio = `${quien} canceló el pedido #${pedido.numeroPedido}${motivoTxt}.`;
        const mensajeAdmin = `${mensajeComercio}${reembolsoTxt}`;
        const tituloComercio = 'Pedido cancelado';
        const tituloAdmin = reembolsoCancelacion > 0 ? 'Pedido cancelado — devolución pendiente' : 'Pedido cancelado';
        const emojiComercio = '❌';
        const emojiAdmin = reembolsoCancelacion > 0 ? '⚠️' : '❌';

        if (comercioPedido?.usuarioId) {
          await crearNotificacion(comercioPedido.usuarioId, {
            tipo: 'pedido',
            emoji: emojiComercio,
            titulo: tituloComercio,
            mensaje: mensajeComercio,
            data: { pedidoId: pedido.id, screen: 'Historial' },
          });
          if (io) {
            io.to(`user:${comercioPedido.usuarioId}`).emit('pedido:cancelado', {
              pedidoId: pedido.id,
              numeroPedido: pedido.numeroPedido,
              motivo: motivoCancelacion || null,
            });
          }
        }

        const admins = await User.findAll({ where: { rol: 'admin' }, attributes: ['id'] });
        for (const adminUser of admins) {
          crearNotificacion(adminUser.id, {
            tipo: 'pedido',
            emoji: emojiAdmin,
            titulo: tituloAdmin,
            mensaje: mensajeAdmin,
            data: {
              pedidoId: pedido.id,
              screen: solicitudCancelacion ? 'DevolucionPago' : 'HistorialAdmin',
              ...(solicitudCancelacion ? { solicitudDevolucionId: solicitudCancelacion.id } : {}),
            },
          }).catch(console.error);
        }
      } catch (notifErr) {
        console.error('[cancelar] Error notificando cancelación:', notifErr.message || notifErr);
      }
    }

    res.json({ id: pedido.id, numeroPedido: pedido.numeroPedido, estado: pedido.estado });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al cambiar estado' });
  }
};

const aceptarDelivery = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const deliveryId = req.user.id;

    // Verificar que el delivery no tenga entregas activas
    const entregaActiva = await Pedido.findOne({
      where: { deliveryId, estado: { [Op.in]: ['listo', 'en_entrega'] } },
    });
    if (entregaActiva) {
      await t.rollback();
      return res.status(409).json({ error: 'Ya tenés una entrega activa' });
    }

    const pedido = await Pedido.findByPk(req.params.id, { transaction: t });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.estado !== 'listo') {
      await t.rollback();
      return res.status(400).json({ error: 'El pedido no está listo para ser recogido' });
    }
    if (pedido.deliveryId) {
      await t.rollback();
      return res.status(409).json({ error: 'Este pedido ya tiene delivery asignado' });
    }

    // Verificar saldo suficiente para pedidos en efectivo.
    // El delivery se queda el envío en mano, así que solo debe rendir
    // el pedido + la comisión (total − envío).
    if (pedido.metodoPago === 'efectivo') {
      const requerido = calcularEfectivoARendir({
        total: pedido.total,
        costoEnvio: pedido.costoEnvio,
      });
      const deliveryUser = await User.findByPk(deliveryId, { attributes: ['saldo'] });
      if (parseFloat(deliveryUser.saldo) < requerido) {
        await t.rollback();
        return res.status(400).json({
          error: `Saldo Insuficiente: Pedido con pago en efectivo $${requerido.toFixed(2)}. Tu saldo actual: $${parseFloat(deliveryUser.saldo).toFixed(2)}`,
        });
      }
    }

    // Solo asigna el delivery — el estado cambia a "en_entrega" cuando el delivery ingresa el código de retiro
    await pedido.update({ deliveryId }, { transaction: t });
    await t.commit();

    // Notificar al comerciante que un delivery tomó el pedido (in-app + push una sola vez)
    const comercioDelPedido = await Comercio.findByPk(pedido.comercioId, { attributes: ['usuarioId'] });
    if (comercioDelPedido) {
      crearNotificacion(comercioDelPedido.usuarioId, {
        tipo:    'pedido',
        emoji:   '🛵',
        titulo:  'Delivery en camino',
        mensaje: `Un repartidor tomó el pedido #${pedido.numeroPedido} y va hacia tu comercio`,
        data:    { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);
    }

    // Avisar al cliente que un repartidor tomó su pedido
    crearNotificacion(pedido.clienteId, {
      tipo:    'pedido',
      emoji:   '🛵',
      titulo:  'Repartidor asignado',
      mensaje: 'Un repartidor tomó tu pedido y va hacia el comercio.',
      data:    { pedidoId: pedido.id, screen: 'Tracking' },
    }).catch(console.error);

    res.json({ id: pedido.id, numeroPedido: pedido.numeroPedido, estado: pedido.estado, deliveryId });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al aceptar pedido' });
  }
};

const confirmarRetiro = async (req, res) => {
  try {
    const pedido = await Pedido.findByPk(req.params.id);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.deliveryId !== req.user.id) return res.status(403).json({ error: 'Sin permiso' });
    if (pedido.estado !== 'listo') return res.status(400).json({ error: 'El pedido no está listo para retirar' });
    if (String(pedido.codigoRetiro) !== String(req.body.codigo)) {
      return res.status(400).json({ error: 'Código incorrecto' });
    }

    await pedido.update({ estado: 'en_entrega' });

    const io = req.app.get('io');
    if (io) {
      const payload = { pedidoId: pedido.id, numeroPedido: pedido.numeroPedido, estado: 'en_entrega' };
      io.to(`pedido:${pedido.id}`).emit('pedido:estado-actualizado', payload);
      io.to(`user:${pedido.clienteId}`).emit('pedido:estado-actualizado', payload);
    }

    crearNotificacion(pedido.clienteId, {
      tipo:    'pedido',
      emoji:   '🛵',
      titulo:  'Tu pedido va en camino',
      mensaje: 'El repartidor ya salió con tu pedido',
      data:    { pedidoId: pedido.id, screen: 'Tracking' },
    }).catch(console.error);

    // Avisar al comerciante que el repartidor retiró el pedido
    const comercioRetiro = await Comercio.findByPk(pedido.comercioId, { attributes: ['usuarioId'] });
    if (comercioRetiro?.usuarioId) {
      crearNotificacion(comercioRetiro.usuarioId, {
        tipo:    'pedido',
        emoji:   '🛵',
        titulo:  'Pedido retirado por el delivery',
        mensaje: `El repartidor retiró el pedido #${pedido.numeroPedido} y ya va hacia el cliente.`,
        data:    { pedidoId: pedido.id, screen: 'Historial' },
      }).catch(console.error);
    }

    res.json({ id: pedido.id, estado: 'en_entrega' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al confirmar retiro' });
  }
};

const confirmarEntrega = async (req, res) => {
  const t = await sequelize.transaction();
  let pedido;
  try {
    pedido = await Pedido.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.deliveryId !== req.user.id) {
      await t.rollback();
      return res.status(403).json({ error: 'Sin permiso' });
    }
    if (pedido.estado !== 'en_entrega') {
      await t.rollback();
      return res.status(400).json({ error: 'El pedido no está en camino' });
    }
    if (String(pedido.codigoEntrega) !== String(req.body.codigo)) {
      await t.rollback();
      return res.status(400).json({ error: 'Código incorrecto' });
    }

    // Para pedidos de transferencia, el pago debe estar confirmado antes de entregar
    if (pedido.metodoPago === 'transferencia' && pedido.pagoEstado !== 'pagado') {
      await t.rollback();
      return res.status(400).json({
        error: 'El pago aún no fue confirmado. El comerciante o admin debe confirmar la transferencia antes de entregar.',
      });
    }

    await pedido.update({ estado: 'entregado', horaEntregaReal: new Date() }, { transaction: t });
    await t.commit();
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error(err);
    return res.status(500).json({ error: 'Error al confirmar entrega' });
  }

  try {
    // Distribuir fondos en billeteras (idempotente y atómico; marca pagoDistribuido)
    try {
      await distribuirPedido(pedido);
    } catch (walletErr) {
      console.error('[wallet] Fallo en distribución (no revierte entrega):', walletErr.message);
    }

    const io = req.app.get('io');
    if (io) {
      const payload = { pedidoId: pedido.id, numeroPedido: pedido.numeroPedido, estado: 'entregado' };
      io.to(`pedido:${pedido.id}`).emit('pedido:estado-actualizado', payload);
      io.to(`user:${pedido.clienteId}`).emit('pedido:estado-actualizado', payload);
    }

    // Notificación al cliente (in-app + push una sola vez)
    crearNotificacion(pedido.clienteId, {
      tipo:    'pedido',
      emoji:   '🎉',
      titulo:  '¡Pedido entregado!',
      mensaje: 'Tu pedido fue entregado.',
      data:    { pedidoId: pedido.id, screen: 'Tracking' },
    }).catch(console.error);

    // Notificaciones de wallet al comerciante y al delivery
    const comercioPedido = await Comercio.findByPk(pedido.comercioId, {
      attributes: ['id', 'usuarioId', 'comisionPorcentaje'],
    });
    if (comercioPedido) {
      const subtotal        = parseFloat(pedido.subtotal);
      const costoEnvio      = parseFloat(pedido.costoEnvio);
      const comisionPct     = await resolverComisionPorcentaje(comercioPedido);
      const esLegado        = pedido.comision === null || pedido.comision === undefined;
      const comision        = esLegado
        ? parseFloat((subtotal * comisionPct / 100).toFixed(2))
        : parseFloat(pedido.comision);
      const comercianteNet  = esLegado
        ? parseFloat((subtotal - comision).toFixed(2))
        : subtotal;
      crearNotificacion(comercioPedido.usuarioId, {
        tipo:    'wallet',
        emoji:   '💰',
        titulo:  'Pago acreditado',
        mensaje: `+$${comercianteNet.toFixed(2)} por pedido #${pedido.numeroPedido}`,
        data:    { screen: 'Billetera' },
      }).catch(console.error);
      if (pedido.deliveryId && costoEnvio > 0) {
        const esEfectivo = pedido.metodoPago === 'efectivo';
        crearNotificacion(pedido.deliveryId, {
          tipo:    'wallet',
          emoji:   esEfectivo ? '💵' : '💰',
          titulo:  esEfectivo ? 'Envío cobrado en efectivo' : 'Ganancia acreditada',
          mensaje: esEfectivo
            ? `+$${costoEnvio.toFixed(2)} en mano por entrega #${pedido.numeroPedido}`
            : `+$${costoEnvio.toFixed(2)} por entrega #${pedido.numeroPedido}`,
          data:    { screen: 'Billetera' },
        }).catch(console.error);
      }
    }

    res.json({ id: pedido.id, estado: 'entregado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al confirmar entrega' });
  }
};

const calificar = async (req, res) => {
  try {
    const { calificacionComercio, calificacionDelivery, comentario } = req.body;
    const pedido = await Pedido.findByPk(req.params.id);

    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.clienteId !== req.user.id) return res.status(403).json({ error: 'Sin permiso' });
    if (pedido.estado !== 'entregado') return res.status(400).json({ error: 'Solo podés calificar pedidos entregados' });
    if (pedido.calificacionComercio) return res.status(409).json({ error: 'Ya calificaste este pedido' });

    await pedido.update({ calificacionComercio, calificacionDelivery, comentarioCliente: comentario });

    const comentarioTxt = comentario && String(comentario).trim();

    // Actualizar rating del comercio y avisarle
    if (calificacionComercio) {
      const comercio = await Comercio.findByPk(pedido.comercioId);
      const nuevoTotal = (comercio.rating * comercio.numCalificaciones) + calificacionComercio;
      const nuevoNum = comercio.numCalificaciones + 1;
      await comercio.update({ rating: nuevoTotal / nuevoNum, numCalificaciones: nuevoNum });
      crearNotificacion(comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '⭐',
        titulo: 'Nueva calificación',
        mensaje: `Recibiste ${calificacionComercio}★ del pedido #${pedido.numeroPedido}${comentarioTxt ? `: "${comentarioTxt}"` : ''}`,
        data: { pedidoId: pedido.id, screen: 'Historial' },
      }).catch(console.error);
    }

    // Actualizar rating del delivery y avisarle
    if (calificacionDelivery && pedido.deliveryId) {
      const delivery = await User.findByPk(pedido.deliveryId);
      const pedidosCalificados = await Pedido.count({
        where: { deliveryId: pedido.deliveryId, calificacionDelivery: { [Op.not]: null } },
      });
      const sumaActual = delivery.rating ? delivery.rating * pedidosCalificados : 0;
      const nuevoRating = (sumaActual + calificacionDelivery) / (pedidosCalificados + 1);
      await delivery.update({ rating: nuevoRating, numCalificaciones: pedidosCalificados + 1 });
      crearNotificacion(pedido.deliveryId, {
        tipo: 'pedido',
        emoji: '⭐',
        titulo: 'Nueva calificación',
        mensaje: `Recibiste ${calificacionDelivery}★ por la entrega del pedido #${pedido.numeroPedido}${comentarioTxt ? `: "${comentarioTxt}"` : ''}`,
        data: { pedidoId: pedido.id, screen: 'Historial' },
      }).catch(console.error);
    }

    res.json({ message: 'Calificación guardada' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al calificar' });
  }
};

// Pedidos disponibles para delivery (estado "listo", sin delivery asignado)
const pedidosDisponibles = async (req, res) => {
  try {
    const pedidos = await Pedido.findAll({
      where: { estado: 'listo', deliveryId: null, tipoEntrega: 'delivery' },
      include: [
        { model: Comercio,      as: 'comercio', attributes: ['id', 'nombre', 'direccion', 'latitud', 'longitud'] },
        { model: User,          as: 'cliente',  attributes: ['id', 'nombre'] },
        { model: DetallePedido, as: 'detalles', attributes: ['id', 'cantidad', 'nombreProducto'] },
      ],
      order: [['createdAt', 'ASC']],
    });
    res.json(pedidos);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener pedidos disponibles' });
  }
};

// Historial global para admin con filtros
const historialAdmin = async (req, res) => {
  try {
    const { desde, hasta, estado, comercioId, clienteId, deliveryId, q, limit = 100, offset = 0 } = req.query;

    const where = {};
    if (estado) {
      const estados = String(estado).split(',').map(s => s.trim()).filter(Boolean);
      where.estado = estados.length === 1 ? estados[0] : { [Op.in]: estados };
    }
    if (comercioId) where.comercioId = comercioId;
    if (clienteId) where.clienteId = clienteId;
    if (deliveryId) where.deliveryId = deliveryId;
    if (q && String(q).trim()) {
      const term = `%${String(q).trim()}%`;
      const or = [{ numeroPedido: { [Op.iLike]: term } }];
      // buscarEn=cliente,comercio,delivery (toggles). Si no viene, busca en todos.
      const scope = req.query.buscarEn ? String(req.query.buscarEn).split(',').map(s => s.trim()).filter(Boolean) : [];
      const tieneScope = scope.length > 0;
      const enCliente = tieneScope ? scope.includes('cliente') : true;
      const enComercio = tieneScope ? scope.includes('comercio') : true;
      const enDelivery = tieneScope ? scope.includes('delivery') : true;
      if (enCliente) or.push({ '$cliente.nombre$': { [Op.iLike]: term } });
      if (enComercio) or.push({ '$comercio.nombre$': { [Op.iLike]: term } });
      if (enDelivery) or.push({ '$delivery.nombre$': { [Op.iLike]: term } });
      where[Op.or] = or;
    }

    if (desde || hasta) {
      where.createdAt = {};
      if (desde) where.createdAt[Op.gte] = new Date(desde);
      if (hasta) {
        const hastaFin = new Date(hasta);
        hastaFin.setHours(23, 59, 59, 999);
        where.createdAt[Op.lte] = hastaFin;
      }
    }

    const { rows: pedidos, count } = await Pedido.findAndCountAll({
      where,
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono', 'email'] },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre'] },
        { model: User, as: 'delivery', attributes: ['id', 'nombre', 'telefono'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: parseInt(limit),
      offset: parseInt(offset),
      distinct: true,
      subQuery: false,
    });

    const totalVentas = pedidos
      .filter(p => p.estado === 'entregado')
      .reduce((sum, p) => sum + parseFloat(p.total || 0), 0);

    res.json({ pedidos, count, totalVentas });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener historial' });
  }
};

const historialComercio = async (req, res) => {
  try {
    const comercio = await Comercio.findOne({ where: { usuarioId: req.user.id } });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const { desde, hasta, estado, clienteId, deliveryId, q, limit = 100, offset = 0 } = req.query;

    const where = { comercioId: comercio.id };
    if (estado) {
      const estados = String(estado).split(',').map(s => s.trim()).filter(Boolean);
      where.estado = estados.length === 1 ? estados[0] : { [Op.in]: estados };
    } else {
      where.estado = { [Op.in]: ['entregado', 'cancelado'] };
    }
    if (clienteId) where.clienteId = clienteId;
    if (deliveryId) where.deliveryId = deliveryId;
    if (q && String(q).trim()) {
      const term = `%${String(q).trim()}%`;
      const or = [{ numeroPedido: { [Op.iLike]: term } }];
      // buscarEn=cliente,delivery (toggles). Si no viene, busca en todos.
      const scope = req.query.buscarEn ? String(req.query.buscarEn).split(',').map(s => s.trim()).filter(Boolean) : [];
      const tieneScope = scope.length > 0;
      const enCliente = tieneScope ? scope.includes('cliente') : true;
      const enDelivery = tieneScope ? scope.includes('delivery') : true;
      if (enCliente) or.push({ '$cliente.nombre$': { [Op.iLike]: term } });
      if (enDelivery) or.push({ '$delivery.nombre$': { [Op.iLike]: term } });
      where[Op.or] = or;
    }

    if (desde || hasta) {
      where.createdAt = {};
      if (desde) where.createdAt[Op.gte] = new Date(desde);
      if (hasta) {
        const hastaFin = new Date(hasta);
        hastaFin.setHours(23, 59, 59, 999);
        where.createdAt[Op.lte] = hastaFin;
      }
    }

    const { rows: pedidos, count } = await Pedido.findAndCountAll({
      where,
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
        { model: User, as: 'delivery', attributes: ['id', 'nombre', 'telefono'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: parseInt(limit),
      offset: parseInt(offset),
      distinct: true,
      subQuery: false,
    });

    // El comerciante cobra el subtotal: el envio es del delivery y la comision del admin.
    const totalVentas = pedidos
      .filter(p => p.estado === 'entregado')
      .reduce((sum, p) => sum + parseFloat(p.subtotal || p.total || 0), 0);

    res.json({ pedidos, count, totalVentas });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener historial' });
  }
};

const activosComercio = async (req, res) => {
  try {
    const comercio = await Comercio.findOne({ where: { usuarioId: req.user.id } });
    if (!comercio) return res.status(404).json({ error: 'Comercio no encontrado' });

    const pedidos = await Pedido.findAll({
      where: { comercioId: comercio.id, estado: { [Op.in]: ESTADOS_ACTIVOS } },
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
      ],
      order: [['createdAt', 'ASC']],
    });
    res.json(pedidos);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener pedidos activos' });
  }
};

const liberarPedido = async (req, res) => {
  try {
    const pedido = await Pedido.findByPk(req.params.id);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.deliveryId !== req.user.id) return res.status(403).json({ error: 'Este pedido no es tuyo' });
    if (pedido.estado !== 'listo') return res.status(400).json({ error: 'Solo podés liberar pedidos que todavía no retiraste' });

    await pedido.update({ deliveryId: null });

    const io = req.app.get('io');
    if (io) io.emit('pedido:nuevo-disponible', { pedidoId: pedido.id });

    res.json({ id: pedido.id, mensaje: 'Pedido liberado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al liberar pedido' });
  }
};

const alertarLlegada = async (req, res) => {
  try {
    const pedido = await Pedido.findByPk(req.params.id, {
      include: [{ model: User, as: 'cliente', attributes: ['id', 'nombre', 'fcmToken'] }],
    });
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.deliveryId !== req.user.id) return res.status(403).json({ error: 'Sin permiso sobre este pedido' });
    if (pedido.estado !== 'en_entrega') return res.status(400).json({ error: 'El pedido no está en camino' });

    // Notificación in-app al cliente
    if (pedido.cliente) {
      await crearNotificacion(pedido.cliente.id, {
        tipo:    'pedido',
        emoji:   '📍',
        titulo:  '¡Tu pedido llegó!',
        mensaje: 'El repartidor está en tu puerta con tu pedido',
        data:    { pedidoId: pedido.id, screen: 'Tracking' },
      });

    }

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al enviar alerta' });
  }
};

// Editar items de un pedido en estado pendiente/preparando (solo el cliente dueño)
const editarItems = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const { items, motivoDevolucion } = req.body;
    const clienteId = req.user.id;

    const pedido = await Pedido.findOne({
      where: { id, clienteId },
      include: [{ model: Comercio, as: 'comercio' }],
      transaction: t,
    });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (!['pendiente', 'preparando'].includes(pedido.estado)) {
      await t.rollback();
      return res.status(400).json({ error: 'Solo podés editar pedidos en estado pendiente o preparando' });
    }
    if (!items || !items.length) {
      await t.rollback();
      return res.status(400).json({ error: 'El pedido debe tener al menos un item' });
    }

    const comercio = pedido.comercio;
    const detallesPrevios = await DetallePedido.findAll({
      where: { pedidoId: pedido.id },
      transaction: t,
    });

    // Recalcular con los nuevos items
    let subtotal = 0;
    const detallesData = [];
    for (const item of items) {
      const producto = await Producto.findOne({
        where: { id: item.productoId, comercioId: pedido.comercioId, disponible: true },
      });
      if (!producto) {
        await t.rollback();
        return res.status(400).json({ error: `Producto ${item.productoId} no disponible` });
      }
      const existente = detallesPrevios.find(d => d.productoId === producto.id);
      const cantidad = Number(item.cantidad) || 0;
      let itemSubtotal;
      let precioUnitario;

      if (producto.precioVariable && item.variantes?.length) {
        // Igual que al crear el pedido: precio según cada variante en la DB
        const variantesDB = await VarianteProducto.findAll({
          where: { productoId: producto.id },
          transaction: t,
        });
        const precioMap = {};
        variantesDB.forEach(v => { precioMap[v.id] = parseFloat(v.precio) || 0; });
        itemSubtotal = round2(
          item.variantes.reduce((sum, v) => sum + (precioMap[v.varianteId] || 0) * (Number(v.cantidad) || 0), 0)
        );
        precioUnitario = itemSubtotal;
      } else if (producto.precioVariable && existente) {
        precioUnitario = parseFloat(existente.precioUnitario);
        itemSubtotal = round2(precioUnitario * cantidad);
      } else {
        precioUnitario = parseFloat(producto.precio);
        itemSubtotal = round2(precioUnitario * cantidad);
      }
      subtotal = round2(subtotal + itemSubtotal);
      detallesData.push({
        pedidoId: pedido.id,
        productoId: producto.id,
        nombreProducto: producto.nombre,
        cantidad,
        precioUnitario,
        subtotal: itemSubtotal,
        tiempoPreparacion: producto.tiempoPreparacion || null,
        variantes: item.variantes ?? (existente?.variantes || null),
        observaciones: item.observaciones?.trim() || null,
      });
    }

    const costoEnvio = parseFloat(pedido.costoEnvio) || 0;
    // El cupón nunca puede superar el subtotal vigente (p.ej. si se quitan productos).
    const descuento  = Math.min(parseFloat(pedido.descuento) || 0, subtotal);
    const comisionPct = await resolverComisionPorcentaje(pedido.comercio);
    const comision   = calcularComision(subtotal, comisionPct);
    const total      = calcularTotalPedido({ subtotal, costoEnvio, descuento, comision });

    // ── Flujo de pago al editar ─────────────────────────────────────────────
    // Si el cliente agrega productos y el total supera lo ya pagado/informado,
    // el pedido vuelve a "pendiente" y debe pagar la diferencia.
    // Si quita productos y el total baja de lo ya pagado/informado, se marca
    // reembolsoPendiente y se avisa al comerciante y al admin.
    const montoPagadoPrevio    = parseFloat(pedido.montoPagado) || 0;
    const montoInformadoPrevio = parseFloat(pedido.montoInformado) || 0;
    const reembolsoPrevio      = parseFloat(pedido.reembolsoPendiente) || 0;
    const pagoEstadoPrevio     = pedido.pagoEstado;

    let nuevoPagoEstado     = pagoEstadoPrevio;
    let nuevoMontoInformado = montoInformadoPrevio;
    let nuevoReembolso      = 0;
    let diferenciaPago      = 0;

    if (pedido.metodoPago === 'transferencia') {
      const reconocido = Math.max(
        montoPagadoPrevio,
        pagoEstadoPrevio === 'informado' ? montoInformadoPrevio : 0
      );

      if (reconocido > 0) {
        if (total > reconocido + 0.01) {
          diferenciaPago = round2(total - reconocido);
          nuevoPagoEstado = 'pendiente';
          nuevoMontoInformado = reconocido;
          nuevoReembolso = 0;
        } else if (total < reconocido - 0.01) {
          nuevoReembolso = round2(reconocido - total);
          nuevoMontoInformado = reconocido;
          // La devolución queda pendiente. Si lo que ya estaba confirmado cubre
          // el nuevo total, el pedido sigue pagado (aunque haya que devolver).
          if (montoPagadoPrevio >= total - 0.01) nuevoPagoEstado = 'pagado';
        } else {
          nuevoReembolso = 0;
          nuevoMontoInformado = reconocido;
          if (montoPagadoPrevio >= total - 0.01) nuevoPagoEstado = 'pagado';
          else if (pagoEstadoPrevio === 'pagado') nuevoPagoEstado = 'pendiente';
        }
      } else {
        nuevoPagoEstado = pagoEstadoPrevio === 'rechazado' ? 'pendiente' : (pagoEstadoPrevio || 'pendiente');
      }
    }
    const avisoReembolso = nuevoReembolso > reembolsoPrevio + 0.01;
    const motivoDevolucionTxt = typeof motivoDevolucion === 'string' ? motivoDevolucion.trim() : '';

    // Si la edición genera (o aumenta) una devolución, el cliente debe dejar
    // un mensaje con el motivo.
    if (nuevoReembolso > reembolsoPrevio + 0.009 && !motivoDevolucionTxt) {
      await t.rollback();
      return res.status(400).json({ error: 'Contá el motivo de la devolución' });
    }
    if (motivoDevolucionTxt.length > 600) {
      await t.rollback();
      return res.status(400).json({ error: 'El motivo es demasiado largo (máx. 600 caracteres)' });
    }

    // Eliminar detalles anteriores y crear los nuevos
    await DetallePedido.destroy({ where: { pedidoId: pedido.id }, transaction: t });
    await DetallePedido.bulkCreate(detallesData, { transaction: t });
    let solicitudDevolucion = null;
    await pedido.update({
      subtotal,
      descuento,
      comision,
      total,
      pagoEstado: nuevoPagoEstado,
      montoInformado: nuevoMontoInformado,
      reembolsoPendiente: nuevoReembolso,
    }, { transaction: t });

    // Mantener actualizada la solicitud de devolución (monto y comprobantes)
    if (Math.abs(nuevoReembolso - reembolsoPrevio) > 0.009 || nuevoReembolso > 0) {
      const syncDevolucion = await sincronizarSolicitudDevolucion({
        pedido,
        monto: nuevoReembolso,
        motivo: motivoDevolucionTxt || null,
        origen: 'edicion',
        transaction: t,
      });
      solicitudDevolucion = syncDevolucion.solicitud;
    }

    await t.commit();

    // Notificar al comerciante / cliente
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${comercio.usuarioId}`).emit('pedido:editado', {
        pedidoId: pedido.id,
        numeroPedido: pedido.numeroPedido,
        pagoEstado: nuevoPagoEstado,
        reembolsoPendiente: nuevoReembolso,
        diferenciaPago,
      });
      io.to(`pedido:${pedido.id}`).emit('pedido:actualizado', { pedidoId: pedido.id });
      io.to(`user:${pedido.clienteId}`).emit('pedido:actualizado', { pedidoId: pedido.id });
    }

    if (diferenciaPago > 0) {
      crearNotificacion(comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '💳',
        titulo: 'Pedido modificado',
        mensaje: `Pedido #${pedido.numeroPedido}: el cliente agregó productos. Falta pagar $${diferenciaPago.toLocaleString('es-AR')}.`,
        data: { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);
    } else if (!avisoReembolso) {
      crearNotificacion(comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '✏️',
        titulo: 'Pedido modificado',
        mensaje: `El cliente modificó el pedido #${pedido.numeroPedido}.`,
        data: { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);
    }

    if (avisoReembolso) {
      const mensajeAdmin = `Pedido #${pedido.numeroPedido}: el cliente modificó el pedido. Hay que devolver $${nuevoReembolso.toLocaleString('es-AR')} al cliente.`;
      const mensajeCliente = `Por el cambio de tu pedido te corresponde una devolución de $${nuevoReembolso.toLocaleString('es-AR')}.`;

      // Al comerciante solo se le avisa que el cliente pidió una devolución;
      // el monto y el pago los gestiona el administrador.
      crearNotificacion(comercio.usuarioId, {
        tipo: 'pedido',
        emoji: '✏️',
        titulo: 'Pedido modificado',
        mensaje: `El cliente modificó el pedido #${pedido.numeroPedido} y solicitó una devolución. La gestiona el administrador.`,
        data: { pedidoId: pedido.id, screen: 'PedidosActivos' },
      }).catch(console.error);

      crearNotificacion(pedido.clienteId, {
        tipo: 'pedido',
        emoji: '💸',
        titulo: 'Devolución a tu favor',
        mensaje: mensajeCliente,
        data: { pedidoId: pedido.id, screen: 'Tracking' },
      }).catch(console.error);

      const admins = await User.findAll({ where: { rol: 'admin' }, attributes: ['id'] });
      for (const adminUser of admins) {
        crearNotificacion(adminUser.id, {
          tipo: 'pedido',
          emoji: '⚠️',
          titulo: 'Devolución pendiente',
          mensaje: mensajeAdmin,
          data: {
            pedidoId: pedido.id,
            screen: solicitudDevolucion ? 'DevolucionPago' : 'HistorialAdmin',
            ...(solicitudDevolucion ? { solicitudDevolucionId: solicitudDevolucion.id } : {}),
          },
        }).catch(console.error);
      }

      if (io) {
        io.to(`user:${comercio.usuarioId}`).emit('reembolso:pendiente', {
          pedidoId: pedido.id,
        });
      }
    }

    const pedidoActualizado = await Pedido.findByPk(pedido.id, {
      include: [
        { model: DetallePedido, as: 'detalles' },
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'direccion'] },
        { model: User, as: 'cliente', attributes: ['id', 'nombre', 'telefono'] },
      ],
    });

    res.json({
      ...pedidoActualizado.toJSON(),
      diferenciaPago,
      reembolsoPendiente: nuevoReembolso,
    });
  } catch (err) {
    await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al editar pedido' });
  }
};

// POST /pedidos/:id/avisar-pago  (comerciante/admin)
// Avisa al cliente que el pago no está confirmado y que no se puede entregar.
const avisarPagoPendiente = async (req, res) => {
  try {
    const pedido = await Pedido.findByPk(req.params.id, {
      include: [{ model: Comercio, as: 'comercio', attributes: ['usuarioId', 'nombre'] }],
    });
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    if (req.user.rol === 'comerciante' && pedido.comercio?.usuarioId !== req.user.id) {
      return res.status(403).json({ error: 'Sin permiso sobre este pedido' });
    }
    if (pedido.metodoPago !== 'transferencia') {
      return res.status(400).json({ error: 'Este pedido no es por transferencia' });
    }
    if (pedido.pagoEstado === 'pagado') {
      return res.status(400).json({ error: 'El pago ya está confirmado' });
    }

    await pedido.update({ alertaPagoEn: new Date() });

    const mensaje = 'El comerciante avisó que el pago de tu pedido no fue confirmado. El pedido no se podrá entregar al delivery hasta acreditar el pago.';
    await crearNotificacion(pedido.clienteId, {
      tipo: 'pedido',
      emoji: '⚠️',
      titulo: 'Pago no confirmado',
      mensaje,
      data: { pedidoId: pedido.id, screen: 'Tracking' },
    });

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${pedido.clienteId}`).emit('pago:alerta', { pedidoId: pedido.id, mensaje });
      io.to(`pedido:${pedido.id}`).emit('pedido:actualizado', { pedidoId: pedido.id });
    }

    res.json({ ok: true, alertaPagoEn: pedido.alertaPagoEn });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al enviar la alerta de pago' });
  }
};

// POST /pedidos/:id/reembolso-resuelto  (admin)
const marcarReembolsoResuelto = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const pedido = await Pedido.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pedido) {
      await t.rollback();
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    const montoReembolso = round2(pedido.reembolsoPendiente);
    if (!(montoReembolso > 0)) {
      await t.rollback();
      return res.status(400).json({ error: 'Este pedido no tiene devolución pendiente' });
    }

    const updatesPedido = { reembolsoPendiente: 0 };
    await marcarSolicitudPagadaPorPedido({ pedidoId: pedido.id, adminId: req.user.id, transaction: t });

    // Si el pago original estaba acreditado en la billetera del admin, la
    // devolución pagada al cliente se descuenta de su saldo.
    if (pedido.pagoAcreditadoAdmin) {
      await debitarDevolucionAdmin({
        monto: montoReembolso,
        descripcion: `Devolución a cliente pedido #${pedido.numeroPedido}`,
        pedidoId: pedido.id,
      }, t);
    } else {
      // Pago no acreditado aún (p.ej. "informado"): al confirmarlo solo se
      // acredita el total vigente, ya que se devolvió la diferencia.
      const totalPedido = parseFloat(pedido.total) || 0;
      const informado = parseFloat(pedido.montoInformado) || 0;
      if (informado > totalPedido + 0.009) updatesPedido.montoInformado = totalPedido;
    }
    await pedido.update(updatesPedido, { transaction: t });

    await t.commit();

    crearNotificacion(pedido.clienteId, {
      tipo: 'pedido',
      emoji: '💸',
      titulo: 'Devolución resuelta',
      mensaje: `La devolución de $${montoReembolso.toLocaleString('es-AR')} de tu pedido fue marcada como resuelta.`,
      data: { pedidoId: pedido.id, screen: 'Tracking' },
    }).catch(console.error);
    res.json({ ok: true, reembolsoPendiente: 0 });
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error(err);
    res.status(500).json({ error: 'Error al marcar el reembolso como resuelto' });
  }
};

// GET /pedidos/sin-distribuir  (solo admin)
// Retorna pedidos entregados con distribución fallida para que el admin los reintente
const sinDistribuir = async (req, res) => {
  try {
    const pedidos = await Pedido.findAll({
      where: { estado: 'entregado', pagoDistribuido: false },
      include: [
        { model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'usuarioId', 'comisionPorcentaje'] },
      ],
      order: [['updatedAt', 'DESC']],
      limit: 50,
    });
    res.json(pedidos);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al listar pedidos sin distribuir' });
  }
};

// POST /pedidos/:id/redistribuir  (solo admin)
// Reintenta la distribución de un pedido entregado que falló
const redistribuir = async (req, res) => {
  try {
    const pedido = await Pedido.findByPk(req.params.id, {
      include: [{ model: Comercio, as: 'comercio', attributes: ['id', 'nombre', 'usuarioId', 'comisionPorcentaje'] }],
    });
    if (!pedido)                   return res.status(404).json({ error: 'Pedido no encontrado' });
    if (pedido.estado !== 'entregado') return res.status(400).json({ error: 'El pedido no está entregado' });
    if (pedido.pagoDistribuido)    return res.status(409).json({ error: 'Este pedido ya fue distribuido' });

    // Para transferencia: asegurarse de que el admin tenga el standby antes de distribuir
    if (pedido.metodoPago === 'transferencia' && !pedido.pagoAcreditadoAdmin) {
      await acreditarPagoAdmin(pedido);
      await pedido.reload(); // refrescar el flag
    }

    if (pedido.tipoEntrega === 'retiro') {
      if (pedido.metodoPago === 'efectivo') {
        await distribuirRetiroEfectivo(pedido);
      } else {
        await distribuirRetiroOnline(pedido);
      }
    } else {
      await distribuirPedido(pedido);
    }

    res.json({ ok: true, mensaje: `Distribución del pedido #${pedido.numeroPedido} completada` });
  } catch (err) {
    if (err.code === 'PEDIDO_YA_DISTRIBUIDO') {
      return res.status(409).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: err.message || 'Error al redistribuir' });
  }
};

module.exports = {
  crear,
  obtener,
  listarMisPedidos,
  listarPedidosComercio,
  listarPedidosDelivery,
  activosComercio,
  historialAdmin,
  historialComercio,
  cambiarEstado,
  aceptarDelivery,
  liberarPedido,
  confirmarRetiro,
  confirmarEntrega,
  calificar,
  alertarLlegada,
  pedidosDisponibles,
  editarItems,
  avisarPagoPendiente,
  marcarReembolsoResuelto,
  sinDistribuir,
  redistribuir,
};
