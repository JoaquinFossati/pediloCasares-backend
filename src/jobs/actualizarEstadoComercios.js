const { Comercio } = require('../models');

const INTERVALO_MS = 60 * 1000; // cada 60 segundos

const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
// Variante con tilde por si los datos se cargaron así.
const DIAS_ALT = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

const ZONA = 'America/Argentina/Buenos_Aires';

const partesAhora = (ahora = new Date()) => {
  // Obtenemos día y hora en la zona horaria de Argentina, sin importar
  // en qué zona corra el servidor (Railway suele estar en UTC).
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONA,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const partes = fmt.formatToParts(ahora).reduce((acc, p) => {
    acc[p.type] = p.value;
    return acc;
  }, {});

  const mapaDias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const diaIndex = mapaDias[partes.weekday];
  const hora = parseInt(partes.hour, 10) % 24;
  const minuto = parseInt(partes.minute, 10);

  return {
    diaIndex,
    minutos: hora * 60 + minuto,
  };
};

const aMinutos = (hora) => {
  if (!hora || typeof hora !== 'string') return null;
  const [h, m] = hora.split(':');
  const hh = parseInt(h, 10);
  const mm = parseInt(m, 10);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
  return hh * 60 + mm;
};

const configDelDia = (horariosSemana, diaIndex) => {
  if (!horariosSemana) return null;
  return (
    horariosSemana[DIAS[diaIndex]] ||
    horariosSemana[DIAS_ALT[diaIndex]] ||
    null
  );
};

/**
 * Calcula si un comercio debería estar abierto según su horario semanal.
 * Devuelve true/false, o null si no hay datos de horario para decidir.
 *
 * Soporta horarios que cruzan la medianoche (ej: 20:00 → 02:00).
 */
const estaDentroDelHorario = (horariosSemana, ahora = new Date()) => {
  if (!horariosSemana) return null;

  const { diaIndex, minutos } = partesAhora(ahora);

  const revisarDia = (index, soloCruceMedianoche) => {
    const config = configDelDia(horariosSemana, index);
    if (!config || !config.abierto) return false;

    const apertura = aMinutos(config.apertura);
    const cierre   = aMinutos(config.cierre);
    if (apertura === null || cierre === null) return false;

    const cruzaMedianoche = apertura > cierre;

    if (soloCruceMedianoche) {
      return cruzaMedianoche && minutos < cierre;
    }
    if (!cruzaMedianoche) {
      return minutos >= apertura && minutos < cierre;
    }
    return minutos >= apertura;
  };

  // Horario del día actual
  if (revisarDia(diaIndex, false)) return true;

  // Restos del horario del día anterior que cruzaron la medianoche
  const diaAnterior = (diaIndex + 6) % 7;
  if (revisarDia(diaAnterior, true)) return true;

  return false;
};

const sincronizarComercios = async () => {
  try {
    const comercios = await Comercio.findAll({
      where: { estado: ['abierto', 'cerrado'] },
      attributes: ['id', 'nombre', 'estado', 'horariosSemana'],
    });

    const ahora = new Date();

    for (const comercio of comercios) {
      const deberiaAbrir = estaDentroDelHorario(comercio.horariosSemana, ahora);
      if (deberiaAbrir === null) continue;

      const nuevoEstado = deberiaAbrir ? 'abierto' : 'cerrado';
      if (comercio.estado !== nuevoEstado) {
        await comercio.update({ estado: nuevoEstado });
        console.log(`[job] ${comercio.nombre}: ${comercio.estado} → ${nuevoEstado} (horario)`);
      }
    }
  } catch (err) {
    console.error('[job] Error al sincronizar horarios de comercios:', err.message);
  }
};

const iniciarJob = (io) => {
  sincronizarComercios();

  const interval = setInterval(sincronizarComercios, INTERVALO_MS);
  if (interval.unref) interval.unref();

  console.log('[job] Sincronización automática de horarios activa (cada 60s)');
};

module.exports = { iniciarJob, sincronizarComercios, estaDentroDelHorario };
