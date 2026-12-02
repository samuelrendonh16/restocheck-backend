# CLAUDE.md — RestoCheck Backend

> Este archivo lo lee Claude Code automáticamente al abrir el repositorio.
> Es el contexto para trabajar en el backend de RestoCheck. **Idioma de trabajo: español.**

---

## Qué es RestoCheck

Aplicación de **checklists operativos y auditorías** para restaurantes, hecha para el cliente **Asados Doña Rosa (ADR)**. Un encargado ejecuta controles diarios (apertura, operación, cierre) y auditorías por sede; el sistema registra el cumplimiento y genera reportes.

Este repositorio es **solo el backend** (API REST). El frontend (Angular) vive en un repo aparte.

---

## Stack

- **Runtime:** Node.js (CommonJS, `"type": "commonjs"`)
- **Framework:** Express 5
- **Base de datos:** PostgreSQL — driver `pg`, sin ORM, queries a mano
- **Hosting:** Railway (backend + PostgreSQL en el mismo proyecto)
- **Auth:** usuario/contraseña con hash SHA-256 + salt en la BD. Login emite **JWT** (`jsonwebtoken`); middleware `autenticar` en `src/middlewares/auth.middleware.js`. En transición: ver Deuda técnica #1.

Dependencias: `express`, `pg`, `cors`, `dotenv`, `jsonwebtoken`. Dev: `nodemon`.
(AWS S3 para evidencia fotográfica es solo una **idea**: no hay SDK instalado ni código. Ver Deuda técnica.)

---

## Comandos

```bash
npm install     # instalar dependencias
npm start       # node server.js  (el que usa Railway en producción)
npm run dev     # nodemon (desarrollo)
```

Puerto: `process.env.PORT` (Railway asigna 8080) o 3000 en local.
Salud: `GET /api/health` → `{ success: true, environment }`.

---

## Estructura

Patrón por capas: **rutas → controladores → modelos**.

```
server.js                   # arranca app.listen() PRIMERO, luego connectDB() en try/catch
                            # (el server sobrevive si la BD falla — no hacer process.exit)
src/
  app.js                    # Express, CORS, montaje de rutas, middlewares de error
  config/
    database.js             # Pool de pg; exporta connectDB, getPool, closeDB (ya NO exporta sql)
    jwt.js                  # firmarToken(user), verificarToken(token), EXPIRES_IN
  routes/                   # define endpoints; index.js monta todo bajo /api (+ /health)
  controllers/              # lógica de cada endpoint
  models/                   # acceso a datos (queries pg)
  middlewares/
    errorHandler.js         # errorHandler + notFoundHandler
    auth.middleware.js      # autenticar: valida Bearer token -> req.usuario {id, rolId, empresaId, accesoGlobal}
    permisos.middleware.js  # requierePermiso(codigo) + rolTienePermiso — SIN USO en ninguna ruta;
                            # duplica rolTienePermiso de rol.model.js (el que sí se usa)
```

Rutas bajo `/api`: `/auth`, `/tareas`, `/panel`, `/sedes`, `/usuarios`, `/roles`, `/plantillas-config`, `/reportes`.
`/auth` expone: `GET /users`, `GET /users/:id` (con `autenticar`), `POST /login-real` (público, devuelve `token`).
Públicas: `/api/health`, `/api/`, `/api/auth/login-real`. Todo lo demás pasa por `autenticar` (montado en `routes/index.js`).
Contrato con el frontend: `../CONTRATO-API.md` (carpeta S:/restocheck) (fuera del repo, compartido con el agente frontend).

---

## Convenciones de base de datos (CRÍTICO)

La BD fue **migrada de SQL Server a PostgreSQL**. Reglas obligatorias en TODA query nueva:

1. **Parámetros posicionales** `$1, $2` + array. NO `@param`, NO `.input()`.
   ```js
   const r = await pool.query('SELECT * FROM usuario WHERE usuarioid = $1', [id]);
   ```
2. **Resultados en `result.rows`** (no `.recordset`).
3. **PostgreSQL devuelve columnas en MINÚSCULAS.** El código las lee con mayúsculas (`UsuarioID`, `Activo`). Por eso **toda columna leída por nombre lleva alias con comillas dobles**:
   ```sql
   SELECT u.UsuarioID AS "UsuarioID", u.Activo AS "Activo"
   ```
   Sin el alias, la propiedad llega `undefined` (bug silencioso → objetos vacíos `{}`).
   En modelos que alimentan al frontend, el alias usa el nombre que el front espera (`AS "id"`, `AS "nombre"`).
4. **`COUNT`/`SUM`/`AVG` devuelven STRING en pg.** Envolver en `parseInt()` / `parseFloat()` antes de operar en JS. `SUM` puede dar `null` → usar `|| 0`.
5. **Booleanos nativos:** `Activo = TRUE` / `= FALSE` (no `= 1` / `= 0`).
6. **Sin esquema `dbo.`** en los nombres de tabla (PostgreSQL usa `public`).

Equivalencias ya aplicadas:

| SQL Server | PostgreSQL |
|---|---|
| `GETDATE()` | `NOW()` |
| `CAST(GETDATE() AS DATE)` | `CURRENT_DATE` |
| `CAST(GETDATE() AS TIME(0))` | `CURRENT_TIME` |
| `ISNULL(x,y)` | `COALESCE(x,y)` |
| `DATEADD(MINUTE,15,GETDATE())` | `NOW() + INTERVAL '15 minutes'` |
| `OUTPUT INSERTED.x` | `RETURNING x AS "x"` |
| `CONVERT(VARCHAR(5),hora,108)` | `TO_CHAR(hora,'HH24:MI')` |
| `CONVERT(VARCHAR(10),fecha,120)` | `TO_CHAR(fecha,'YYYY-MM-DD')` |
| `CRYPT_GEN_RANDOM(32)` | `gen_random_bytes(32)` |
| `HASHBYTES('SHA2_256',...)` | `digest(...,'sha256')` (pgcrypto) |

Para generar salt + hash en un INSERT usar `INSERT ... SELECT` (pg no permite `FROM` en `INSERT ... VALUES`):
```sql
INSERT INTO Usuario (..., PasswordHash, PasswordSalt, ...)
SELECT ..., fn_HashPassword($5, s.salt), s.salt, ...
FROM (SELECT gen_random_bytes(32) AS salt) s
RETURNING UsuarioID AS "id"
```

Hash de contraseñas: función en la BD `fn_HashPassword(password TEXT, salt BYTEA) RETURNS BYTEA` = `digest(convert_to(password,'UTF8') || salt, 'sha256')`. Requiere extensión `pgcrypto` (ya activada).

---

## Modelos (todos migrados a pg)

> ⚠️ **Excepción conocida (bug):** `auth.controller.js` → `getUserById` (`GET /api/auth/users/:id`) todavía usa sintaxis SQL Server (`require('../config/database').sql`, `.input()`, `dbo.`, `.recordset`). Como `database.js` ya no exporta `sql`, ese endpoint falla. Pendiente de migrar.

- `user.model.js` — login: `findByUsername`, `getPermissionsByRole`, `getSedesByUser`, `verifyPassword`, `registrarIntentoFallido`, `updateLastAccess`, `logActivity`, `getAllUsers`
- `sede.model.js` — `getSedes`, `crearSede`, `eliminarSede`, `getTiposSede`
- `rol.model.js` — `getRoles`, `getMatrizPermisos`, `actualizarPermisoRol`, `rolTienePermiso`
- `usuario.model.js` — `getUsuarios`, `crearUsuario` (password + `RequiereCambioPass=FALSE`), `actualizarUsuario` (transacción; password opcional con salt nuevo + desbloqueo), `getUsuarioBasico`, `nombreUsuarioOcupado`, `getRolEmpresa`, `sedeValida`, `eliminarUsuario` (+ `generarNombreUsuario`, función interna no exportada)
- `panel.model.js` — `getResumenPanel`
- `plantilla.model.js` — `getCategoriasPorTipo`, `getPlantillasPorCategoria`, `getPlantillasEmpresa`, `crearPlantilla`, `eliminarPlantilla`, `getItemsPlantilla`, `crearItem`, `eliminarItem`, `getTipoPlantilla`
- `ejecucion.model.js` — `iniciarEjecucion`, `guardarRespuestaItem`, `finalizarEjecucion`, `getEstadoPorCategoria`, `buscarEjecucion`, `getEstadoPlantillas`
- `reportes.model.js` — `getCompliancePorSede`, `getIncidencias`, `getRankingSedes`

---

## Modelo de dominio

- **Empresa** (ADR) → **Sedes** (9: restaurantes, logística, food truck, producción).
- **Roles** (RBAC): Admin de Sistema (global, todo), Gerente General (global, consulta), Auditor General (global, ejecuta auditorías — antes "Auditor de Sede", ahora `AccesoGlobal=TRUE`), Admin de Sede (una sede, ejecuta checklists).
- **Permisos** por módulo, asignados a roles vía `RolPermiso` (matriz configurable en Configuración → Roles).
- **Plantillas** de dos tipos: `CHECKLIST` (control) y `AUDITORIA`, agrupadas en **Categorías** (apertura, operación continua, cierre, auditoría sorpresa, etc.). Cada plantilla tiene **Items**.
- **Ejecución**: un usuario realiza una plantilla en una sede/fecha. Tiene **EjecucionDetalle** (un registro por item). Guarda copia desnormalizada de nombres para histórico.
- **Evidencia**: fotos asociadas a un `EjecucionDetalle` (funcionalidad aún no implementada; S3 es solo una idea).

Tablas (minúsculas en pg; son 17 las listadas — el conteo real no se ha verificado contra la BD): empresa, tiposede, sede, permiso, rol, rolpermiso, usuario, usuariosede, tipoplantilla, categoriaplantilla, plantilla, plantillaitem, ejecucion, ejecuciondetalle, evidencia, logactividad, informeauditoriaia.

---

## Variables de entorno

```
PORT=3000
NODE_ENV=development
DATABASE_URL=postgresql://...   # local: URL PÚBLICA (proxy.rlwy.net)
                                # Railway: ${{Postgres.DATABASE_PUBLIC_URL}}
CORS_ORIGIN=http://localhost:4200   # prod: URL de Vercel
JWT_SECRET=<aleatorio, 48+ bytes>  # distinto en local y en Railway; nunca en git
JWT_EXPIRES_IN=8h
JWT_OBLIGATORIO=false               # true = sin token -> 401 (Fase B)
```
(Si algún día se implementa S3 se agregarán variables `AWS_*`; hoy no existen.)

**Railway:** la URL interna (`postgres.railway.internal`) NO resuelve; usar `DATABASE_PUBLIC_URL`. `database.js` fuerza `ssl: { rejectUnauthorized: false }` cuando hay `DATABASE_URL`. `.env` está (y debe seguir) en `.gitignore`.

---

## Deuda técnica y decisiones

1. **JWT en transición.** Fase A (hecha): login emite token, `autenticar` lo valida si viene; sin token deja pasar si `JWT_OBLIGATORIO != 'true'`. Pendiente: (a) frontend envía el token en todas las peticiones; (b) activar `JWT_OBLIGATORIO=true` en Railway; (c) controladores toman `usuarioId`/`rolId` de `req.usuario` y no del body (hoy `iniciarEjecucion` todavía confía en `rolId` del body + `rolTienePermiso`); (d) validar acceso a sede (`sedeId` de la URL vs sedes del usuario).
2. ~~`loginTest`~~ eliminado.
3. **Evidencia fotográfica: NO implementada.** La idea es usar AWS S3 (el backend sube la foto y guarda la URL en `Evidencia.RutaArchivo`), pero no existe nada todavía: ni cuenta/bucket configurados en el código, ni SDK, ni `s3.js`, ni endpoint. El botón "Subir Evidencia" del frontend es decorativo.
4. **`getUserById` sin migrar** a pg (ver sección Modelos).
5. **`permisos.middleware.js` sin uso:** decidir si se usa en las rutas o se elimina (duplica `rolTienePermiso`).
6. **Seguridad pendiente:** cambiar la contraseña del `sa` del SQL Server local (ya no se usa) y borrar las variables `DB_*` viejas en **Railway** (en el `.env` local ya no están).

---

## Metodología

- **Incremental:** un cambio a la vez, probar antes de continuar. No reescribir en masa.
- **Explicar el porqué, no solo el qué.** SAWDER es desarrollador único y quiere entender las decisiones.
- Toda query nueva sigue el patrón pg de arriba al pie de la letra (alias con comillas, `parseInt` en conteos, booleanos).
