const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Configuración global de la plataforma (clave/valor).
 *
 * Por ahora se usa para `comision_global`, el porcentaje de comisión que paga
 * el cliente. Cada comercio puede pisarlo con su propio `comisionPorcentaje`.
 */
const Configuracion = sequelize.define('Configuracion', {
  clave: {
    type: DataTypes.STRING,
    primaryKey: true,
    allowNull: false,
  },
  valor: {
    type: DataTypes.STRING,
    allowNull: false,
  },
}, {
  tableName: 'configuraciones',
  timestamps: true,
});

module.exports = Configuracion;
