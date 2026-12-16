const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Solicitud de retiro manual de la billetera virtual.
 * Al crearse se debita el saldo del usuario; el admin luego transfiere el dinero
 * desde su banco al alias/CBU y marca la solicitud como pagada (o rechazada).
 */
const SolicitudRetiro = sequelize.define('SolicitudRetiro', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  usuarioId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  monto: {
    type: DataTypes.DECIMAL(15, 2),
    allowNull: false,
  },
  alias: {
    type: DataTypes.STRING(120),
    allowNull: false,
  },
  estado: {
    type: DataTypes.ENUM('pendiente', 'pagado', 'rechazado'),
    allowNull: false,
    defaultValue: 'pendiente',
  },
  motivoRechazo: {
    type: DataTypes.STRING(300),
    allowNull: true,
  },
  resueltoPorId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  resueltoEn: {
    type: DataTypes.DATE,
    allowNull: true,
  },
}, {
  tableName: 'solicitudes_retiro',
  timestamps: true,
  indexes: [
    { fields: ['usuarioId'] },
    { fields: ['estado'] },
    { fields: ['createdAt'] },
  ],
});

module.exports = SolicitudRetiro;
