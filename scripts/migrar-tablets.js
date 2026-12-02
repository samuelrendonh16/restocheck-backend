/**
 * MIGRACIÓN: módulo Control de tablets
 *
 * Crea las tablas del módulo (si no existen) y, opcionalmente, habilita
 * el módulo en una o varias sedes.
 *
 * Uso:
 *   node scripts/migrar-tablets.js                      # solo crea tablas
 *   node scripts/migrar-tablets.js --habilitar SAJ      # crea tablas y habilita Sajonia (por código de sede)
 *   node scripts/migrar-tablets.js --habilitar SAJ,PPL  # varias sedes
 *
 * Después, encender/apagar sedes se hace desde la app (Tablets > Sedes).
 */

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

function arg(nombre) {
    const i = process.argv.indexOf(nombre);
    return i >= 0 ? process.argv[i + 1] : null;
}

(async () => {
    const pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
    });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const sql = fs.readFileSync(path.join(__dirname, 'migracion-tablets.sql'), 'utf8');
        await client.query(sql);
        console.log('✅ Tablas del módulo de tablets listas');

        const habilitar = arg('--habilitar');
        if (habilitar) {
            const codigos = habilitar.split(',').map(c => c.trim().toUpperCase()).filter(Boolean);
            const { rows } = await client.query(
                `SELECT SedeID AS "id", Nombre AS "nombre", TRIM(CodigoCorto) AS "codigo"
                 FROM Sede WHERE TRIM(CodigoCorto) = ANY($1::text[]) AND Activa = TRUE`,
                [codigos]
            );
            const faltan = codigos.filter(c => !rows.some(r => r.codigo === c));
            if (faltan.length) throw new Error(`Sedes no encontradas: ${faltan.join(', ')}`);
            for (const sede of rows) {
                await client.query(
                    `INSERT INTO SedeModulo (SedeID, Modulo, Habilitado) VALUES ($1, 'TABLETS', TRUE)
                     ON CONFLICT (SedeID, Modulo) DO UPDATE SET Habilitado = TRUE, FechaModificacion = NOW()`,
                    [sede.id]
                );
                console.log(`✅ Módulo de tablets habilitado en ${sede.nombre} (${sede.codigo})`);
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Migración revertida:', error.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
})();
