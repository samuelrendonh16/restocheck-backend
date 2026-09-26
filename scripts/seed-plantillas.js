/**
 * SEED GENÉRICO DE PLANTILLAS desde un JSON
 *
 * Formato del JSON:
 *   {
 *     "plantillas": [{ codigo, tipo, categoria, nombre, descripcion,
 *                      items: [{ titulo, descripcion, tipoRespuesta? }] }],
 *     "actualizaciones": [{ codigo, antes, despues }]   // opcional: renombra el título de un item
 *   }
 *
 * - Todo en UNA transacción.
 * - Las plantillas cuyo Codigo ya existe se saltan (se puede re-ejecutar sin duplicar).
 *
 * Uso:
 *   node scripts/seed-plantillas.js scripts/data/plantillas-docs-2.json            -> dry-run (ROLLBACK)
 *   node scripts/seed-plantillas.js scripts/data/plantillas-docs-2.json --commit   -> guarda
 */

require('dotenv').config();
const fs = require('fs');
const { Pool } = require('pg');

const COMMIT = process.argv.includes('--commit');
const ARCHIVO = process.argv.slice(2).find(a => !a.startsWith('--'));
const EMPRESA_ID = 1;
const CREADO_POR = 'SEED-DOCS';

async function main() {
    if (!ARCHIVO) throw new Error('Falta la ruta del JSON');
    const data = JSON.parse(fs.readFileSync(ARCHIVO, 'utf8'));

    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const cats = await db.query(`
            SELECT cp.CategoriaID AS "id", cp.Codigo AS "codigo", tp.TipoPlantillaID AS "tipoId", tp.Codigo AS "tipo"
            FROM CategoriaPlantilla cp
            INNER JOIN TipoPlantilla tp ON cp.TipoPlantillaID = tp.TipoPlantillaID
        `);
        const cat = Object.fromEntries(cats.rows.map(c => [c.codigo, c]));

        const existentes = await db.query(
            `SELECT Codigo AS "codigo" FROM Plantilla WHERE EmpresaID = $1 AND Codigo IS NOT NULL`,
            [EMPRESA_ID]
        );
        const yaExiste = new Set(existentes.rows.map(r => r.codigo));

        let creadas = 0, saltadas = 0, totalItems = 0;
        for (const p of data.plantillas) {
            if (yaExiste.has(p.codigo)) { saltadas++; continue; }

            const c = cat[p.categoria];
            if (!c || c.tipo !== p.tipo) throw new Error(`Categoría inválida para ${p.codigo}: ${p.categoria}`);

            const r = await db.query(`
                INSERT INTO Plantilla (EmpresaID, TipoPlantillaID, CategoriaID, Codigo, Nombre, Descripcion, CreadoPor)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING PlantillaID AS "id"
            `, [EMPRESA_ID, c.tipoId, c.id, p.codigo, p.nombre, p.descripcion, CREADO_POR]);

            for (const [i, it] of p.items.entries()) {
                await db.query(`
                    INSERT INTO PlantillaItem (PlantillaID, Titulo, Descripcion, Orden, TipoRespuesta, EsCritico)
                    VALUES ($1, $2, $3, $4, $5, FALSE)
                `, [r.rows[0].id, it.titulo, it.descripcion, i + 1, it.tipoRespuesta || 'CUMPLE_NO_CUMPLE']);
            }
            creadas++;
            totalItems += p.items.length;
        }

        let actualizados = 0;
        for (const a of data.actualizaciones || []) {
            const r = await db.query(`
                UPDATE PlantillaItem pi SET Titulo = $3
                FROM Plantilla p
                WHERE pi.PlantillaID = p.PlantillaID AND p.Codigo = $1 AND pi.Titulo = $2
            `, [a.codigo, a.antes, a.despues]);
            actualizados += r.rowCount;
        }

        console.log(`Plantillas creadas: ${creadas} (${totalItems} items) · ya existían: ${saltadas}`);
        console.log(`Items renombrados: ${actualizados}`);

        if (COMMIT) {
            await db.query('COMMIT');
            console.log('COMMIT hecho.');
        } else {
            await db.query('ROLLBACK');
            console.log('DRY-RUN: ROLLBACK hecho, no se guardó nada. Usa --commit para guardar.');
        }
    } catch (err) {
        await db.query('ROLLBACK');
        throw err;
    } finally {
        db.release();
        await pool.end();
    }
}

main().catch(err => {
    console.error('ERROR, ROLLBACK:', err.message);
    process.exitCode = 1;
});
