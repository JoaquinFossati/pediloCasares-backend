const { DataTypes } = require('sequelize');
const sequelize     = require('../config/database');

/**
 * Socios del admin — cada uno tiene un alias y un porcentaje del saldo total del admin.
 * El porcentaje determina el máximo que cada socio puede retirar en un momento dado.
 */
const AdminSocio = sequelize.define('AdminSocio', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nombre: {
    type: DataTypes.STRING(80),
    allowNull: false,
  },
  alias: {
    type: DataTypes.STRING(100),
    allowNull: false,
    comment: 'Alias de MercadoPago u otra billetera para recibir el retiro',
  },
  porcentaje: {
    type: DataTypes.DECIMAL(5, 2),
    allowNull: false,
    defaultValue: 50,
    comment: 'Porcentaje del saldo total del admin disponible para este socio',
  },
}, {
  tableName: 'admin_socios',
  timestamps: true,
});

module.exports = AdminSocio;
