const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Cupon = sequelize.define('Cupon', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  codigo: {
    type: DataTypes.STRING(30),
    allowNull: false,
    set(val) { this.setDataValue('codigo', String(val).toUpperCase().trim()); },
  },
  descripcion: {
    type: DataTypes.STRING(120),
    allowNull: true,
  },
  tipo: {
    type: DataTypes.ENUM('porcentaje', 'fijo'),
    allowNull: false,
  },
  valor: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  comercioId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  minimoCompra: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    defaultValue: null,
  },
  usosMaximos: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null,
  },
  usosActuales: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  fechaVencimiento: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  activo: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
}, {
  timestamps: true,
  tableName: 'cupones',
  indexes: [
    { fields: ['comercioId'] },
    { unique: true, fields: ['codigo', 'comercioId'] },
  ],
});

module.exports = Cupon;
