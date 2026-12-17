/**
 * Test de integración del ciclo de pedido y reparto de dinero.
 *
 * Levanta el backend real (proceso hijo) contra una base PostgreSQL dedicada
 * (`pedilocasares_test`), que se recrea en cada corrida. No toca la base de
 * desarrollo ni requiere MercadoPago: la confirmación de transferencias se hace
 * con el endpoint manual del admin.
 *
 * Cubre:
 *   1. delivery + transferencia: comercio cobra subtotal, delivery el envío y
 *      el admin la comisión.
 *   2. delivery + efectivo: el delivery rinde `total − envío` y el envío no se
 *      le acredita online (lo cobró en mano).
 *   3. retiro + efectivo: el comercio transfiere solo la comisión al admin.
 *   4. cupón mayor a la comisión: el admin absorbe la diferencia.
 *   5. efectivo sin saldo suficiente: el delivery no puede tomar el pedido.
 *
 * Uso: npm run test:integracion
 */

const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');

require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });

// La base de test se define antes de cargar los modelos.
const DB_TEST = process.env.DB_TEST_NAME || 'pedilocasares_test';
if (!/_test$/.test(DB_TEST) || DB_TEST === process.env.DB_NAME) {
  throw new Error(`Nombre de base de test inseguro: "${DB_TEST}". Debe terminar en _test.`);
}
process.env.DB_NAME = DB_TEST;
process.env.NODE_ENV = 'test';

const PORT = 3000 + (process.pid % 1000);
const API = `http://127.0.0.1:${PORT}/api`;
const RAIZ = path.resolve(__dirname, '..', '..');

const HORAS = {};

jest.setTimeout(120000);

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const crearBase = async () => {
  const admin = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD,
    database: 'postgres',
  });
  await admin.connect();
  await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
    [DB_TEST]
  );
  await admin.query(`DROP DATABASE IF EXISTS "${DB_TEST}"`);
  await admin.query(`CREATE DATABASE "${DB_TEST}"`);
  await admin.end();
};

const crearFixtures = async (models) => {
  const { User, Comercio, Producto, Cupon } = models;

  HORAS.admin = await User.create({
    email: 'admin@test.local', password: 'test1234', nombre: 'Admin',
    telefono: '2390000001', rol: 'admin',
  });
  HORAS.cliente = await User.create({
    email: 'cliente@test.local', password: 'test1234', nombre: 'Cliente',
    telefono: '2390000002', rol: 'cliente',
  });
  HORAS.comerciante = await User.create({
    email: 'comercio@test.local', password: 'test1234', nombre: 'Comerciante',
    telefono: '2390000003', rol: 'comerciante',
  });
  HORAS.delivery = await User.create({
    email: 'delivery@test.local', password: 'test1234', nombre: 'Delivery',
    telefono: '2390000004', rol: 'delivery',
  });

  HORAS.comercio = await Comercio.create({
    nombre: 'Comercio Test',
    direccion: 'Calle Falsa 123',
    usuarioId: HORAS.comerciante.id,
    estado: 'abierto',
    tipo: 'Comida',
    latitud: null,
    longitud: null,
    costoEnvio: null,          // hereda el global (50)
    comisionPorcentaje: null,  // hereda el global (2%)
  });

  HORAS.producto = await Producto.create({
    comercioId: HORAS.comercio.id,
    nombre: 'Producto Test',
    precio: 1000,
    disponible: true,
  });

  HORAS.cupon = await Cupon.create({
    comercioId: HORAS.comercio.id,
    codigo: 'GRATIS',
    descripcion: 'Cupón de prueba',
    tipo: 'porcentaje',
    valor: 100,
    minimoCompra: 0,
    usosActuales: 0,
    activo: true,
  });
};

const api = async (metodo, ruta, { token, body } = {}) => {
  const res = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const texto = await res.text();
  let data;
  try { data = JSON.parse(texto); } catch { data = texto; }
  if (!res.ok) {
    const err = new Error(`${metodo} ${ruta} → ${res.status}: ${texto}`);
    err.status = res.status;
    throw err;
  }
  return data;
};

const login = async (email) => {
  const data = await api('POST', '/auth/login', { body: { email, password: 'test1234' } });
  return data.accessToken;
};

const tokens = {};

const saldo = async (models, usuario) => {
  const u = await models.User.findByPk(usuario.id);
  return parseFloat(u.saldo);
};

const totalMovimientos = async (models, usuario, pedidoId, concepto) => {
  return models.MovimientoWallet.count({
    where: { usuarioId: usuario.id, pedidoId, ...(concepto ? { concepto } : {}) },
  });
};

const crearPedido = (body) => api('POST', '/pedidos', {
  token: tokens.cliente,
  body: {
    comercioId: HORAS.comercio.id,
    items: [{ productoId: HORAS.producto.id, cantidad: 2 }],
    direccionEntrega: 'Av. Test 456',
    metodoPago: 'transferencia',
    billetera: 'mercadopago',
    ...body,
  },
});

const prepararYListo = async (pedidoId) => {
  await api('PATCH', `/pedidos/${pedidoId}/estado`, { token: tokens.comerciante, body: { estado: 'preparando' } });
  await api('PATCH', `/pedidos/${pedidoId}/estado`, { token: tokens.comerciante, body: { estado: 'listo' } });
};

const entregarDelivery = async (models, pedidoId) => {
  await api('POST', `/pedidos/${pedidoId}/aceptar`, { token: tokens.delivery });
  const p = await models.Pedido.findByPk(pedidoId);
  await api('POST', `/pedidos/${pedidoId}/confirmar-retiro`, {
    token: tokens.delivery,
    body: { codigo: p.codigoRetiro },
  });
  await api('POST', `/pedidos/${pedidoId}/confirmar-entrega`, {
    token: tokens.delivery,
    body: { codigo: p.codigoEntrega },
  });
};

let servidor;
let models;
let sequelize;

const esperarServidor = async () => {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (res.ok) return;
    } catch {
      // todavía arrancando
    }
    await dormir(250);
  }
  throw new Error('El backend de test no arrancó a tiempo');
};

beforeAll(async () => {
  await crearBase();

  models = require('../../src/models');
  sequelize = require('../../src/config/database');
  await sequelize.sync({ force: true });
  await crearFixtures(models);

  let log = '';
  servidor = spawn(process.execPath, ['src/app.js'], {
    cwd: RAIZ,
    env: {
      ...process.env,
      DB_NAME: DB_TEST,
      NODE_ENV: 'test',
      PORT: String(PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servidor.stdout.on('data', (d) => { log += d.toString(); });
  servidor.stderr.on('data', (d) => { log += d.toString(); });
  servidor.on('exit', (codigo) => {
    if (codigo !== null && codigo !== 0) console.error(`[test] backend salió con ${codigo}:\n${log}`);
  });

  try {
    await esperarServidor();
  } catch (err) {
    throw new Error(`${err.message}\n--- logs ---\n${log}`);
  }

  tokens.admin = await login('admin@test.local');
  tokens.cliente = await login('cliente@test.local');
  tokens.comerciante = await login('comercio@test.local');
  tokens.delivery = await login('delivery@test.local');
});

afterAll(async () => {
  if (servidor && servidor.exitCode === null) {
    servidor.kill();
    await Promise.race([
      new Promise((r) => servidor.once('exit', r)),
      dormir(5000),
    ]);
  }
  if (sequelize) await sequelize.close();
});

describe('ciclo de pedido y reparto de dinero', () => {
  test('delivery + transferencia: comercio cobra subtotal, delivery el envío y admin la comisión', async () => {
    const pedido = await crearPedido({ tipoEntrega: 'delivery' });

    // subtotal 2000 + envío 50 + comisión 40
    expect(parseFloat(pedido.subtotal)).toBe(2000);
    expect(parseFloat(pedido.costoEnvio)).toBe(50);
    expect(parseFloat(pedido.comision)).toBe(40);
    expect(parseFloat(pedido.total)).toBe(2090);
    expect(pedido.pagoEstado).toBe('pendiente');

    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(2090);

    await prepararYListo(pedido.id);
    await entregarDelivery(models, pedido.id);

    const final = await models.Pedido.findByPk(pedido.id);
    expect(final.estado).toBe('entregado');
    expect(final.pagoEstado).toBe('pagado');
    expect(final.pagoAcreditadoAdmin).toBe(true);
    expect(final.pagoDistribuido).toBe(true);

    expect(await saldo(models, HORAS.comerciante)).toBe(2000);
    expect(await saldo(models, HORAS.delivery)).toBe(50);
    expect(await saldo(models, HORAS.admin)).toBe(40);

    // Un segundo reparto debe rechazarse (idempotencia).
    const err = await api('POST', `/pedidos/${pedido.id}/redistribuir`, { token: tokens.admin })
      .then(() => null).catch((e) => e);
    expect(err?.status).toBe(409);
  });

  test('delivery + efectivo: el delivery rinde total − envío y no cobra el envío online', async () => {
    await models.User.update({ saldo: 5000 }, { where: { id: HORAS.delivery.id } });

    const pedido = await crearPedido({ tipoEntrega: 'delivery', metodoPago: 'efectivo', billetera: null });
    expect(pedido.pagoEstado).toBeNull();
    expect(parseFloat(pedido.total)).toBe(2090);

    await prepararYListo(pedido.id);
    await entregarDelivery(models, pedido.id);

    // Rindió 2090 − 50 = 2040. El envío quedó en su bolsillo, no en la wallet.
    expect(await saldo(models, HORAS.delivery)).toBe(5000 - 2040);
    expect(await saldo(models, HORAS.admin)).toBe(40 + 2040 - 2000);
    expect(await saldo(models, HORAS.comerciante)).toBe(2000 + 2000);

    expect(await totalMovimientos(models, HORAS.delivery, pedido.id, 'efectivo_cobrado')).toBe(1);
    expect(await totalMovimientos(models, HORAS.delivery, pedido.id, 'delivery')).toBe(0);
  });

  test('retiro + efectivo: el comercio rinde solo la comisión al admin', async () => {
    const pedido = await crearPedido({
      tipoEntrega: 'retiro',
      metodoPago: 'efectivo',
      billetera: null,
      direccionEntrega: 'Retiro en el local',
    });
    expect(parseFloat(pedido.costoEnvio)).toBe(0);
    expect(parseFloat(pedido.total)).toBe(2040);

    await prepararYListo(pedido.id);
    await api('PATCH', `/pedidos/${pedido.id}/estado`, {
      token: tokens.comerciante,
      body: { estado: 'entregado', codigoVerificacion: pedido.codigoEntrega },
    });

    expect(await saldo(models, HORAS.comerciante)).toBe(4000 - 40);
    expect(await saldo(models, HORAS.admin)).toBe(80 + 40);
    expect(await saldo(models, HORAS.delivery)).toBe(2960);

    const final = await models.Pedido.findByPk(pedido.id);
    expect(final.pagoDistribuido).toBe(true);
  });

  test('cupón mayor a la comisión: el admin absorbe la diferencia', async () => {
    const pedido = await crearPedido({ tipoEntrega: 'delivery', cuponCodigo: 'GRATIS' });

    // descuento 2000 (100%), total = 2000 + 50 + 40 − 2000 = 90
    expect(parseFloat(pedido.descuento)).toBe(2000);
    expect(parseFloat(pedido.total)).toBe(90);

    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(120 + 90);

    await prepararYListo(pedido.id);
    await entregarDelivery(models, pedido.id);

    // Recibió 90 y pagó 2000 + 50: pierde 1960 en este pedido.
    expect(await saldo(models, HORAS.admin)).toBe(-1840);
    expect(await saldo(models, HORAS.comerciante)).toBe(5960);
    expect(await saldo(models, HORAS.delivery)).toBe(3010);

    // El contador de usos se incrementa fuera de la transacción.
    let usos = 0;
    for (let i = 0; i < 20 && usos !== 1; i++) {
      await dormir(100);
      await HORAS.cupon.reload();
      usos = HORAS.cupon.usosActuales;
    }
    expect(usos).toBe(1);
  });

  test('efectivo sin saldo suficiente: el delivery no puede tomar el pedido', async () => {
    await models.User.update({ saldo: 0 }, { where: { id: HORAS.delivery.id } });

    const pedido = await crearPedido({ tipoEntrega: 'delivery', metodoPago: 'efectivo', billetera: null });
    await prepararYListo(pedido.id);

    const err = await api('POST', `/pedidos/${pedido.id}/aceptar`, { token: tokens.delivery })
      .then(() => null).catch((e) => e);
    expect(err?.status).toBe(400);
    expect(String(err.message)).toContain('Saldo Insuficiente');

    const final = await models.Pedido.findByPk(pedido.id);
    expect(final.deliveryId).toBeNull();
  });
  test('devoluciones: pedido editado genera solicitud con comprobante, alias y avisos al cliente', async () => {
    const pedido = await crearPedido({ tipoEntrega: 'delivery', forzar: true });

    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });

    // Simulamos que el cliente ya compartió comprobante y configuró alias.
    await models.Pedido.update(
      { comprobanteUrl: 'https://example.test/comprobante.jpg', comprobantes: ['https://example.test/comprobante.jpg'] },
      { where: { id: pedido.id } }
    );
    await models.User.update({ aliasRetiro: 'cliente.test.alias' }, { where: { id: HORAS.cliente.id } });

    // El cliente reduce el pedido sin motivo: debe rechazarse.
    const sinMotivo = await api('PUT', `/pedidos/${pedido.id}/items`, {
      token: tokens.cliente,
      body: { items: [{ productoId: HORAS.producto.id, cantidad: 1 }] },
    }).then(() => null).catch((e) => e);
    expect(sinMotivo?.status).toBe(400);

    // El cliente reduce el pedido: 2 -> 1 producto. Devolución = 2090 - 1070 = 1020.
    const editado = await api('PUT', `/pedidos/${pedido.id}/items`, {
      token: tokens.cliente,
      body: {
        items: [{ productoId: HORAS.producto.id, cantidad: 1 }],
        motivoDevolucion: 'Saqué un producto porque me equivoqué al pedir',
      },
    });
    expect(parseFloat(editado.reembolsoPendiente)).toBe(1020);

    const solicitud = await models.SolicitudDevolucion.findOne({ where: { pedidoId: pedido.id } });
    expect(solicitud).toBeTruthy();
    expect(solicitud.estado).toBe('pendiente');
    expect(parseFloat(solicitud.monto)).toBe(1020);
    expect(solicitud.motivo).toBe('Saqué un producto porque me equivoqué al pedir');
    expect(solicitud.aliasCliente).toBe('cliente.test.alias');
    expect(Array.isArray(solicitud.comprobantes)).toBe(true);
    expect(solicitud.comprobantes).toContain('https://example.test/comprobante.jpg');

    const lista = await api('GET', '/devoluciones/admin', { token: tokens.admin });
    const item = lista.find(d => d.pedidoId === pedido.id);
    expect(item).toBeTruthy();
    expect(item.estado).toBe('pendiente');
    expect(item.comprobantes).toContain('https://example.test/comprobante.jpg');
    expect(item.aliasCliente).toBe('cliente.test.alias');

    await api('PATCH', `/devoluciones/admin/${solicitud.id}/aceptar`, { token: tokens.admin });
    const trasAceptar = await models.SolicitudDevolucion.findByPk(solicitud.id);
    expect(trasAceptar.estado).toBe('aceptada');
    const notiAceptada = await models.Notificacion.findOne({
      where: { usuarioId: HORAS.cliente.id, titulo: 'Devolución aceptada' },
    });
    expect(notiAceptada).toBeTruthy();

    await api('PATCH', `/devoluciones/admin/${solicitud.id}/pagar`, { token: tokens.admin });
    const trasPagar = await models.SolicitudDevolucion.findByPk(solicitud.id);
    const pedidoFinal = await models.Pedido.findByPk(pedido.id);
    expect(trasPagar.estado).toBe('pagada');
    expect(parseFloat(pedidoFinal.reembolsoPendiente)).toBe(0);
    const notiPagada = await models.Notificacion.findOne({
      where: { usuarioId: HORAS.cliente.id, titulo: 'Devolución realizada' },
    });
    expect(notiPagada).toBeTruthy();
  });

  test('devoluciones: cliente solicita devolución de pedido entregado con motivo obligatorio', async () => {
    const pedido = await crearPedido({ tipoEntrega: 'delivery', forzar: true });
    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });
    await models.Pedido.update(
      { comprobanteUrl: 'https://example.test/comprobante2.jpg', comprobantes: ['https://example.test/comprobante2.jpg'] },
      { where: { id: pedido.id } }
    );
    await prepararYListo(pedido.id);
    await entregarDelivery(models, pedido.id);

    // Sin motivo -> 400
    const sinMotivo = await api('POST', '/devoluciones/solicitar', {
      token: tokens.cliente,
      body: { pedidoId: pedido.id },
    }).then(() => null).catch((e) => e);
    expect(sinMotivo?.status).toBe(400);

    const res = await api('POST', '/devoluciones/solicitar', {
      token: tokens.cliente,
      body: { pedidoId: pedido.id, motivo: 'El pedido llegó en mal estado' },
    });
    expect(res.devolucion.estado).toBe('pendiente');
    expect(parseFloat(res.devolucion.monto)).toBe(2090);
    expect(res.devolucion.motivo).toBe('El pedido llegó en mal estado');
    expect(res.devolucion.origen).toBe('solicitud');
    expect(res.devolucion.comprobantes).toContain('https://example.test/comprobante2.jpg');

    const ped = await models.Pedido.findByPk(pedido.id);
    expect(parseFloat(ped.reembolsoPendiente)).toBe(2090);

    const notiAdmin = await models.Notificacion.findOne({
      where: { usuarioId: HORAS.admin.id, titulo: 'Nueva solicitud de devolución' },
    });
    expect(notiAdmin).toBeTruthy();
    expect(notiAdmin.data?.solicitudDevolucionId).toBe(res.devolucion.id);
    expect(notiAdmin.data?.screen).toBe('DevolucionPago');

    const notiCliente = await models.Notificacion.findOne({
      where: { usuarioId: HORAS.cliente.id, titulo: 'Solicitud de devolución enviada' },
    });
    expect(notiCliente).toBeTruthy();
  });

  test('perfil: redes sociales en admin/comercio y configuracion de servicio tecnico', async () => {
    const perfilAdmin = await api('PATCH', '/usuarios/perfil', {
      token: tokens.admin,
      body: {
        redesSociales: {
          instagram: '@pinto',
          facebook: 'https://facebook.com/pinto',
          whatsapp: '5492390123456',
          tiktok: '',
          web: 'pinto.com.ar',
        },
      },
    });
    expect(perfilAdmin.redesSociales).toEqual({
      instagram: '@pinto',
      facebook: 'https://facebook.com/pinto',
      whatsapp: '5492390123456',
      web: 'pinto.com.ar',
    });

    const servicio = await api('PUT', '/configuracion/servicio-tecnico', {
      token: tokens.admin,
      body: { texto: 'Escribinos por ayuda', instagram: '@soporte', whatsapp: '5492390000000' },
    });
    expect(servicio.instagram).toBe('@soporte');
    const publico = await api('GET', '/configuracion/servicio-tecnico');
    expect(publico.texto).toBe('Escribinos por ayuda');
    expect(publico.whatsapp).toBe('5492390000000');

    const errNoAdmin = await api('PUT', '/configuracion/servicio-tecnico', {
      token: tokens.cliente,
      body: { texto: 'no permitido' },
    }).then(() => null).catch((e) => e);
    expect(errNoAdmin?.status).toBe(403);

    const comercioActualizado = await api('PATCH', `/comercios/${HORAS.comercio.id}`, {
      token: tokens.comerciante,
      body: { redesSociales: { instagram: '@comerciotest', whatsapp: '5492390111111', campoRaro: 'x' } },
    });
    expect(comercioActualizado.redesSociales).toEqual({
      instagram: '@comerciotest',
      whatsapp: '5492390111111',
    });
    const comercioPublico = await api('GET', `/comercios/${HORAS.comercio.id}`);
    expect(comercioPublico.redesSociales.instagram).toBe('@comerciotest');
  });

  test('retiro + efectivo con cupón: el comerciante cobra el subtotal y el admin absorbe el cupón', async () => {
    const adminAntes = await saldo(models, HORAS.admin);
    const comercianteAntes = await saldo(models, HORAS.comerciante);

    const pedido = await crearPedido({
      tipoEntrega: 'retiro',
      metodoPago: 'efectivo',
      billetera: null,
      direccionEntrega: 'Retiro en el local',
      cuponCodigo: 'GRATIS',
      forzar: true,
    });
    expect(parseFloat(pedido.subtotal)).toBe(2000);
    expect(parseFloat(pedido.descuento)).toBe(2000);
    expect(parseFloat(pedido.comision)).toBe(40);
    // 2000 + 0 envío + 40 comisión − 2000 cupón = 40
    expect(parseFloat(pedido.total)).toBe(40);

    await prepararYListo(pedido.id);
    await api('PATCH', `/pedidos/${pedido.id}/estado`, {
      token: tokens.comerciante,
      body: { estado: 'entregado', codigoVerificacion: pedido.codigoEntrega },
    });

    // El comerciante cobró $40 en mano: por billetera recibe $1960 y completa el subtotal.
    expect(await saldo(models, HORAS.comerciante)).toBe(r2(comercianteAntes + 1960));
    // El admin absorbe la diferencia del cupón: 40 − 2000 = −1960.
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes - 1960));

    const final = await models.Pedido.findByPk(pedido.id);
    expect(final.pagoDistribuido).toBe(true);
  });

  test('pedido editado a la baja estando informado: acredita lo recibido, debita la devolución y reparte el total final', async () => {
    const adminAntes = await saldo(models, HORAS.admin);
    const comercianteAntes = await saldo(models, HORAS.comerciante);
    const deliveryAntes = await saldo(models, HORAS.delivery);

    const pedido = await crearPedido({ tipoEntrega: 'delivery', forzar: true }); // total 2090
    await api('PATCH', `/pagos/${pedido.id}/informar-transferencia`, { token: tokens.cliente });

    // Reduce de 2 productos a 1: total 1000 + 50 + 20 = 1070; devolución 1020.
    const editado = await api('PUT', `/pedidos/${pedido.id}/items`, {
      token: tokens.cliente,
      body: {
        items: [{ productoId: HORAS.producto.id, cantidad: 1 }],
        motivoDevolucion: 'Me arrepentí de un producto',
      },
    });
    expect(parseFloat(editado.total)).toBe(1070);
    expect(parseFloat(editado.reembolsoPendiente)).toBe(1020);

    // El admin confirma el pago: debe acreditar los $2090 que el cliente había transferido.
    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes + 2090));

    const solicitud = await models.SolicitudDevolucion.findOne({ where: { pedidoId: pedido.id } });
    expect(solicitud).toBeTruthy();
    expect(parseFloat(solicitud.monto)).toBe(1020);
    await api('PATCH', `/devoluciones/admin/${solicitud.id}/pagar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes + 2090 - 1020));

    await prepararYListo(pedido.id);
    await entregarDelivery(models, pedido.id);

    // Reparto sobre el total final: comerciante 1000, delivery 50, admin 20 de comisión.
    expect(await saldo(models, HORAS.comerciante)).toBe(r2(comercianteAntes + 1000));
    expect(await saldo(models, HORAS.delivery)).toBe(r2(deliveryAntes + 50));
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes + 20));
  });

  test('marcar reembolso resuelto debita la devolución de la billetera del admin una sola vez', async () => {
    const adminAntes = await saldo(models, HORAS.admin);

    const pedido = await crearPedido({ tipoEntrega: 'delivery', forzar: true });
    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes + 2090));

    await api('PATCH', `/pedidos/${pedido.id}/estado`, {
      token: tokens.cliente,
      body: { estado: 'cancelado', motivoCancelacion: 'Ya no lo necesito' },
    });

    const res = await api('POST', `/pedidos/${pedido.id}/reembolso-resuelto`, { token: tokens.admin });
    expect(res.ok).toBe(true);
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes));

    const segunda = await api('POST', `/pedidos/${pedido.id}/reembolso-resuelto`, { token: tokens.admin })
      .then(() => null).catch((e) => e);
    expect(segunda?.status).toBe(400);
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes));
  });

  test('retiros: solicitud, detalle admin, pago, rechazo con reintegro y aviso con pantalla de retiro', async () => {
    const comerciante = await models.User.findByPk(HORAS.comerciante.id);
    await comerciante.update({ saldo: 1000, aliasRetiro: 'comercio.retiro' });

    const res1 = await api('POST', '/wallet/retiro', {
      token: tokens.comerciante,
      body: { monto: 400 },
    });
    expect(res1.saldoNuevo).toBe(600);
    expect(res1.solicitud.estado).toBe('pendiente');
    expect(parseFloat(res1.solicitud.monto)).toBe(400);

    const lista = await api('GET', '/wallet/admin/retiros', { token: tokens.admin });
    const item = lista.find((r) => r.id === res1.solicitud.id);
    expect(item).toBeTruthy();
    expect(item.monto).toBe(400);
    expect(item.alias).toBe('comercio.retiro');
    expect(item.usuario.rol).toBe('comerciante');
    expect(item.usuario.email).toBe('comercio@test.local');
    expect(item.usuario.saldo).toBe(600);
    expect(item.usuario).toHaveProperty('telefono');

    const detalle = await api('GET', `/wallet/admin/retiros/${res1.solicitud.id}`, { token: tokens.admin });
    expect(detalle.id).toBe(res1.solicitud.id);
    expect(detalle.usuario.nombre).toBe('Comerciante');

    // La notificación al admin lleva directo a la pantalla de pago del retiro.
    let notif = null;
    for (let i = 0; i < 20 && !notif; i++) {
      notif = await models.Notificacion.findOne({
        where: { usuarioId: HORAS.admin.id, titulo: 'Nueva solicitud de retiro' },
      });
      if (!notif) await dormir(100);
    }
    expect(notif).toBeTruthy();
    expect(notif.data?.screen).toBe('RetiroPago');
    expect(notif.data?.solicitudRetiroId).toBe(res1.solicitud.id);

    const pagado = await api('PATCH', `/wallet/admin/retiros/${res1.solicitud.id}/pagar`, { token: tokens.admin });
    expect(pagado.ok).toBe(true);
    expect(pagado.solicitud.estado).toBe('pagado');

    const repetido = await api('PATCH', `/wallet/admin/retiros/${res1.solicitud.id}/pagar`, { token: tokens.admin })
      .then(() => null).catch((e) => e);
    expect(repetido?.status).toBe(400);
    expect(await saldo(models, HORAS.comerciante)).toBe(600);

    const res2 = await api('POST', '/wallet/retiro', {
      token: tokens.comerciante,
      body: { monto: 200 },
    });
    expect(res2.saldoNuevo).toBe(400);
    const rechazado = await api('PATCH', `/wallet/admin/retiros/${res2.solicitud.id}/rechazar`, {
      token: tokens.admin,
      body: { motivo: 'Alias incorrecto' },
    });
    expect(rechazado.ok).toBe(true);
    expect(rechazado.solicitud.estado).toBe('rechazado');
    expect(await saldo(models, HORAS.comerciante)).toBe(600);
  });

  test('devolución pagada antes de confirmar un pago informado: luego acredita solo el total vigente', async () => {
    const adminAntes = await saldo(models, HORAS.admin);
    const comercianteAntes = await saldo(models, HORAS.comerciante);
    const deliveryAntes = await saldo(models, HORAS.delivery);

    const pedido = await crearPedido({ tipoEntrega: 'delivery', forzar: true });
    await api('PATCH', `/pagos/${pedido.id}/informar-transferencia`, { token: tokens.cliente });
    await api('PUT', `/pedidos/${pedido.id}/items`, {
      token: tokens.cliente,
      body: {
        items: [{ productoId: HORAS.producto.id, cantidad: 1 }],
        motivoDevolucion: 'Cambio de pedido',
      },
    });
    const solicitud = await models.SolicitudDevolucion.findOne({ where: { pedidoId: pedido.id } });
    expect(parseFloat(solicitud.monto)).toBe(1020);

    // El admin paga la devolución antes de confirmar la transferencia.
    await api('PATCH', `/devoluciones/admin/${solicitud.id}/pagar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes));

    // Al confirmar, solo debe acreditar el total vigente (1070), no los 2090 informados.
    await api('PATCH', `/pagos/${pedido.id}/confirmar`, { token: tokens.admin });
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes + 1070));

    await prepararYListo(pedido.id);
    await entregarDelivery(models, pedido.id);
    expect(await saldo(models, HORAS.comerciante)).toBe(r2(comercianteAntes + 1000));
    expect(await saldo(models, HORAS.delivery)).toBe(r2(deliveryAntes + 50));
    expect(await saldo(models, HORAS.admin)).toBe(r2(adminAntes + 20));
  });

  test('las notificaciones al cliente no muestran el número ni el ID del pedido', async () => {
    const [notifs, pedidos] = await Promise.all([
      models.Notificacion.findAll({ where: { usuarioId: HORAS.cliente.id } }),
      models.Pedido.findAll({ attributes: ['numeroPedido'] }),
    ]);
    const numeros = pedidos.map((p) => String(p.numeroPedido)).filter(Boolean);
    expect(notifs.length).toBeGreaterThan(0);

    const sospechosas = [];
    for (const n of notifs) {
      const txt = `${n.titulo || ''} ${n.mensaje || ''}`;
      if (
        /\bCS-\d{4}-\d{4,}\b/.test(txt)
        || numeros.some((num) => txt.includes(num))
        || /pedido\s*#/i.test(txt)
      ) {
        sospechosas.push({ titulo: n.titulo, mensaje: n.mensaje });
      }
    }
    expect(sospechosas).toEqual([]);
  });

});

