# Deploy a producción

Guía para publicar el backend (Railway) y el APK (EAS), y verificar que el flujo de
dinero quedó sano. Los pasos marcados con 👤 requieren tus cuentas/credenciales.

---

## 1. Backend en Railway

> **Estado actual:** Railway trial vencido (deploy bloqueado por facturación). Alternativa lista: Render (blueprint `backend/render.yaml`) o cualquier host con Docker (`backend/Dockerfile`). Los pasos de variables/migraciones aplican igual.

### 1.1 Opción A — Render (alternativa recomendada, free tier)

1. Crear cuenta en [Render](https://render.com) y conectar el repo `pediloCasares-backend` (rama `main`).
2. New -> Blueprint, apuntar al repo (usa `backend/render.yaml`). Crea el web service + Postgres y corre `npm run start:migrate`.
3. Cargar las variables marcadas `sync: false` (MP, Cloudinary, SMTP, cuenta, BASE_URL/ALLOWED_ORIGINS con la URL real de Render).
4. Verificar `https://TU-BACKEND.onrender.com/health`.

> Nota: el plan free de Render "duerme" el servicio tras inactividad (primer request tarda ~1 min) y la Postgres free tiene límites; alcanza para pruebas/MVP.

### 1.1b Opción B — Railway

### 1.1 Proyecto y base de datos (Railway)

1. Crear un proyecto en Railway y agregar el plugin **PostgreSQL**.
2. Conectar el repo `pediloCasares-backend` (rama `main`).
3. Si el repo contiene `backend/` como subcarpeta, configurar **Root Directory** = `backend`.

> El archivo `backend/railway.json` ya define el comando de arranque
> `npm run start:migrate`, que corre `sequelize-cli db:migrate` y recién después
> levanta el servidor. Así las migraciones se aplican solas en cada deploy.

### 1.2 Variables de entorno 👤

Cargar en **Variables** del servicio (ver `backend/.env.example`):

| Variable | Obligatoria | Notas |
|---|---|---|
| `NODE_ENV` | sí | `production` |
| `DATABASE_URL` | sí | La provee el plugin de PostgreSQL |
| `JWT_SECRET` | sí | Largo y único |
| `MP_ACCESS_TOKEN` | sí | Credencial **productiva** (el error 145 es por usar vendedor de prueba) |
| `MP_PUBLIC_KEY` | sí | Pública de la misma cuenta |
| `MP_WEBHOOK_URL` | sí | `https://TU-BACKEND.up.railway.app/api/pagos/mp/webhook` |
| `MP_WEBHOOK_SECRET` | sí | Panel de MercadoPago → Webhooks |
| `BASE_URL` | recomendada | `https://TU-BACKEND.up.railway.app` (fallback del webhook) |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | sí | Fotos de productos/comercios |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` | para recuperar contraseña | Gmail con contraseña de aplicación |
| `CUENTA_CBU` / `CUENTA_ALIAS` / `CUENTA_TITULAR` / `CUENTA_BANCO` | sí | Datos para transferencias |
| `ALLOWED_ORIGINS` | sí | Restringir a los dominios reales |
| `BCRYPT_SALT_ROUNDS` | opcional | 10 por defecto |
| `JWT_ACCESS_EXPIRES` / `JWT_REFRESH_EXPIRES` | opcional | `24h` / `7d` |

No hace falta `GOOGLE_MAPS_API_KEY` en el backend: se usa en la app (mapas).

### 1.3 Primer deploy

1. Deploy. Revisar logs: `Conexión a PostgreSQL exitosa` y las migraciones aplicadas.
2. Probar `https://TU-BACKEND.up.railway.app/health` → debe responder OK.
3. Documentación: `https://TU-BACKEND.up.railway.app/docs`.

### 1.4 Datos iniciales (solo base nueva) 👤

Si la base está vacía, correr el seeder una vez de forma controlada:

```bash
# En Railway → Settings → Deploy → Run Command (o local apuntando DATABASE_URL de prod)
ALLOW_SEED=true SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... SEED_USER_PASSWORD=... npm run db:seed
```

Luego volver `ALLOW_SEED=false`. Si la base ya tiene datos, **no** correr el seeder;
para cambiar la clave del admin usar `npm run admin:password`.

### 1.5 Migraciones incluidas

Estas ya corren automáticamente con `start:migrate`:

- `20261210000000-recargas-billetera.js`
- `20261211000000-comision-cliente.js`
- `20261212000000-configuracion-comision-global.js`
- `20261213000000-configuracion-costo-envio-global.js`
- `20261214000000-create-reportes-resenas.js` (reportes/moderación de reseñas)

Verificar estado: `npm run db:migrate:status`.

### 1.6 Ensayo local contra una base limpia (recomendado)

Antes de deployar, validá que las migraciones construyan el esquema completo
desde cero (en desarrollo se usa `sequelize.sync`, así que una migración rota
puede pasar desapercibida). Ejemplo con PostgreSQL local:

```bash
# 1. Crear una base descartable
createdb pedilocasares_migtest

# 2. Migrar desde cero (sin sync)
DB_NAME=pedilocasares_migtest npm run db:migrate
DB_NAME=pedilocasares_migtest npm run db:seed

# 3. Arrancar como producción y verificar
NODE_ENV=production DB_NAME=pedilocasares_migtest PORT=3100 node src/app.js

# En otra terminal:
curl http://127.0.0.1:3100/health
QA_BASE_URL=http://127.0.0.1:3100 npm run qa:dinero
```

Si `qa:dinero` sale con código 0, el deploy tiene el esquema y la configuración
esperados. Borrar la base de prueba al terminar.

---

## 2. Frontend / APK

### 2.1 Apuntar al backend nuevo

Opción A (recomendada, sin editar código): definir `EXPO_PUBLIC_API_URL` al build.

```bash
EXPO_PUBLIC_API_URL=https://TU-BACKEND.up.railway.app npx eas build -p android --profile preview
```

Opción B: actualizar `PROD_URL` en `frontend/src/constants/index.js`.

> `PROD_URL` actual (`pedilocasares-backend-production.up.railway.app`) devuelve 404.
> Hay que reemplazarla por la URL real del nuevo deploy.

### 2.2 Build 👤

```bash
cd frontend
npx eas build -p android --profile preview   # APK instalable
```

El perfil `preview` genera APK. El perfil `production` genera AAB para la tienda.

### 2.3 Instalación

Descargar el APK del link de EAS e instalarlo. Es un build de producción:
toma la URL de `PROD_URL` / `EXPO_PUBLIC_API_URL`, no Metro.

---

## 3. QA post-deploy

### 3.0 Regresión local antes de deployar

```bash
cd backend
npm test                    # 76 unitarios
npm run test:integracion    # 5 E2E: ciclos de pedido y reparto de dinero
```

El test de integración recrea la base `pedilocasares_test`, levanta el backend
en un puerto libre y verifica los saldos de admin, comercio y delivery en los
cuatro ciclos de dinero. Requiere PostgreSQL local.

### 3.1 Smoke automático (solo lectura, seguro en prod) 👤

```bash
cd backend
QA_BASE_URL=https://TU-BACKEND.up.railway.app npm run qa:dinero
```

Verifica que la configuración global sea válida y que todos los comercios
expongan bien su costo de envío y comisión efectivos.

### 3.2 Prueba manual del flujo de dinero

- [ ] Login con admin, comerciante, delivery y cliente.
- [ ] Pedido **delivery + efectivo**: el cliente paga total; el delivery rinde `total − envío` y se queda el envío.
- [ ] Pedido **delivery + online**: se acredita subtotal al comercio, envío al delivery y comisión al admin.
- [ ] Pedido **retiro**: sin envío; comercio recibe subtotal, admin la comisión.
- [ ] Pedido con **cupón** mayor a la comisión: el admin absorbe la diferencia.
- [ ] Cambiar **comisión general** y **envío general** desde Admin → Comercios; verificar que los comercios sin override tomen el nuevo valor.
- [ ] Poner un **override** por comercio y comprobar que el pedido usa ese valor.
- [ ] Probar los botones **Limpiar costos propios** / **Limpiar comisiones propias** y ver que vuelvan a heredar el general.
- [ ] **Recarga de billetera**: pagar con MP productivo y verificar que el saldo se acredite una sola vez.
- [ ] Cancelaciones y pedidos programados.

---

## 4. Seguridad

- [ ] `JWT_SECRET` único y largo.
- [ ] `MP_WEBHOOK_SECRET` configurado (el webhook valida firma).
- [ ] `ALLOWED_ORIGINS` restringido.
- [ ] `ALLOW_SEED=false` en producción.
- [ ] Backups de PostgreSQL activados.
- [ ] Credenciales de MercadoPago **productivas** (no de vendedor de prueba).

---

## 5. Rollback

- **Backend**: Railway → Deployments → redeploy de una versión anterior.
- **Base**: las migraciones no tienen rollback automático; restaurar backup si hiciera falta.
- **App**: reinstalar el APK anterior.

> Las migraciones son de esquema aditivo (tablas/columnas nuevas y columnas
> pasadas a nullable), así que un rollback de código no rompe la base.
