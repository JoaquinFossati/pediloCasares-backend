const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Pedido = sequelize.define('Pedido', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  clienteId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  comercioId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  deliveryId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  estado: {
    type: DataTypes.ENUM('programado', 'pendiente', 'preparando', 'listo', 'en_entrega', 'entregado', 'cancelado'),
    defaultValue: 'pendiente',
  },
  programadoPara: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  direccionEntrega: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  latitudEntrega: {
    type: DataTypes.FLOAT,
    allowNull: true,
  },
  longitudEntrega: {
    type: DataTypes.FLOAT,
    allowNull: true,
  },
  subtotal: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  costoEnvio: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0,
  },
  descuento: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0,
  },
  // Comisión que paga el cliente (se suma al total). Null en pedidos viejos.
  comision: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
  },
  total: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  metodoPago: {
    type: DataTypes.ENUM('efectivo', 'transferencia'),
    allowNull: false,
  },
  notas: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  numeroPedido: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true,
  },
  horaEntregaEstimada: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  horaEntregaReal: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  calificacionComercio: {
    type: DataTypes.INTEGER,
    allowNull: true,
    validate: { min: 1, max: 5 },
  },
  calificacionDelivery: {
    type: DataTypes.INTEGER,
    allowNull: true,
    validate: { min: 1, max: 5 },
  },
  comentarioCliente: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  expiraEn: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  codigoRetiro: {
    type: DataTypes.STRING(4),
    allowNull: true,
  },
  codigoEntrega: {
    type: DataTypes.STRING(4),
    allowNull: true,
  },
  motivoCancelacion: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  tipoEntrega: {
    type: DataTypes.ENUM('delivery', 'retiro'),
    defaultValue: 'delivery',
    allowNull: false,
  },
  cuponId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  // ── Pago online ──────────────────────────────────────────────────────
  // Billetera elegida cuando metodoPago = 'transferencia':
  // mercadopago | banco_nacion | cuenta_dni | naranjax | uala | otro
  billetera: {
    type: DataTypes.STRING(30),
    allowNull: true,
  },
  // Estado del pago digital: null (efectivo), 'pendiente', 'informado', 'pagado', 'rechazado'
  pagoEstado: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  // Monto ya confirmado/acreditado al admin (standby). Base para pagos parciales
  // cuando el cliente edita el pedido y agrega productos.
  montoPagado: {
    type: DataTypes.DECIMAL(15, 2),
    allowNull: false,
    defaultValue: 0,
  },
  // Monto que el cliente dice haber transferido (al tocar "Ya transferí" o
  // compartir comprobante). Sirve para calcular diferencias al editar.
  montoInformado: {
    type: DataTypes.DECIMAL(15, 2),
    allowNull: false,
    defaultValue: 0,
  },
  // Devolución pendiente al cliente por reducción del pedido.
  reembolsoPendiente: {
    type: DataTypes.DECIMAL(15, 2),
    allowNull: false,
    defaultValue: 0,
  },
  comprobanteUrl: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // Todos los comprobantes de pago compartidos por el cliente (el último
  // también queda en comprobanteUrl para compatibilidad).
  comprobantes: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: [],
  },
  comprobanteMonto: {
    type: DataTypes.DECIMAL(15, 2),
    allowNull: true,
  },
  comprobanteAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  alertaPagoEn: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // MercadoPago
  mpPreferenciaId: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  mpPaymentId: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  // Auditoría de flujo de fondos:
  // pagoAcreditadoAdmin = true cuando el pago online fue acreditado en la wallet del admin (standby)
  // pagoDistribuido     = true cuando los fondos fueron repartidos a comerciante/delivery/admin
  pagoAcreditadoAdmin: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false,
  },
  pagoDistribuido: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false,
  },
}, {
  tableName: 'pedidos',
  timestamps: true,
  indexes: [
    { fields: ['clienteId'] },
    { fields: ['comercioId'] },
    { fields: ['deliveryId'] },
    { fields: ['estado'] },
    { fields: ['createdAt'] },
  ],
});

module.exports = Pedido;
