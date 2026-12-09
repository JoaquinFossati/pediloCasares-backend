const { estaDentroDelHorario } = require('../src/jobs/actualizarEstadoComercios');

// Zona America/Argentina/Buenos_Aires (UTC-3 todo el año).
// 2026-01-05 es lunes.
const utc = (iso) => new Date(iso);

describe('estaDentroDelHorario', () => {
  const horarioNormal = {
    lunes: { abierto: true, apertura: '09:00', cierre: '22:00' },
  };

  test('devuelve null sin horarios configurados', () => {
    expect(estaDentroDelHorario(null, utc('2026-01-05T12:00:00Z'))).toBeNull();
  });

  test('abierto dentro del horario (09:00 ART del lunes)', () => {
    expect(estaDentroDelHorario(horarioNormal, utc('2026-01-05T12:00:00Z'))).toBe(true);
  });

  test('cerrado antes de abrir (08:59 ART)', () => {
    expect(estaDentroDelHorario(horarioNormal, utc('2026-01-05T11:59:00Z'))).toBe(false);
  });

  test('cerrado justo al cierre (22:00 ART)', () => {
    expect(estaDentroDelHorario(horarioNormal, utc('2026-01-06T01:00:00Z'))).toBe(false);
  });

  test('cerrado un día sin configuración', () => {
    expect(estaDentroDelHorario(horarioNormal, utc('2026-01-06T12:00:00Z'))).toBe(false);
  });

  test('cerrado si el día está marcado como no abierto', () => {
    const cerrado = { lunes: { abierto: false, apertura: '09:00', cierre: '22:00' } };
    expect(estaDentroDelHorario(cerrado, utc('2026-01-05T12:00:00Z'))).toBe(false);
  });

  describe('horario que cruza la medianoche (20:00 → 02:00)', () => {
    const nocturno = {
      lunes: { abierto: true, apertura: '20:00', cierre: '02:00' },
    };

    test('abierto el lunes a las 23:00 ART', () => {
      expect(estaDentroDelHorario(nocturno, utc('2026-01-06T02:00:00Z'))).toBe(true);
    });

    test('sigue abierto el martes a la 01:00 ART (resto del lunes)', () => {
      expect(estaDentroDelHorario(nocturno, utc('2026-01-06T04:00:00Z'))).toBe(true);
    });

    test('cerrado el martes a las 03:00 ART', () => {
      expect(estaDentroDelHorario(nocturno, utc('2026-01-06T06:00:00Z'))).toBe(false);
    });

    test('cerrado el lunes a las 19:00 ART', () => {
      expect(estaDentroDelHorario(nocturno, utc('2026-01-05T22:00:00Z'))).toBe(false);
    });
  });
});
