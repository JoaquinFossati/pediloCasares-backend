const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const ReporteResena = sequelize.define('ReporteResena', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  pedidoId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  comercioId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  reportadoPorId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  motivo: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
  estado: {
    type: DataTypes.ENUM('pendiente', 'descartado', 'comentario_eliminado'),
    defaultValue: 'pendiente',
  },
  resueltoPorId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  resolucionNota: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  resueltoAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
}, {
  tableName: 'reportes_resenas',
  timestamps: true,
});

module.exports = ReporteResena;
