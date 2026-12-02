/**
 * CONFIGURACIÓN DE BASE DE DATOS - PostgreSQL
 */

const { Pool } = require('pg');
const { ZONA_HORARIA } = require('../utils/fecha');

// Railway provee DATABASE_URL automáticamente
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
    max: 10,
    idleTimeoutMillis: 30000,
    // Cada conexión trabaja en hora de Colombia: CURRENT_DATE, CURRENT_TIME
    // y NOW() devuelven la fecha/hora local, no UTC.
    options: `-c TimeZone=${ZONA_HORARIA}`
});

/**
 * Reintentos cuando PostgreSQL está arrancando o se cortó la conexión.
 * Si la BD se reinicia (p. ej. Railway la despierta), las primeras
 * peticiones fallan con "the database system is starting up" (57P03).
 * En vez de devolver error al usuario, se reintenta unos segundos.
 */
const ERRORES_TRANSITORIOS = new Set(['57P03', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT']);
const MAX_INTENTOS = 5;
const ESPERA_MS = 1500;

function esTransitorio(error) {
    return ERRORES_TRANSITORIOS.has(error.code) ||
        /starting up|Connection terminated/i.test(error.message || '');
}

async function conReintentos(operacion, descripcion) {
    for (let intento = 1; ; intento++) {
        try {
            return await operacion();
        } catch (error) {
            if (!esTransitorio(error) || intento >= MAX_INTENTOS) throw error;
            console.warn(`🔁 ${descripcion}: ${error.message} (reintento ${intento}/${MAX_INTENTOS - 1})`);
            await new Promise((r) => setTimeout(r, ESPERA_MS * intento));
        }
    }
}

// Envolver query() y connect() del pool. Solo se reintenta al obtener
// conexión o en consultas sueltas; dentro de una transacción (client.query)
// no, porque repetir a medias podría duplicar datos.
const queryOriginal = pool.query.bind(pool);
const connectOriginal = pool.connect.bind(pool);
pool.query = (...args) => {
    if (typeof args[args.length - 1] === 'function') return queryOriginal(...args); // estilo callback
    return conReintentos(() => queryOriginal(...args), 'Consulta');
};
pool.connect = (...args) => {
    if (typeof args[0] === 'function') return connectOriginal(...args);
    return conReintentos(() => connectOriginal(), 'Conexión');
};

let connected = false;

/**
 * Conectar a la base de datos (verifica conexión)
 */
async function connectDB() {
    try {
        const client = await pool.connect();
        console.log('✅ Conexión a PostgreSQL establecida');
        client.release();
        connected = true;
        return pool;
    } catch (error) {
        console.error('❌ Error conectando a PostgreSQL:', error.message);
        throw error;
    }
}

/**
 * Obtener el pool de conexiones
 */
function getPool() {
    return pool;
}

/**
 * Cerrar conexión
 */
async function closeDB() {
    await pool.end();
    console.log('🔌 Conexión cerrada');
}

module.exports = {
    connectDB,
    getPool,
    closeDB
};
