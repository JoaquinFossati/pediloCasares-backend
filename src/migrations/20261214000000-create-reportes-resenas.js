'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('reportes_resenas', {
      id: {
        type: Sequelize.UUID,
        defaultValue: Sequelize.UUIDV4,
        allowNull: false,
        primaryKey: true,
      },
      pedidoId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'pedidos', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      comercioId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'comercios', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      reportadoPorId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      motivo: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      estado: {
        type: Sequelize.ENUM('pendiente', 'descartado', 'comentario_eliminado'),
        allowNull: false,
        defaultValue: 'pendiente',
      },
      resueltoPorId: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      resolucionNota: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      resueltoAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
    });

    await queryInterface.addIndex('reportes_resenas', ['pedidoId']);
    await queryInterface.addIndex('reportes_resenas', ['comercioId']);
    await queryInterface.addIndex('reportes_resenas', ['estado']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('reportes_resenas');
    // limpiar el tipo ENUM creado por Postgres
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_reportes_resenas_estado";');
  },
};
