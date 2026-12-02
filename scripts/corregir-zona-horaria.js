/**
 * CORRECCIÓN ÚNICA: ejecuciones guardadas en UTC -> hora de Colombia
 *
 * Hasta noviembre de 2026 PostgreSQL (Railway) trabajaba en UTC, así que
 * CURRENT_DATE / CURRENT_TIME / NOW() guardaban la hora 5 horas adelantada.
 * Un cierre hecho a las 9 pm del 13 quedó como 02:00 del día 14.
 * Desde el cambio en config/database.js todo se guarda en hora de Colombia;
 * este script corrige lo anterior.
 *
 * Qué cambia (solo ejecuciones con EjecucionID entre --desde-id y --hasta-id):
 *   Ejecucion:        FechaEjecucion + HoraInicio, HoraFin, FechaFinalizacion, FechaCreacion  (-5 h)
 *   EjecucionDetalle: FechaRespuesta (-5 h)
 * Colombia no tiene horario de verano: el desfase es siempre 5 horas.
 *
 * Uso:
 *   node scripts/corregir-zona-horaria.js --hasta-id 2400            # simulación (no cambia nada)
 *   node scripts/corregir-zona-horaria.js --hasta-id 2400 --aplicar  # aplica en una transacción
 *
 * --hasta-id: la última ejecución creada con el código viejo (antes del
 *   despliegue con la zona horaria). Las posteriores ya están bien: NO incluirlas.
 * --desde-id: por defecto 53 (las de junio-septiembre son de la BD anterior
 *   en SQL Server, que ya guardaba hora local).
 */

require('dotenv').config({ quiet: true });
const { Pool } = require('pg');

function arg(nombre, porDefecto) {
    const i = process.argv.indexOf(nombre);
    return i >= 0 ? process.argv[i + 1] : porDefecto;
}

const desdeId = parseInt(arg('--desde-id', '53'));
const hastaId = parseInt(arg('--hasta-id', ''));
const aplicar = process.argv.includes('--aplicar');

if (!hastaId) {
    console.error('Falta --hasta-id (última ejecución creada con el código viejo)');
    process.exit(1);
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

const RANGO = 'EjecucionID BETWEEN $1 AND $2';

(async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const antes = await client.query(`
            SELECT COUNT(*) AS "total",
                   SUM(CASE WHEN HoraInicio < '05:00' THEN 1 ELSE 0 END) AS "cambianDeDia"
            FROM Ejecucion WHERE ${RANGO}
        `, [desdeId, hastaId]);
        console.log(`Ejecuciones en el rango ${desdeId}-${hastaId}: ${antes.rows[0].total}`);
        console.log(`  de ellas pasan al día anterior (hechas de 7 pm a 12 am): ${antes.rows[0].cambianDeDia || 0}`);

        const muestra = await client.query(`
            SELECT EjecucionID AS "id", NombreSede AS "sede",
                   TO_CHAR(FechaEjecucion + HoraInicio, 'YYYY-MM-DD HH24:MI') AS "guardado",
                   TO_CHAR(FechaEjecucion + HoraInicio - INTERVAL '5 hours', 'YYYY-MM-DD HH24:MI') AS "corregido"
            FROM Ejecucion WHERE ${RANGO}
            ORDER BY EjecucionID DESC LIMIT 5
        `, [desdeId, hastaId]);
        console.table(muestra.rows);

        const det = await client.query(`
            UPDATE EjecucionDetalle SET FechaRespuesta = FechaRespuesta - INTERVAL '5 hours'
            WHERE ${RANGO} AND FechaRespuesta IS NOT NULL
        `, [desdeId, hastaId]);

        const eje = await client.query(`
            UPDATE Ejecucion SET
                FechaEjecucion    = (FechaEjecucion + HoraInicio - INTERVAL '5 hours')::date,
                HoraInicio        = HoraInicio - INTERVAL '5 hours',
                HoraFin           = HoraFin - INTERVAL '5 hours',
                FechaFinalizacion = FechaFinalizacion - INTERVAL '5 hours',
                FechaCreacion     = FechaCreacion - INTERVAL '5 hours'
            WHERE ${RANGO}
        `, [desdeId, hastaId]);

        console.log(`Ejecucion: ${eje.rowCount} filas | EjecucionDetalle: ${det.rowCount} filas`);

        if (aplicar) {
            await client.query('COMMIT');
            console.log('✅ Cambios aplicados.');
        } else {
            await client.query('ROLLBACK');
            console.log('ℹ️  Simulación: no se cambió nada. Agrega --aplicar para guardar.');
        }
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error (no se cambió nada):', error.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
})();
