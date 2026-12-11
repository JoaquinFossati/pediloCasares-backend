'use strict';

/**
 * Migración baseline.
 *
 * La base ya existía antes de adoptar migraciones, así que esta migración crea
 * el esquema inicial a partir de los modelos actuales usando sync() SIN alter.
 * En una base existente no modifica columnas: solo crea tablas faltantes y
 * registra la migración en SequelizeMeta.
 *
 * Las próximas migraciones deben ser explícitas (queryInterface), no usar sync().
 */

const TABLES = [
  'admin_socios',
  'notificaciones',  'movimientos_wallet',
  'mensajes',
  'detalles_pedido',
  'variantes_producto',
  'pedidos',
  'transacciones',
  'cupones',
  'productos',
  'categorias',
  'comercios',
  'direcciones',
  'users',
  'configuraciones',
];

module.exports = {
  async up() {
    const sequelize = require('../config/database');
    require('../models');

    await sequelize.sync();

    // El CLI usa su propia conexión para registrar la migración.
    // Cerramos esta para no dejar handles abiertos al terminar.
    await sequelize.close();
  },

  async down(queryInterface) {
    for (const table of TABLES) {
      await queryInterface.sequelize.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    }
  },
};
