const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Producto = sequelize.define('Producto', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  comercioId: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  categoriaId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  descripcion: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  precio: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  foto: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  disponible: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
  },
  orden: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  permiteMedia: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  tiempoPreparacion: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  tieneVariantes: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false,
  },
  precioVariable: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false,
    comment: 'Si true, cada variante tiene su propio precio',
  },
  unidadesMaximas: {
    type:      DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null,
    comment:   'Unidades totales a distribuir entre variantes (ej: 12 para una docena)',
  },
  vendePorPeso: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false,
    comment: 'Si true, el producto se vende por peso/volumen (precio es por unidad de medida)',
  },
  unidadPeso: {
    type: DataTypes.STRING(20),
    allowNull: true,
    comment: 'Unidad de medida: kg, g, lt, ml, unidad',
  },
  pasoPeso: {
    type: DataTypes.DECIMAL(8, 3),
    allowNull: true,
    comment: 'Incremento mínimo de selección (ej: 0.25 para pasos de 250g cuando unidad=kg)',
  },
  pesoMinimo: {
    type: DataTypes.DECIMAL(8, 3),
    allowNull: true,
    comment: 'Cantidad mínima de pedido; si null, usa pasoPeso como mínimo',
  },
}, {
  tableName: 'productos',
  timestamps: true,
  indexes: [
    { fields: ['comercioId'] },
    { fields: ['disponible'] },
  ],
});

module.exports = Producto;
