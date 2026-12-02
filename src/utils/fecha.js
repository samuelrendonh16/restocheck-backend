/**
 * FECHAS EN HORA DE COLOMBIA
 *
 * El servidor (Railway) y PostgreSQL corren en UTC, 5 horas adelante de
 * Colombia. Si "hoy" se calcula en UTC, a partir de las 7 pm las tareas
 * quedan con la fecha del día siguiente. Todo "hoy" debe salir de aquí.
 */

const ZONA_HORARIA = 'America/Bogota';

/** Fecha YYYY-MM-DD en Colombia (hoy, o desplazada `dias` días) */
function hoyColombia(dias = 0) {
    const fecha = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);
    // en-CA formatea como YYYY-MM-DD
    return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA }).format(fecha);
}

/** Misma fecha del mes anterior (en Colombia), YYYY-MM-DD */
function haceUnMesColombia() {
    const [a, m, d] = hoyColombia().split('-').map(Number);
    const fecha = new Date(Date.UTC(a, m - 2, d));
    return fecha.toISOString().split('T')[0];
}

module.exports = { ZONA_HORARIA, hoyColombia, haceUnMesColombia };
