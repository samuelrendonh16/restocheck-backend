/**
 * SEED: plantillas de los documentos oficiales + sedes + usuarios admin
 *
 * Carga en UNA transacción:
 *   1. Sedes: crea "Campestre" y "San José"; renombra "San José Sajonia" -> "Sajonia".
 *   2. Desactiva las plantillas de prueba (Activa = FALSE; su historial de ejecuciones se conserva).
 *   3. Plantillas + items desde scripts/data/plantillas-docs.json
 *      (Checklist Maestro de Apertura, Auditoría Maestra de Apertura, Auditoría Maestra de Operación Continua).
 *   4. Usuarios admin por sede + auditora general, con contraseña aleatoria.
 *
 * Uso:
 *   node scripts/seed-docs.js            -> dry-run: ejecuta todo y hace ROLLBACK
 *   node scripts/seed-docs.js --commit   -> guarda los cambios y escribe las credenciales en
 *                                           ../credenciales-admins.csv (fuera del repo)
 *
 * Es idempotente a nivel de seguridad: si ya existen plantillas con código CHK-APE-/AUD-APE-/AUD-OPC-
 * o alguno de los usuarios, aborta sin tocar nada.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const COMMIT = process.argv.includes('--commit');
const EMPRESA_ID = 1;
const CREADO_POR = 'SEED-DOCS';

// Plantillas de prueba a desactivar (ver conversación 2026-09-25)
const PLANTILLAS_PRUEBA = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// sede: nombre de la sede en BD (después de los cambios de sedes)
const USUARIOS = [
    { nombre: 'Dionica Cecilia Jaramillo Ceballos', usuario: 'dionica.jaramillo', rol: 'AUDITOR_SEDE', sede: null },
    { nombre: 'Angelly Quiceno Ríos', usuario: 'angelly.quiceno', rol: 'ADMIN_SEDE', sede: 'Campestre' },
    { nombre: 'Sandra Yamile Corrales Valencia', usuario: 'sandra.corrales', rol: 'ADMIN_SEDE', sede: 'La Pintada' },
    { nombre: 'Diana Marcela Castaño', usuario: 'diana.castano', rol: 'ADMIN_SEDE', sede: 'Premium Plaza' },
    { nombre: 'Martha Isabel Quirama', usuario: 'martha.quirama', rol: 'ADMIN_SEDE', sede: 'La Pintada' },
    { nombre: 'Elsy Ocampo Arias', usuario: 'elsy.ocampo', rol: 'ADMIN_SEDE', sede: 'Sajonia' },
    { nombre: 'Gonzalo Josie Colmenarez López', usuario: 'gonzalo.colmenarez', rol: 'ADMIN_SEDE', sede: 'San José' },
    { nombre: 'Reniel Rafael Mora Suárez', usuario: 'reniel.mora', rol: 'ADMIN_SEDE', sede: 'Puerto Colombia' },
    { nombre: 'Leonardo Rodrigo Junco Villadiego', usuario: 'leonardo.junco', rol: 'ADMIN_SEDE', sede: 'Sajonia' },
    { nombre: 'Santiago Sánchez Castillo', usuario: 'santiago.sanchez', rol: 'ADMIN_SEDE', sede: 'San José' },
    { nombre: 'Norbelys María Velazco Díaz', usuario: 'norbelys.velazco', rol: 'ADMIN_SEDE', sede: 'Tienda' },
];

function generarPassword() {
    // Sin caracteres ambiguos (0/O, 1/l/I) para dictarla sin errores
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const grupo = () => Array.from(crypto.randomBytes(4), b => abc[b % abc.length]).join('');
    return `${grupo()}-${grupo()}-${grupo()}`;
}

async function main() {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    const db = await pool.connect();
    const plantillas = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'plantillas-docs.json'), 'utf8'));
    const credenciales = [];

    try {
        await db.query('BEGIN');

        // --- Verificaciones previas ---
        const yaCargadas = await db.query(
            `SELECT COUNT(*) AS "n" FROM Plantilla WHERE Codigo LIKE ANY ($1)`,
            [['CHK-APE-%', 'AUD-APE-%', 'AUD-OPC-%']]
        );
        if (parseInt(yaCargadas.rows[0].n) > 0) throw new Error('Las plantillas de los documentos ya están cargadas');

        const yaUsuarios = await db.query(
            `SELECT NombreUsuario AS "u" FROM Usuario WHERE NombreUsuario = ANY ($1)`,
            [USUARIOS.map(u => u.usuario)]
        );
        if (yaUsuarios.rows.length > 0) throw new Error('Ya existen usuarios: ' + yaUsuarios.rows.map(r => r.u).join(', '));

        // --- 1. Sedes ---
        const renombre = await db.query(`
            UPDATE Sede SET Nombre = 'Sajonia', CodigoCorto = 'SAJ', FechaModificacion = NOW(), ModificadoPor = $1
            WHERE EmpresaID = $2 AND Nombre = 'San José Sajonia'
            RETURNING SedeID AS "id"
        `, [CREADO_POR, EMPRESA_ID]);
        if (renombre.rows.length !== 1) throw new Error('No se encontró la sede "San José Sajonia"');

        const tipoRest = await db.query(`SELECT TipoSedeID AS "id" FROM TipoSede WHERE Nombre = 'RESTAURANTE'`);
        for (const [nombre, codigo] of [['Campestre', 'CAM'], ['San José', 'SJO']]) {
            await db.query(`
                INSERT INTO Sede (EmpresaID, TipoSedeID, Nombre, CodigoCorto, Ciudad, CreadoPor)
                VALUES ($1, $2, $3, $4, 'Medellín', $5)
            `, [EMPRESA_ID, tipoRest.rows[0].id, nombre, codigo, CREADO_POR]);
        }

        const sedes = await db.query(
            `SELECT SedeID AS "id", Nombre AS "nombre" FROM Sede WHERE EmpresaID = $1 AND Activa = TRUE`,
            [EMPRESA_ID]
        );
        const sedeId = Object.fromEntries(sedes.rows.map(s => [s.nombre, s.id]));

        // --- 2. Desactivar plantillas de prueba ---
        const desact = await db.query(`
            UPDATE Plantilla SET Activa = FALSE, FechaModificacion = NOW(), ModificadoPor = $1
            WHERE PlantillaID = ANY ($2) AND Activa = TRUE
        `, [CREADO_POR, PLANTILLAS_PRUEBA]);

        // --- 3. Plantillas + items ---
        const cats = await db.query(`
            SELECT cp.CategoriaID AS "id", cp.Codigo AS "codigo", tp.TipoPlantillaID AS "tipoId", tp.Codigo AS "tipo"
            FROM CategoriaPlantilla cp
            INNER JOIN TipoPlantilla tp ON cp.TipoPlantillaID = tp.TipoPlantillaID
        `);
        const cat = Object.fromEntries(cats.rows.map(c => [c.codigo, c]));

        let totalItems = 0;
        for (const p of plantillas) {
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
                    VALUES ($1, $2, $3, $4, 'CUMPLE_NO_CUMPLE', FALSE)
                `, [r.rows[0].id, it.titulo, it.descripcion, i + 1]);
            }
            totalItems += p.items.length;
        }

        // --- 4. Usuarios ---
        const roles = await db.query(`SELECT RolID AS "id", Codigo AS "codigo" FROM Rol`);
        const rolId = Object.fromEntries(roles.rows.map(r => [r.codigo, r.id]));

        for (const u of USUARIOS) {
            if (u.sede && !sedeId[u.sede]) throw new Error(`Sede no encontrada: ${u.sede}`);
            const password = generarPassword();
            const r = await db.query(`
                INSERT INTO Usuario
                    (EmpresaID, RolID, NombreCompleto, NombreUsuario, PasswordHash, PasswordSalt, RequiereCambioPass, CreadoPor)
                SELECT $1, $2, $3, $4, fn_HashPassword($5, s.salt), s.salt, TRUE, $6
                FROM (SELECT gen_random_bytes(32) AS salt) s
                RETURNING UsuarioID AS "id"
            `, [EMPRESA_ID, rolId[u.rol], u.nombre, u.usuario, password, CREADO_POR]);

            if (u.sede) {
                await db.query(
                    `INSERT INTO UsuarioSede (UsuarioID, SedeID, EsPrincipal) VALUES ($1, $2, TRUE)`,
                    [r.rows[0].id, sedeId[u.sede]]
                );
            }
            credenciales.push({ ...u, password });
        }

        console.log(`Sedes: renombrada Sajonia, creadas Campestre y San José`);
        console.log(`Plantillas de prueba desactivadas: ${desact.rowCount}`);
        console.log(`Plantillas creadas: ${plantillas.length} (${totalItems} items)`);
        console.log(`Usuarios creados: ${credenciales.length}`);

        if (COMMIT) {
            await db.query('COMMIT');
            const csv = ['nombre,usuario,contraseña,rol,sede',
                ...credenciales.map(c => [c.nombre, c.usuario, c.password, c.rol, c.sede || '(todas)'].join(','))
            ].join('\n');
            const destino = path.join(__dirname, '..', '..', 'credenciales-admins.csv');
            fs.writeFileSync(destino, '﻿' + csv + '\n', 'utf8');
            console.log(`COMMIT hecho. Credenciales en ${destino}`);
        } else {
            await db.query('ROLLBACK');
            console.log('DRY-RUN: ROLLBACK hecho, no se guardó nada. Usa --commit para guardar.');
        }
    } catch (err) {
        await db.query('ROLLBACK');
        console.error('ERROR, ROLLBACK:', err.message);
        process.exitCode = 1;
    } finally {
        db.release();
        await pool.end();
    }
}

main();
