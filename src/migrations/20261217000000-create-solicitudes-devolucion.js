'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Guardamos todos los comprobantes de la compra (puede haber más de uno
    // si el cliente cambió/compartió el comprobante varias veces).
    await queryInterface.addColumn('pedidos', 'comprobantes', {
      type: Sequelize.JSONB,
      allowNull: false,
      defaultValue: [],
    });
    await queryInterface.sequelize.query(
      `UPDATE "pedidos"
          SET "comprobantes" = jsonb_build_array("comprobanteUrl")
        WHERE "comprobanteUrl" IS NOT NULL AND "comprobanteUrl" <> ''`
    );

    await queryInterface.createTable('solicitudes_devolucion', {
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
      clienteId: {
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
      motivo: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      origen: {
        type: Sequelize.STRING(30),
        allowNull: false,
        defaultValue: 'ajuste',
      },
      estado: {
        type: Sequelize.ENUM('pendiente', 'aceptada', 'pagada', 'rechazada', 'cancelada'),
        allowNull: false,
        defaultValue: 'pendiente',
      },
      aliasCliente: {
        type: Sequelize.STRING(150),
        allowNull: true,
      },
      comprobantes: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      notaAdmin: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      motivoRechazo: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      resueltoPorId: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      aceptadaEn: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      pagadaEn: {
        type: Sequelize.DATE,
        allowNull: true,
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

    await queryInterface.addIndex('solicitudes_devolucion', ['pedidoId']);
    await queryInterface.addIndex('solicitudes_devolucion', ['clienteId']);
    await queryInterface.addIndex('solicitudes_devolucion', ['estado']);
    await queryInterface.addIndex('solicitudes_devolucion', ['createdAt']);

    // Backfill: pedidos que ya tenían una devolución pendiente antes de esta
    // migración aparecen directamente en la bandeja del admin con su comprobante.
    await queryInterface.sequelize.query(`
      INSERT INTO "solicitudes_devolucion"
        ("id", "pedidoId", "clienteId", "monto", "motivo", "origen", "estado",
         "aliasCliente", "comprobantes", "createdAt", "updatedAt")
      SELECT
        gen_random_uuid(),
        p."id",
        p."clienteId",
        p."reembolsoPendiente",
        'Devolución pendiente por ajuste o cancelación del pedido',
        'ajuste',
        'pendiente',
        u."aliasRetiro",
        COALESCE(p."comprobantes", '[]'::jsonb),
        NOW(),
        NOW()
      FROM "pedidos" p
      JOIN "users" u ON u."id" = p."clienteId"
      WHERE p."reembolsoPendiente" > 0
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('solicitudes_devolucion');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_solicitudes_devolucion_estado";');
    await queryInterface.removeColumn('pedidos', 'comprobantes');
  },
};
