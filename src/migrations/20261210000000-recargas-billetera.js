'use strict';

/**
 * Tabla de intenciones de carga de saldo con MercadoPago.
 *
 * La migración baseline crea las tablas que faltan a partir de los modelos,
 * así que en una base nueva esta tabla ya puede existir: en ese caso no
 * hacemos nada para no romper el `db:migrate`.
 */

const TABLA = 'recargas_billetera';
const ENUM = 'enum_recargas_billetera_estado';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    const existentes = tablas.map((t) => (typeof t === 'string' ? t : t.tableName));
    if (existentes.includes(TABLA)) return;

    await queryInterface.createTable(TABLA, {
      id: {
        type: Sequelize.UUID,
        defaultValue: Sequelize.UUIDV4,
        primaryKey: true,
      },
      usuarioId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      monto: {
        type: Sequelize.DECIMAL(15, 2),
        allowNull: false,
      },
      estado: {
        type: Sequelize.ENUM('pendiente', 'aprobada', 'cancelada'),
        allowNull: false,
        defaultValue: 'pendiente',
      },
      mpPreferenciaId: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      mpPaymentId: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    await queryInterface.addIndex(TABLA, ['usuarioId']);
    await queryInterface.addIndex(TABLA, ['estado']);
    await queryInterface.addIndex(TABLA, ['createdAt']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable(TABLA);
    try {
      await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "${ENUM}" CASCADE;`);
    } catch {
      // Si no es Postgres o el tipo ya no existe, no hacemos nada.
    }
  },
};
