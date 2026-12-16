'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'pedidos';

    await queryInterface.addColumn(table, 'montoPagado', {
      type: Sequelize.DECIMAL(15, 2),
      allowNull: false,
      defaultValue: 0,
    });
    await queryInterface.addColumn(table, 'montoInformado', {
      type: Sequelize.DECIMAL(15, 2),
      allowNull: false,
      defaultValue: 0,
    });
    await queryInterface.addColumn(table, 'reembolsoPendiente', {
      type: Sequelize.DECIMAL(15, 2),
      allowNull: false,
      defaultValue: 0,
    });
    await queryInterface.addColumn(table, 'comprobanteUrl', {
      type: Sequelize.TEXT,
      allowNull: true,
    });
    await queryInterface.addColumn(table, 'comprobanteMonto', {
      type: Sequelize.DECIMAL(15, 2),
      allowNull: true,
    });
    await queryInterface.addColumn(table, 'comprobanteAt', {
      type: Sequelize.DATE,
      allowNull: true,
    });
    await queryInterface.addColumn(table, 'alertaPagoEn', {
      type: Sequelize.DATE,
      allowNull: true,
    });

    // Backfill: pedidos ya pagados/informados antes de esta migración.
    await queryInterface.sequelize.query(
      `UPDATE "${table}" SET "montoPagado" = "total", "montoInformado" = "total" WHERE "pagoEstado" = 'pagado'`
    );
    await queryInterface.sequelize.query(
      `UPDATE "${table}" SET "montoInformado" = "total" WHERE "pagoEstado" = 'informado'`
    );
  },

  async down(queryInterface) {
    const table = 'pedidos';
    await queryInterface.removeColumn(table, 'alertaPagoEn');
    await queryInterface.removeColumn(table, 'comprobanteAt');
    await queryInterface.removeColumn(table, 'comprobanteMonto');
    await queryInterface.removeColumn(table, 'comprobanteUrl');
    await queryInterface.removeColumn(table, 'reembolsoPendiente');
    await queryInterface.removeColumn(table, 'montoInformado');
    await queryInterface.removeColumn(table, 'montoPagado');
  },
};
