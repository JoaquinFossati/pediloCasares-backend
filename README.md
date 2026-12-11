# Pintó (PediloCasares)

App de pedidos y delivery local para Carlos Casares, Buenos Aires.

Conecta **clientes**, **comercios**, **repartidores** y **administradores** en una
sola plataforma: catálogo por comercio, carrito, pedidos programados, pagos
online y en efectivo, seguimiento en tiempo real, billetera con reparto de
fondos y panel de administración.

---

## Estructura del proyecto

```
PediloCasares/
├── backend/     API REST + Socket.io + PostgreSQL (Node/Express/Sequelize)
└── frontend/    App móvil (React Native + Expo)
```

Cada carpeta es un repositorio Git independiente.

---

## Stack

**Backend**
- Node.js + Express 5
- PostgreSQL + Sequelize
- JWT (access + refresh token)
- Socket.io (pedidos, chat y ubicación en tiempo real)
- MercadoPago (preferencias + webhook)
- Cloudinary (imágenes), Nodemailer (emails), Expo Push (notificaciones)
- Swagger en `/docs`

**Frontend**
- Expo SDK 54 + React Native 0.81 + React 19
- React Navigation 7 (un navegador por rol)
- Context API (auth, carrito, notificaciones)
- socket.io-client, expo-location, react-native-maps

---

## Requisitos

- Node.js 20+
- PostgreSQL 14+
- Una cuenta de MercadoPago (para pagos online)
- Opcional: cuenta de Cloudinary, SMTP y Google Maps

---

## Backend — puesta en marcha

```bash
cd backend
npm install
cp .env.example .env      # completar las variables
npm run db:migrate        # crea/actualiza el esquema
npm run dev               # desarrollo (nodemon)
```

Variables principales (ver `.env.example` para el listado completo):

| Variable | Descripción |
| --- | --- |
| `DATABASE_URL` | Cadena de conexión PostgreSQL (tiene prioridad sobre `DB_*`) |
| `JWT_SECRET` | Secreto para firmar tokens |
| `MP_ACCESS_TOKEN` / `MP_PUBLIC_KEY` | Credenciales de MercadoPago |
| `MP_WEBHOOK_SECRET` | Clave secreta del webhook (**obligatoria en producción**) |
| `CUENTA_CBU`, `CUENTA_ALIAS`, `CUENTA_TITULAR`, `CUENTA_BANCO` | Datos para transferencias manuales |
| `SMTP_*` | Envío de emails |
| `CLOUDINARY_*` | Subida de imágenes |
| `ALLOWED_ORIGINS` | Orígenes permitidos por CORS, separados por coma |

### Migraciones

El esquema se gestiona con **migraciones**. En producción el servidor **no**
ejecuta `sequelize.sync({ alter: true })`.

```bash
npm run db:migrate          # aplicar migraciones pendientes
npm run db:migrate:status   # ver estado
npm run db:migrate:undo     # revertir la última
```

Para desplegar aplicando migraciones antes de arrancar:

```bash
npm run start:migrate
```

La migración baseline (`src/migrations/20260428000000-baseline.js`) crea las
tablas faltantes usando los modelos. En una base existente no altera columnas:
solo registra la migración como aplicada.

#### Base local desactualizada (solo desarrollo)

Si tu base local ya existía y ves errores como
`no existe la columna Pedido.cuponId`, reconciliá el esquema local una vez:

```bash
npm run db:sync:dev
```

Este comando usa `sync({ alter: true })` **únicamente en desarrollo** y se
bloquea si `NODE_ENV=production`. En producción siempre usá migraciones.

### Seeder (solo desarrollo)

```bash
npm run db:seed
```

El seeder **borra y recrea** toda la base. Está bloqueado con
`NODE_ENV=production` salvo que se pase `ALLOW_SEED=true`, y exige contraseñas
por entorno (`SEED_ADMIN_PASSWORD`, `SEED_USER_PASSWORD`). Las contraseñas de
desarrollo (`admin123`, `123456`) no se permiten en producción.

### Rotar la contraseña del admin

```bash
ADMIN_EMAIL=admin@tudominio.com ADMIN_PASSWORD='una-clave-larga-y-unica' npm run admin:password
```

Cierra las sesiones activas de ese admin (invalida el refresh token).

### Tests

```bash
npm test
```

Cubren los cálculos de dinero (comisión, reparto, cupones), la validación de
firma del webhook de MercadoPago y la restricción de roles.

---

## Frontend — puesta en marcha

```bash
cd frontend
npm install
cp .env.example .env      # definir GOOGLE_MAPS_API_KEY si vas a compilar nativo
npm start                 # Expo
```

- En **Expo Go** el mapa funciona con la API key incluida en Expo Go.
- Para un **APK/AAB** propio hay que definir `GOOGLE_MAPS_API_KEY`; `app.config.js`
  la inyecta en `android.config.googleMaps.apiKey`.
- Las URLs de API/WebSocket están en `src/constants/index.js`.

---

## Roles y flujos

- **Cliente**: busca comercios, arma el carrito, elige delivery o retiro, paga en
  efectivo/transferencia/MercadoPago, sigue el pedido y califica.
- **Comerciante**: administra local, horarios, productos (con variantes, precio
  por peso e importación Excel), pedidos, cupones y billetera.
- **Delivery**: toma pedidos disponibles, comparte ubicación GPS, confirma
  retiro/entrega con código y cobra su tarifa.
- **Admin**: aprueba comercios, gestiona usuarios, socios, comisiones y
  supervisa métricas y dinero.

### Flujo del dinero (billetera)

1. Cuando se confirma un pago online, el total queda en **standby** en el admin.
2. Al entregarse el pedido, el cliente ya pagó pedido + envío + comisión:
   - el **comerciante** recibe el 100% del subtotal (sin descuentos),
   - el **delivery** recibe el costo de envío,
   - el **admin** se queda la comisión del servicio (menos el cupón, si hubo).
   La comisión se configura **global** en Admin → Comercios y admite un valor
   propio por comercio (si está vacío, hereda el global). Se calcula sobre el
   subtotal antes del cupón.
3. En efectivo, el delivery cobra el total en mano y se queda el envío. Su
   billetera se debita solo por pedido + comisión (total − envío) y el admin
   recibe ese monto antes de repartir. El envío no se acredita online.
4. Los retiros son débitos contables con alias de destino.
5. **Carga de saldo autoservicio**: delivery y comerciante pueden cargar saldo con
   MercadoPago desde la app. La carga se crea como *pendiente* y el saldo se
   acredita **solo** cuando MercadoPago confirma el pago (idempotente). No existe
   auto-acreditación: el saldo siempre está respaldado por un pago real.

> En desarrollo (backend en IP local) MercadoPago no puede alcanzar el webhook,
> así que la app consulta el estado del pago al volver del checkout
> (`GET /api/wallet/recargas/:id`). En producción, con `MP_WEBHOOK_URL` público,
> la acreditación llega también por webhook.

---

## Seguridad — checklist de producción

- [ ] `JWT_SECRET` largo y único.
- [ ] `MP_WEBHOOK_SECRET` configurado (el webhook valida firma HMAC).
- [ ] `MP_WEBHOOK_URL` con una URL pública HTTPS (requerido para acreditar recargas por webhook).
- [ ] Datos bancarios en variables del backend (`CUENTA_*`), nunca en la app.
- [ ] Contraseñas del seeder rotadas; `NODE_ENV=production`.
- [ ] `ALLOWED_ORIGINS` restringido.
- [ ] HTTPS y backups de base de datos.
- [ ] Migraciones aplicadas (`npm run db:migrate`).

---

## Roadmap / pendientes

- Alertas de crash y logs estructurados (Sentry / similar).
- Tests de integración del ciclo completo de pedido.
- Retiros con transferencia real y conciliación (hoy es registro contable).
- Publicación en tiendas: build final, privacidad y términos.
- Actualizar `CONTEXTO_PROYECTO.txt` (quedó desactualizado frente al código).
