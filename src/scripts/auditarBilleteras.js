/**
 * Auditoría de solo lectura de las billeteras.
 *
 * Verifica contra la base configurada (.env o DATABASE_URL):
 *  1. Que el saldo de cada usuario coincida con la suma de sus movimientos.
 *  2. Que cada movimiento sea aritméticamente consistente
 *     (saldoAnterior + monto con signo = saldoNuevo).
 *  3. Que no haya pedidos entregados sin distribución de fondos.
 *  4. Que toda devolución pagada de un pedido cuyo pago fue acreditado al admin
 *     tenga su débito correspondiente en la billetera del admin.
 *  5. Que el reparto por pedido coincida con las reglas de negocio actuales
 *     (comerciante = subtotal, delivery = envío, admin = comisión − cupón;
 *     en efectivo el delivery rinde total − envío / el comerciante rinde la
 *     comisión neta de cupón).
 *
 * No modifica datos. Uso:
 *   npm run qa:billeteras
 *   DATABASE_URL=postgres://... npm run qa:billeteras
 */

const sequelize = require('../config/database');
sequelize.options.logging = false;
const {
  User, Comercio, Pedido, MovimientoWallet, SolicitudDevolucion,
} = require('../models');
const { calcularComision, round2 } = require('../utils/money');

const fallos = [];
const ok = (cond, msg) => {
  if (cond) console.log(`✅ ${msg}`);
  else {
    fallos.push(msg);
    console.error(`❌ ${msg}`);
  }
};
const num = (v) => parseFloat(v) || 0;
const fmt = (n) => `$${num(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

(async () => {
  console.log('\nAuditoría de billeteras (solo lectura)\n');

  const [usuarios, comercios, pedidos, movimientos, devoluciones] = await Promise.all([
    User.findAll({ attributes: ['id', 'nombre', 'email', 'rol', 'saldo', 'createdAt'], order: [['createdAt', 'ASC']] }),
    Comercio.findAll({ attributes: ['id', 'nombre', 'usuarioId', 'comisionPorcentaje'] }),
    Pedido.findAll({
      attributes: [
        'id', 'numeroPedido', 'estado', 'tipoEntrega', 'metodoPago', 'comercioId', 'deliveryId',
        'subtotal', 'costoEnvio', 'descuento', 'comision', 'total',
        'pagoAcreditadoAdmin', 'pagoDistribuido', 'createdAt',
      ],
    }),
    MovimientoWallet.findAll({
      attributes: [
        'id', 'usuarioId', 'pedidoId', 'tipo', 'concepto', 'monto',
        'saldoAnterior', 'saldoNuevo', 'descripcion', 'createdAt',
      ],
      order: [['createdAt', 'ASC']],
    }),
    SolicitudDevolucion.findAll({
      attributes: ['id', 'pedidoId', 'monto', 'estado', 'pagadaEn', 'createdAt'],
    }),
  ]);

  const usuarioPorId = new Map(usuarios.map((u) => [u.id, u]));
  const comercioPorId = new Map(comercios.map((c) => [c.id, c]));
  const pedidoPorId = new Map(pedidos.map((p) => [p.id, p]));
  const admin = usuarios.find((u) => u.rol === 'admin') || null;

  // ── 1 y 2. Saldos y movimientos ──────────────────────────────────────────
  const movsPorUsuario = new Map();
  let movsInconsistentes = 0;
  for (const m of movimientos) {
    if (!movsPorUsuario.has(m.usuarioId)) movsPorUsuario.set(m.usuarioId, []);
    movsPorUsuario.get(m.usuarioId).push(m);

    const monto = num(m.monto);
    const firmado = m.tipo === 'credito' ? monto : -monto;
    if (Math.abs(num(m.saldoAnterior) + firmado - num(m.saldoNuevo)) > 0.009) {
      movsInconsistentes++;
      console.error(`   - Movimiento ${m.id} (${m.concepto}): ${fmt(m.saldoAnterior)} ${firmado >= 0 ? '+' : '-'} ${fmt(monto)} ≠ ${fmt(m.saldoNuevo)}`);
    }
  }
  ok(movsInconsistentes === 0, `movimientos con aritmética consistente (${movimientos.length} revisados)`);

  const diferenciasSaldo = [];
  for (const u of usuarios) {
    const movs = movsPorUsuario.get(u.id) || [];
    const esperado = round2(movs.reduce((s, m) => s + (m.tipo === 'credito' ? num(m.monto) : -num(m.monto)), 0));
    const actual = round2(u.saldo);
    if (Math.abs(actual - esperado) > 0.009) {
      diferenciasSaldo.push({ u, actual, esperado });
    }
  }
  for (const d of diferenciasSaldo) {
    console.error(`   - ${d.u.nombre || d.u.email} (${d.u.rol}): saldo ${fmt(d.actual)}, según movimientos ${fmt(d.esperado)} (dif. ${fmt(d.actual - d.esperado)})`);
  }
  ok(
    diferenciasSaldo.length === 0,
    `saldo de cada usuario coincide con sus movimientos (${usuarios.length} usuarios)`
  );

  // ── 3. Pedidos entregados sin distribuir ─────────────────────────────────
  const sinDistribuir = pedidos.filter((p) => p.estado === 'entregado' && !p.pagoDistribuido);
  for (const p of sinDistribuir) {
    console.error(`   - Pedido #${p.numeroPedido} entregado con pagoDistribuido=false`);
  }
  ok(sinDistribuir.length === 0, 'todos los pedidos entregados tienen la distribución aplicada');

  // ── 4. Devoluciones pagadas con débito al admin ──────────────────────────
  const movsPorPedido = new Map();
  for (const m of movimientos) {
    if (!m.pedidoId) continue;
    if (!movsPorPedido.has(m.pedidoId)) movsPorPedido.set(m.pedidoId, []);
    movsPorPedido.get(m.pedidoId).push(m);
  }

  const devolucionesPagadas = devoluciones.filter((d) => d.estado === 'pagada');
  const devolucionesSinDebito = [];
  for (const d of devolucionesPagadas) {
    const pedido = pedidoPorId.get(d.pedidoId);
    if (!pedido || !pedido.pagoAcreditadoAdmin) continue; // el pago nunca entró a la billetera del admin
    const debitado = (movsPorPedido.get(d.pedidoId) || [])
      .filter((m) => m.usuarioId === admin?.id
        && m.tipo === 'debito'
        && m.concepto === 'ajuste'
        && String(m.descripcion || '').startsWith('Devolución a cliente'))
      .reduce((s, m) => s + num(m.monto), 0);
    const devuelto = round2(
      devolucionesPagadas
        .filter((x) => x.pedidoId === d.pedidoId)
        .reduce((s, x) => s + num(x.monto), 0)
    );
    if (Math.abs(debitado - devuelto) > 0.009) {
      devolucionesSinDebito.push({ d, pedido, debitado, devuelto });
      break; // se reporta una vez por pedido
    }
  }
  for (const x of devolucionesSinDebito) {
    console.error(`   - Pedido #${x.pedido.numeroPedido}: devoluciones pagadas ${fmt(x.devuelto)}, debitado al admin ${fmt(x.debitado)}`);
  }
  ok(
    devolucionesSinDebito.length === 0,
    `devoluciones pagadas debitadas de la billetera del admin (${devolucionesPagadas.length} revisadas)`
  );

  // ── 5. Reparto por pedido según reglas actuales ──────────────────────────
  const distribucionesMal = [];
  for (const p of pedidos.filter((x) => x.pagoDistribuido)) {
    const comercio = comercioPorId.get(p.comercioId);
    const comercianteId = comercio?.usuarioId || null;
    const subtotal = num(p.subtotal);
    const costoEnvio = num(p.costoEnvio);
    const descuento = num(p.descuento);
    const total = num(p.total);

    let comision;
    let legado = false;
    if (p.comision !== null && p.comision !== undefined) comision = round2(p.comision);
    else {
      legado = true;
      comision = calcularComision(subtotal, comercio?.comisionPorcentaje ?? 2);
    }

    const comercianteShare = legado ? round2(subtotal - comision) : subtotal;

    let esperadoComerciante;
    let esperadoDelivery;
    const esperadoAdminBase = round2(comision - descuento);

    if (p.tipoEntrega === 'retiro') {
      if (p.metodoPago === 'efectivo') {
        // El comerciante cobró el total en mano; por billetera ajusta (descuento − comisión).
        esperadoComerciante = round2(descuento - comision);
      } else {
        esperadoComerciante = comercianteShare;
      }
      esperadoDelivery = 0;
    } else if (p.metodoPago === 'efectivo') {
      esperadoComerciante = comercianteShare;
      esperadoDelivery = round2(-(total - costoEnvio));
    } else {
      esperadoComerciante = comercianteShare;
      esperadoDelivery = round2(costoEnvio);
    }

    const movs = movsPorPedido.get(p.id) || [];
    const neto = (usuarioId) => round2(
      movs.filter((m) => m.usuarioId === usuarioId)
        .reduce((s, m) => s + (m.tipo === 'credito' ? num(m.monto) : -num(m.monto)), 0)
    );

    const realComerciante = comercianteId ? neto(comercianteId) : 0;
    const realDelivery = p.deliveryId ? neto(p.deliveryId) : 0;
    const realAdmin = admin ? neto(admin.id) : 0;

    // Si hay devoluciones pagadas nuevas, el neto del admin incluye el débito;
    // se compara contra el esperado menos lo efectivamente debitado para devoluciones.
    const debitoDevoluciones = admin
      ? movs
        .filter((m) => m.usuarioId === admin.id
          && m.tipo === 'debito'
          && m.concepto === 'ajuste'
          && String(m.descripcion || '').startsWith('Devolución a cliente'))
        .reduce((s, m) => s + num(m.monto), 0)
      : 0;

    // Neto esperado del admin para el pedido:
    // - retiro en efectivo: comisión − cupón (el comerciante cobró el total en mano).
    // - resto: lo acreditado como pago_recibido − lo pagado al comerciante/delivery
    //   − las devoluciones efectivamente debitadas.
    let esperadoAdminNet;
    if (p.tipoEntrega === 'retiro' && p.metodoPago === 'efectivo') {
      esperadoAdminNet = esperadoAdminBase;
    } else {
      const creditoCliente = admin
        ? movs
          .filter((m) => m.usuarioId === admin.id && m.tipo === 'credito' && m.concepto === 'pago_recibido')
          .reduce((s, m) => s + num(m.monto), 0)
        : 0;
      const pagosAdmin = round2(
        comercianteShare + (p.tipoEntrega === 'delivery' && p.metodoPago !== 'efectivo' ? costoEnvio : 0)
      );
      esperadoAdminNet = round2(creditoCliente - pagosAdmin - debitoDevoluciones);
    }

    const difs = [];
    if (comercianteId && Math.abs(realComerciante - esperadoComerciante) > 0.009) {
      difs.push(`comerciante real ${fmt(realComerciante)} vs esperado ${fmt(esperadoComerciante)}`);
    }
    if (p.tipoEntrega === 'delivery' && p.deliveryId && Math.abs(realDelivery - esperadoDelivery) > 0.009) {
      difs.push(`delivery real ${fmt(realDelivery)} vs esperado ${fmt(esperadoDelivery)}`);
    }
    if (admin && Math.abs(realAdmin - esperadoAdminNet) > 0.009) {
      difs.push(`admin real ${fmt(realAdmin)} vs esperado ${fmt(esperadoAdminNet)}`);
    }
    if (difs.length) {
      distribucionesMal.push({ p, difs });
    }
  }
  for (const x of distribucionesMal) {
    console.error(`   - Pedido #${x.p.numeroPedido} (${x.p.tipoEntrega}/${x.p.metodoPago}): ${x.difs.join('; ')}`);
  }
  const conDistribucion = pedidos.filter((p) => p.pagoDistribuido).length;
  ok(
    distribucionesMal.length === 0,
    `reparto correcto en los ${conDistribucion} pedidos distribuidos`
  );

  // Resumen de billeteras
  if (admin) {
    console.log(`\nBilletera admin (${admin.nombre || admin.email}): ${fmt(admin.saldo)}`);
  }

  if (fallos.length === 0) {
    console.log('\n✅ Auditoría OK\n');
  } else {
    console.error(`\n❌ Auditoría con ${fallos.length} punto(s) a revisar\n`);
    process.exitCode = 1;
  }
})().catch((err) => {
  console.error('\n❌ Error ejecutando auditoría:', err.message || err, '\n');
  process.exitCode = 1;
}).finally(async () => {
  try { await sequelize.close(); } catch {}
});
