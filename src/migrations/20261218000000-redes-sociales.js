'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('users', 'redesSociales', {
      type: Sequelize.JSONB,
      allowNull: true,
    });
    await queryInterface.addColumn('comercios', 'redesSociales', {
      type: Sequelize.JSONB,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('comercios', 'redesSociales');
    await queryInterface.removeColumn('users', 'redesSociales');
  },
};
