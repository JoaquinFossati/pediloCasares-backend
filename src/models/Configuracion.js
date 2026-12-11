const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Configuración global de la plataforma (clave/valor).
 *
 * Se usa para `comision_global` y `costo_envio_global`, los valores que paga
 * el cliente. Cada comercio puede pisarlos con su propio `comisionPorcentaje`
 * y `costoEnvio`.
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
