/**
 * Smoke test de solo lectura del flujo de dinero.
 *
 * Verifica, contra un backend ya desplegado, que:
 *  - la configuración global (comisión y envío) sea válida;
 *  - cada comercio exponga el costo de envío y la comisión efectivos,
 *    respetando su override o heredando el global.
 *
 * No modifica datos: se puede correr contra producción sin riesgo.
 *
 * Uso:
 *   QA_BASE_URL=https://mi-backend.up.railway.app npm run qa:dinero
 *   npm run qa:dinero            # por defecto http://127.0.0.1:3000
 */

const BASE = (process.env.QA_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const API = `${BASE}/api`;

const fallos = [];
const ok = (cond, msg) => {
  if (cond) console.log(`✅ ${msg}`);
  else {
    fallos.push(msg);
    console.error(`❌ ${msg}`);
  }
};

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

const getJson = async (path) => {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`GET ${path} respondió ${res.status}`);
  return res.json();
};

(async () => {
  console.log(`\nQA flujo de dinero → ${API}\n`);

  const cfg = await getJson('/configuracion');
  console.log(`Configuración: comisión ${cfg.comisionGlobal}% · envío $${cfg.costoEnvioGlobal}`);

  const comisionGlobal = num(cfg.comisionGlobal);
  const costoEnvioGlobal = num(cfg.costoEnvioGlobal);
  ok(comisionGlobal !== null && comisionGlobal >= 0 && comisionGlobal <= 100,
    `comisión global válida (${cfg.comisionGlobal})`);
  ok(costoEnvioGlobal !== null && costoEnvioGlobal >= 0,
    `costo de envío global válido (${cfg.costoEnvioGlobal})`);

  const comercios = await getJson('/comercios?todos=true');
  ok(Array.isArray(comercios) && comercios.length > 0, `hay ${comercios.length} comercios`);

  let malEnvio = 0;
  let malComision = 0;
  for (const c of comercios) {
    const esperadoEnvio = num(c.costoEnvio) ?? costoEnvioGlobal;
    const esperadoComision = num(c.comisionPorcentaje) ?? comisionGlobal;

    if (num(c.costoEnvioEfectivo) !== esperadoEnvio) {
      malEnvio++;
      console.error(`   - ${c.nombre}: envío efectivo ${c.costoEnvioEfectivo}, esperado ${esperadoEnvio}`);
    }
    if (num(c.comisionPorcentajeEfectivo) !== esperadoComision) {
      malComision++;
      console.error(`   - ${c.nombre}: comisión efectiva ${c.comisionPorcentajeEfectivo}, esperada ${esperadoComision}`);
    }
  }

  ok(malEnvio === 0, `costo de envío efectivo correcto en los ${comercios.length} comercios`);
  ok(malComision === 0, `comisión efectiva correcta en los ${comercios.length} comercios`);

  if (fallos.length === 0) {
    console.log('\n✅ QA OK\n');
    process.exitCode = 0;
    return;
  }
  console.error(`\n❌ QA con ${fallos.length} fallo(s)\n`);
  process.exitCode = 1;
})().catch((err) => {
  console.error(`\n❌ Error ejecutando QA: ${err.message}\n`);
  process.exitCode = 1;
});
