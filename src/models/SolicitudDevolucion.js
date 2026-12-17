const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Solicitud de devolución de dinero al cliente por un pedido.
 *
 * Se crea automáticamente cuando un pedido por transferencia genera un saldo a
 * favor del cliente (por edición del pedido o cancelación de un pedido
 * pagado/informado). Guarda un snapshot de los comprobantes de la compra y del
 * alias/CBU del cliente para que el admin vea todo en un solo lugar.
 *
 * Estados:
 *  - pendiente  -> el admin todavía no la aceptó
 *  - aceptada   -> el admin aceptó y avisó al cliente
 *  - pagada     -> el admin transfirió la devolución y avisó al cliente
 *  - rechazada  -> el admin rechazó la solicitud (con motivo opcional)
 *  - cancelada  -> el saldo a favor del pedido desapareció (ej: el cliente
 *                  volvió a agregar productos)
 */
const SolicitudDevolucion = sequelize.define('SolicitudDevolucion', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  pedidoId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  clienteId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  monto: {
    type: DataTypes.DECIMAL(15, 2),
    allowNull: false,
  },
  motivo: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  // edicion | cancelacion | ajuste
  origen: {
    type: DataTypes.STRING(30),
    allowNull: false,
    defaultValue: 'ajuste',
  },
  estado: {
    type: DataTypes.ENUM('pendiente', 'aceptada', 'pagada', 'rechazada', 'cancelada'),
    allowNull: false,
    defaultValue: 'pendiente',
  },
  // Snapshot de alias/CBU del cliente para recibir la devolución
  aliasCliente: {
    type: DataTypes.STRING(150),
    allowNull: true,
  },
  // Snapshot de los comprobantes de la compra (URLs de Cloudinary)
  comprobantes: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: [],
  },
  notaAdmin: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  motivoRechazo: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  resueltoPorId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  aceptadaEn: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  pagadaEn: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  resueltoEn: {
    type: DataTypes.DATE,
    allowNull: true,
  },
}, {
  tableName: 'solicitudes_devolucion',
  timestamps: true,
  indexes: [
    { fields: ['pedidoId'] },
    { fields: ['clienteId'] },
    { fields: ['estado'] },
    { fields: ['createdAt'] },
  ],
});

module.exports = SolicitudDevolucion;
