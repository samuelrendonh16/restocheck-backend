/**
 * Fecha de hoy en Colombia (YYYY-MM-DD), sin depender de la zona horaria
 * del servidor (Railway corre en UTC).
 */
function hoyColombia() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

module.exports = { hoyColombia };
