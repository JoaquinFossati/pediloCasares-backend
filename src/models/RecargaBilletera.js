const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Intención de carga de saldo de una billetera, pagada con MercadoPago.
 * El saldo se acredita recién cuando el pago está aprobado (idempotente).
 */
const RecargaBilletera = sequelize.define('RecargaBilletera', {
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
  estado: {
    type: DataTypes.ENUM('pendiente', 'aprobada', 'cancelada'),
    allowNull: false,
    defaultValue: 'pendiente',
  },
  mpPreferenciaId: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  mpPaymentId: {
    type: DataTypes.STRING,
    allowNull: true,
  },
}, {
  tableName: 'recargas_billetera',
  timestamps: true,
  indexes: [
    { fields: ['usuarioId'] },
    { fields: ['estado'] },
    { fields: ['createdAt'] },
  ],
});

module.exports = RecargaBilletera;
