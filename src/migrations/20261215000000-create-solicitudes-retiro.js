'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('solicitudes_retiro', {
      id: {
        type: Sequelize.UUID,
        defaultValue: Sequelize.UUIDV4,
        allowNull: false,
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
      alias: {
        type: Sequelize.STRING(120),
        allowNull: false,
      },
      estado: {
        type: Sequelize.ENUM('pendiente', 'pagado', 'rechazado'),
        allowNull: false,
        defaultValue: 'pendiente',
      },
      motivoRechazo: {
        type: Sequelize.STRING(300),
        allowNull: true,
      },
      resueltoPorId: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      resueltoEn: {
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

    await queryInterface.addIndex('solicitudes_retiro', ['usuarioId']);
    await queryInterface.addIndex('solicitudes_retiro', ['estado']);
    await queryInterface.addIndex('solicitudes_retiro', ['createdAt']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('solicitudes_retiro');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_solicitudes_retiro_estado";');
  },
};
