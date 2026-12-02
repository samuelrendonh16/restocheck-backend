-- =====================================================================
-- MÓDULO CONTROL DE TABLETS
-- Entrega y devolución de tablets a meseros con foto, estado y firma,
-- para saber en manos de quién se dañó cada tablet.
--
-- Solo crea tablas nuevas (IF NOT EXISTS): se puede correr varias veces
-- y no toca las tablas existentes.
-- Aplicar con:  node scripts/migrar-tablets.js
-- =====================================================================

-- Módulos habilitados por sede. Hoy solo se usa 'TABLETS', pero sirve
-- para encender/apagar cualquier módulo futuro sede por sede.
CREATE TABLE IF NOT EXISTS SedeModulo (
    SedeID            INT          NOT NULL REFERENCES Sede(SedeID),
    Modulo            VARCHAR(40)  NOT NULL,
    Habilitado        BOOLEAN      NOT NULL DEFAULT TRUE,
    FechaModificacion TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    ModificadoPor     INT          NULL REFERENCES Usuario(UsuarioID),
    PRIMARY KEY (SedeID, Modulo)
);

-- Inventario de tablets por sede
CREATE TABLE IF NOT EXISTS Tablet (
    TabletID      SERIAL       PRIMARY KEY,
    EmpresaID     INT          NOT NULL REFERENCES Empresa(EmpresaID),
    SedeID        INT          NOT NULL REFERENCES Sede(SedeID),
    Codigo        VARCHAR(20)  NOT NULL,
    Modelo        VARCHAR(80)  NULL,
    Serial        VARCHAR(60)  NULL,
    Estado        VARCHAR(20)  NOT NULL DEFAULT 'DISPONIBLE'
                  CHECK (Estado IN ('DISPONIBLE', 'EN_USO', 'NOVEDAD', 'REPARACION')),
    Activa        BOOLEAN      NOT NULL DEFAULT TRUE,
    FechaCreacion TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CreadoPor     INT          NULL REFERENCES Usuario(UsuarioID)
);
-- Código único por sede solo entre tablets activas (una dada de baja libera el código)
CREATE UNIQUE INDEX IF NOT EXISTS UQ_Tablet_Sede_Codigo ON Tablet (SedeID, Codigo) WHERE Activa;

-- Cadena de custodia: cada entrega, devolución o cambio de estado
CREATE TABLE IF NOT EXISTS TabletMovimiento (
    MovimientoID       SERIAL       PRIMARY KEY,
    TabletID           INT          NOT NULL REFERENCES Tablet(TabletID),
    SedeID             INT          NOT NULL REFERENCES Sede(SedeID),
    Tipo               VARCHAR(20)  NOT NULL
                       CHECK (Tipo IN ('ENTREGA', 'DEVOLUCION', 'REPARACION', 'DISPONIBLE')),
    Responsable        VARCHAR(120) NULL,   -- nombre del mesero, escrito a mano (no es usuario del sistema)
    Turno              VARCHAR(20)  NULL,
    Checklist          JSONB        NULL,   -- { pantalla: true, carcasa: false, ... }
    Bateria            SMALLINT     NULL CHECK (Bateria BETWEEN 0 AND 100),
    Nota               TEXT         NULL,
    ResponsableNovedad VARCHAR(120) NULL,   -- a quién queda cargado el daño
    RequiereRevision   BOOLEAN      NOT NULL DEFAULT FALSE,  -- daño hallado al entregar, sin responsable claro
    EntregaID          INT          NULL REFERENCES TabletMovimiento(MovimientoID), -- en una devolución: la entrega que cierra
    UsuarioID          INT          NOT NULL REFERENCES Usuario(UsuarioID),       -- quién registró en el sistema
    Fecha              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS IX_TabletMovimiento_Tablet ON TabletMovimiento (TabletID, Fecha DESC);
CREATE INDEX IF NOT EXISTS IX_TabletMovimiento_Sede   ON TabletMovimiento (SedeID, Fecha DESC);

-- Fotos y firma de cada movimiento (comprimidas en el navegador, ~100 KB c/u)
CREATE TABLE IF NOT EXISTS TabletFoto (
    FotoID        SERIAL       PRIMARY KEY,
    MovimientoID  INT          NOT NULL REFERENCES TabletMovimiento(MovimientoID) ON DELETE CASCADE,
    Tipo          VARCHAR(10)  NOT NULL CHECK (Tipo IN ('FRENTE', 'RESPALDO', 'FIRMA')),
    MimeType      VARCHAR(40)  NOT NULL,
    Datos         BYTEA        NOT NULL,
    FechaCreacion TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS IX_TabletFoto_Movimiento ON TabletFoto (MovimientoID);
