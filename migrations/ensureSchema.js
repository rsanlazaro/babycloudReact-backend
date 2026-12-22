// backend/migrations/ensureSchema.js
// Applies the CURP-link schema changes on startup, on the SAME database the
// backend is connected to (DB_* in .env). Safe to run on every start: each
// step first checks whether it is already applied.
//
// Equivalent to migrations/2026-09-28_payments_gest_curp.sql.

const columnExists = async (pool, table, column) => {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows.length > 0;
};

const indexExists = async (pool, table, index) => {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index]
  );
  return rows.length > 0;
};

const columnType = async (pool, table, column) => {
  const [rows] = await pool.query(
    `SELECT DATA_TYPE AS type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows[0]?.type ? String(rows[0].type).toLowerCase() : null;
};

// TEXT/BLOB columns need a prefix length to be indexed
const indexColumn = async (pool, table, column, prefix) => {
  const t = await columnType(pool, table, column);
  return t && /text|blob/.test(t) ? `${column}(${prefix})` : column;
};

export const ensureSchema = async (pool) => {
  const [[{ db }]] = await pool.query('SELECT DATABASE() AS db');
  const tag = `[schema:${db}]`;

  // Each step runs on its own: if one fails, the others still run and the
  // console says exactly which one failed and why.
  const failed = [];
  const step = async (name, fn) => {
    try { await fn(); }
    catch (err) {
      failed.push(name);
      console.error(`${tag} ✗ ${name}: ${err.code || ''} ${err.sqlMessage || err.message}`);
    }
  };

  // 1. payments_gest.curp
  await step('payments_gest.curp', async () => {
  if (!(await columnExists(pool, 'payments_gest', 'curp'))) {
    await pool.query('ALTER TABLE payments_gest ADD COLUMN curp VARCHAR(18) NULL AFTER gesca');
    console.log(`${tag} added column payments_gest.curp`);
  }
  });

  // 2. One payment scheme per CURP (NULLs allowed for older registers)
  if ((await columnExists(pool, 'payments_gest', 'curp'))
      && !(await indexExists(pool, 'payments_gest', 'uq_payments_gest_curp'))) {
    try {
      const col = await indexColumn(pool, 'payments_gest', 'curp', 18);
      await pool.query(`ALTER TABLE payments_gest ADD UNIQUE KEY uq_payments_gest_curp (${col})`);
      console.log(`${tag} added unique key payments_gest.curp`);
    } catch (err) {
      // Only possible if duplicated CURPs were already typed in by hand
      console.error(`${tag} could not add UNIQUE(curp) — duplicated CURPs in payments_gest? ` +
        'Fix them and restart. Duplicates are still blocked by the app.', err.message);
    }
  }

  // 3. SORT_GES CURPs normalized (uppercase, no spaces) so lookups match.
  //    BINARY so lowercase values are detected despite case-insensitive collations.
  await step('sort_ges_alta_gesca.curp (normalize + index)', async () => {
  if (await columnExists(pool, 'sort_ges_alta_gesca', 'curp')) {
    const [r] = await pool.query(
      `UPDATE sort_ges_alta_gesca
          SET curp = UPPER(REPLACE(curp, ' ', ''))
        WHERE curp IS NOT NULL AND curp <> ''
          AND BINARY curp <> BINARY UPPER(REPLACE(curp, ' ', ''))`
    );
    if (r.affectedRows) console.log(`${tag} normalized ${r.affectedRows} SORT_GES CURP(s)`);

    // 4. Faster CURP lookups
    if (!(await indexExists(pool, 'sort_ges_alta_gesca', 'idx_sort_ges_alta_gesca_curp'))) {
      const col = await indexColumn(pool, 'sort_ges_alta_gesca', 'curp', 18);
      await pool.query(`CREATE INDEX idx_sort_ges_alta_gesca_curp ON sort_ges_alta_gesca (${col})`);
      console.log(`${tag} added index sort_ges_alta_gesca.curp`);
    }
  }
  });

  // 5. Contract per payment scheme (Babyboom | Nora). Existing rows → Babyboom.
  await step('payments_gest.contrato', async () => {
  if (!(await columnExists(pool, 'payments_gest', 'contrato'))) {
    await pool.query(
      "ALTER TABLE payments_gest ADD COLUMN contrato VARCHAR(30) NOT NULL DEFAULT 'Babyboom' AFTER scheme_value"
    );
    console.log(`${tag} added column payments_gest.contrato (existing schemes set to Babyboom)`);
  }
  });

  // 6. Cita previa redesign (Sort_GESCA → Cita previa): citas vs laboratorios,
  //    resolución, incidencia and the "No acudió" history.
  await step('sort_ges_cita_previa (tipo, resolucion, incidencia, no_acudio, motivo)', async () => {
  if (await columnExists(pool, 'sort_ges_cita_previa', 'sub_tab')) {
    const citaCols = [
      ['tipo',       "VARCHAR(20) NOT NULL DEFAULT 'cita'"],   // 'cita' | 'laboratorio'
      ['resolucion', 'VARCHAR(30) NULL'],                      // alerta | alerta_incidencia | no_apta
      ['incidencia', 'VARCHAR(60) NULL'],                      // key from the incidencias catalog
      ['no_acudio',  'LONGTEXT NULL'],                         // JSON [{ fecha_cita, remarcada, confirmada }]
      ['tipo_cita',  'VARCHAR(40) NULL'],                       // Consultas / Tratamiento previo: tratamiento_previo | revision | especialidad_medica
      ['motivo_otro', 'VARCHAR(150) NULL'],                     // text typed when motivo is "Otro (especificar)"
      // Tipo de cita "Tratamiento previo" (inicio/fin use inicio_tratamiento / final)
      ['diagnostico_texto',     'TEXT NULL'],
      ['tratamiento',           'TEXT NULL'],
      ['recordatorio',          'VARCHAR(255) NULL'],
      ['tratamiento_bloqueado', 'TINYINT(1) NOT NULL DEFAULT 0'],   // lock next to Diagnóstico: blocks Prepa/Transfer
      ['asistencia',            'VARCHAR(20) NULL'],                // "No Asistió" / "Confirmar" buttons: no_asistio | asistio
      // Prepa/Transfer → each "Preparación" register
      ['numero_preparacion',    'INT NULL'],                        // auto (1, 2, 3…) but editable
      ['clinica',               'VARCHAR(150) NULL'],               // listed clinic or the "Otro (Especificar)" text
      ['transferencia',         'LONGTEXT NULL'],                   // JSON { fecha, whatsapp, estado, historial }
      // Prepa/Transfer → "Transferencia" register (tipo_cita 'transferencia'), opened by "Confirmar Transfer"
      ['preparacion_id',        'INT NULL'],                        // the Preparación (sort_ges_cita_previa.id) it comes from
      ['pruebas',               'LONGTEXT NULL'],                   // JSON { casera, beta, repeticion_beta, saco, latido }
      ['ip_asignado_id',        'INT NULL'],                        // IP (sort_ip_candidates.id) the GES is linked to
      // Pre Natal → "Abrir Cita Previa"
      ['especialidad',          'VARCHAR(100) NULL'],               // Especialidad (per Motivo); Otro text in motivo_otro
      ['incidencia_previa',     'TEXT NULL'],                       // Incidencia previa (free text)
      ['semana_prenatal',       'VARCHAR(20) NULL'],                // Pre Natal Tipo de cita: calendar key (lab1, sdg10…) or an off-calendar week number
      ['nota_medica_url',       'TEXT NULL'],                       // Pre Natal: Nota Médica PDF (Cloudinary)
      ['reporte_cita_url',      'TEXT NULL'],                       // Pre Natal: Reporte Cita PDF (Cloudinary)
      ['historial',             'LONGTEXT NULL'],                   // JSON [{ fecha, evento, usuario }] — events of the cita
      ['video_presentacion_url','TEXT NULL'],                       // Cloudinary video: Video de presentación
      ['video_evidencia_url',   'TEXT NULL'],                       // Cloudinary video: Video Evidencia Transferencia
    ];
    for (const [col, def] of citaCols) {
      if (!(await columnExists(pool, 'sort_ges_cita_previa', col))) {
        await pool.query(`ALTER TABLE sort_ges_cita_previa ADD COLUMN ${col} ${def}`);
        console.log(`${tag} added column sort_ges_cita_previa.${col}`);
      }
    }
    // New motivo keys are longer than the old ones → make sure the column fits them
    const [[motivoCol]] = await pool.query(
      `SELECT DATA_TYPE AS type, CHARACTER_MAXIMUM_LENGTH AS len
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sort_ges_cita_previa' AND COLUMN_NAME = 'motivo'`
    );
    if (motivoCol && (motivoCol.type === 'enum' || (motivoCol.type === 'varchar' && Number(motivoCol.len) < 60))) {
      await pool.query('ALTER TABLE sort_ges_cita_previa MODIFY COLUMN motivo VARCHAR(80) NULL');
      console.log(`${tag} widened sort_ges_cita_previa.motivo to VARCHAR(80)`);
    }
  }
  });

  // 7. Sort_IPS tables (created once; IF NOT EXISTS makes this safe on every start)
  const tableExists = async (table) => {
    const [rows] = await pool.query(
      'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]
    );
    return rows.length > 0;
  };
  await step('sort_ip_candidates', async () => {
  if (!(await tableExists('sort_ip_candidates'))) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS sort_ip_candidates (
        id              INT AUTO_INCREMENT PRIMARY KEY,
        nombre_completo VARCHAR(200) NOT NULL,
        guest_id        INT NULL,                        -- Cloud IPS login (guests.id), optional
        status          VARCHAR(30) NOT NULL DEFAULT 'activo',
        created_by      INT NULL,
        created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_sort_ip_guest (guest_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log(`${tag} created table sort_ip_candidates`);
  }
  });
  await step('sort_ip_sections', async () => {
  if (!(await tableExists('sort_ip_sections'))) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS sort_ip_sections (
        candidate_id INT NOT NULL,
        section      VARCHAR(30) NOT NULL,               -- alta | checklist | crio | preparacion | programa
        data         LONGTEXT NULL,                      -- JSON with that tab's fields
        updated_by   INT NULL,
        updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (candidate_id, section),
        CONSTRAINT fk_sort_ip_sections_candidate
          FOREIGN KEY (candidate_id) REFERENCES sort_ip_candidates (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log(`${tag} created table sort_ip_sections`);
  }
  });

  // 8. Passport = unique id of an IP (no repeated IP registers)
  await step('sort_ip_candidates.pasaporte', async () => {
    if (!(await tableExists('sort_ip_candidates'))) return;
    if (!(await columnExists(pool, 'sort_ip_candidates', 'pasaporte'))) {
      await pool.query('ALTER TABLE sort_ip_candidates ADD COLUMN pasaporte VARCHAR(30) NULL AFTER nombre_completo');
      console.log(`${tag} added column sort_ip_candidates.pasaporte`);
    }
    if (!(await indexExists(pool, 'sort_ip_candidates', 'uq_sort_ip_pasaporte'))) {
      // NULLs allowed: IPs registered before this change can get their passport later
      await pool.query('ALTER TABLE sort_ip_candidates ADD UNIQUE KEY uq_sort_ip_pasaporte (pasaporte)');
      console.log(`${tag} added unique key sort_ip_candidates.pasaporte`);
    }
  });

  // 9. "Valor de alta" of each Seguro de Gastos Médicos Mayores register
  await step('sort_ges_seguro_mat.valor_alta', async () => {
    if (!(await tableExists('sort_ges_seguro_mat'))) return;
    if (!(await columnExists(pool, 'sort_ges_seguro_mat', 'valor_alta'))) {
      await pool.query('ALTER TABLE sort_ges_seguro_mat ADD COLUMN valor_alta DECIMAL(12,2) NULL AFTER total_estimado');
      console.log(`${tag} added column sort_ges_seguro_mat.valor_alta`);
    }
  });

  // 10. PDF receipt of each registered payment (Seguro de Gastos Médicos Mayores)
  await step('sort_ges_seguro_mat_cuotas.comprobante_url', async () => {
    if (!(await tableExists('sort_ges_seguro_mat_cuotas'))) return;
    if (!(await columnExists(pool, 'sort_ges_seguro_mat_cuotas', 'comprobante_url'))) {
      await pool.query('ALTER TABLE sort_ges_seguro_mat_cuotas ADD COLUMN comprobante_url VARCHAR(500) NULL');
      console.log(`${tag} added column sort_ges_seguro_mat_cuotas.comprobante_url`);
    }
  });

  // 11. "Concepto de pago" of each registered payment (Seguro de Gastos Médicos Mayores)
  await step('sort_ges_seguro_mat_cuotas.concepto_pago', async () => {
    if (!(await tableExists('sort_ges_seguro_mat_cuotas'))) return;
    if (!(await columnExists(pool, 'sort_ges_seguro_mat_cuotas', 'concepto_pago'))) {
      await pool.query('ALTER TABLE sort_ges_seguro_mat_cuotas ADD COLUMN concepto_pago VARCHAR(255) NULL');
      console.log(`${tag} added column sort_ges_seguro_mat_cuotas.concepto_pago`);
    }
  });

  // 12. Profile photo of each IP (Sort_IPS), stored on Cloudinary
  await step('sort_ip_candidates.foto_url', async () => {
    if (!(await tableExists('sort_ip_candidates'))) return;
    if (!(await columnExists(pool, 'sort_ip_candidates', 'foto_url'))) {
      await pool.query('ALTER TABLE sort_ip_candidates ADD COLUMN foto_url VARCHAR(500) NULL');
      console.log(`${tag} added column sort_ip_candidates.foto_url`);
    }
  });

  // 13. History of the invoices generated in Progestor → Admin → Bills
  await step('invoice_history', async () => {
    if (!(await tableExists('invoice_history'))) {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS invoice_history (
          id              INT AUTO_INCREMENT PRIMARY KEY,
          empresa         VARCHAR(30)  NOT NULL,           -- babymedic | nexatravel | travelmedicalcare
          moneda          VARCHAR(3)   NOT NULL,           -- USD | EUR
          numero_factura  VARCHAR(60)  NOT NULL,
          fecha           DATE         NULL,
          saldo           DECIMAL(12,2) NULL,
          facturar_a      VARCHAR(255) NOT NULL,
          pais            VARCHAR(120) NULL,
          total           DECIMAL(12,2) NULL,
          datos           LONGTEXT     NULL,               -- JSON: full form (to load it again)
          veces_generada  INT          NOT NULL DEFAULT 1,
          created_by      INT NULL,
          updated_by      INT NULL,
          created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_invoice_history (empresa, numero_factura),
          KEY idx_invoice_history_fecha (empresa, fecha)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      console.log(`${tag} created table invoice_history`);
    }
  });

  // 14. guests.pasaporte — links a Guests account (profile IP) with its Sort_IPS
  //     register through the passport number. Accounts already linked get the
  //     passport of their register.
  await step('guests.pasaporte', async () => {
    if (!(await columnExists(pool, 'guests', 'pasaporte'))) {
      await pool.query('ALTER TABLE guests ADD COLUMN pasaporte VARCHAR(30) NULL');
      console.log(`${tag} added column guests.pasaporte`);
    }
    await pool.query(
      `UPDATE guests g
         JOIN sort_ip_candidates c ON c.guest_id = g.id
          SET g.pasaporte = c.pasaporte
        WHERE (g.pasaporte IS NULL OR g.pasaporte = '') AND c.pasaporte IS NOT NULL AND c.pasaporte <> ''`
    );
    if (!(await indexExists(pool, 'guests', 'uq_guests_pasaporte'))) {
      await pool.query('ALTER TABLE guests ADD UNIQUE KEY uq_guests_pasaporte (pasaporte)');
      console.log(`${tag} added unique key guests.pasaporte`);
    }
  });

  // 15. Crio embrio: the egg-donor agency "FM" is now "FF"
  await step('crio agencia FM → FF', async () => {
    const [r] = await pool.query(
      `UPDATE sort_ip_sections
          SET data = REPLACE(REPLACE(data, '"agencia":"FM"', '"agencia":"FF"'), '"agencia": "FM"', '"agencia": "FF"')
        WHERE section = 'crio' AND (data LIKE '%"agencia":"FM"%' OR data LIKE '%"agencia": "FM"%')`
    );
    if (r.affectedRows) console.log(`${tag} crio agencia FM → FF in ${r.affectedRows} register(s)`);
  });

  // 19. Registers made by the Recluta guests (many per Recluta). The single
  //     form of step 17 (guest_recluta_form) is copied over once as their first register.
  await step('recluta_registros', async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS recluta_registros (
        id INT AUTO_INCREMENT PRIMARY KEY,
        guest_id INT NOT NULL,
        data JSON NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_recluta_registros_guest (guest_id)
      )
    `);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM recluta_registros');
    if (Number(n) === 0) {
      const [[old]] = await pool.query(
        "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'guest_recluta_form'"
      );
      if (Number(old.n) > 0) {
        await pool.query(
          `INSERT INTO recluta_registros (guest_id, data, created_at, updated_at)
           SELECT guest_id, data, created_at, updated_at FROM guest_recluta_form`
        );
      }
    }
  });

  // 18. Sort_GESCA → Check list: INE and RFC documents (PDF URLs, like the other 4)
  await step('sort_ges_checklist ine/rfc', async () => {
    if (!(await columnExists(pool, 'sort_ges_checklist', 'ine_url'))) {
      await pool.query('ALTER TABLE sort_ges_checklist ADD COLUMN ine_url VARCHAR(500) NULL');
    }
    if (!(await columnExists(pool, 'sort_ges_checklist', 'rfc_url'))) {
      await pool.query('ALTER TABLE sort_ges_checklist ADD COLUMN rfc_url VARCHAR(500) NULL');
    }
  });

  // 17. Form of the Recluta guests (Baby Cloud → Inicio): one row per guest
  await step('guest_recluta_form', async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS guest_recluta_form (
        guest_id INT NOT NULL PRIMARY KEY,
        data JSON NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
  });

  // 16. activity_logs.user_id accepts NULL: actions done by an IP from Baby Cloud
  //     (Guests account, not a platform user) are logged without a user
  await step('activity_logs.user_id NULL', async () => {
    const [[col]] = await pool.query(
      `SELECT IS_NULLABLE AS nullable, COLUMN_TYPE AS type
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'activity_logs' AND COLUMN_NAME = 'user_id'`
    );
    if (col && col.nullable === 'NO') {
      await pool.query(`ALTER TABLE activity_logs MODIFY user_id ${col.type} NULL`);
      console.log(`${tag} activity_logs.user_id now accepts NULL (Baby Cloud actions)`);
    }
  });

  // 20. Origin of a Sort_GESCA register: 'formulario_gesca' = created from the form
  //     the GESCA filled herself (Baby Cloud → Recluta → Nuevo registro);
  //     origen_ref = that register (recluta_registros.id), which keeps its candidate_id
  await step('sort_ges_candidates origen', async () => {
    if (!(await columnExists(pool, 'sort_ges_candidates', 'origen'))) {
      await pool.query('ALTER TABLE sort_ges_candidates ADD COLUMN origen VARCHAR(30) NULL');
    }
    if (!(await columnExists(pool, 'sort_ges_candidates', 'origen_ref'))) {
      await pool.query('ALTER TABLE sort_ges_candidates ADD COLUMN origen_ref INT NULL');
    }
    if (!(await columnExists(pool, 'recluta_registros', 'candidate_id'))) {
      await pool.query('ALTER TABLE recluta_registros ADD COLUMN candidate_id INT NULL');
    }
  });

  // 22. Sort_GESCA → Cita previa → Prepa/Transfer: "Citas de control" of each
  //     Preparación (cita_id = sort_ges_cita_previa.id), up to 10 per preparación.
  await step('sort_ges_cita_control', async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS sort_ges_cita_control (
      id            INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      candidate_id  INT NOT NULL,
      cita_id       INT NOT NULL,
      numero        INT NOT NULL,
      observaciones TEXT NULL,
      fecha         DATE NULL,
      status        VARCHAR(20) NULL,      -- 'confirmado' = Confirmar WhatsApp
      asistencia    VARCHAR(20) NULL,      -- 'asistio' = Completada
      no_acudio     LONGTEXT NULL,         -- reagenda history (same shape as the citas)
      created_at    TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cita_control_cita (cita_id),
      INDEX idx_cita_control_candidate (candidate_id)
    )`);
  });

  // 21. Sort_GESCA → Alta Gesca → Briefing (Plática inicial): one row per candidate.
  //     historial = JSON [{ fecha: 'YYYY-MM-DD', evento, usuario }]
  await step('sort_ges_briefing', async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS sort_ges_briefing (
      candidate_id INT NOT NULL PRIMARY KEY,
      fecha        DATE NULL,                 -- Fecha Briefing
      asistencia   VARCHAR(20) NULL,          -- no_asistio | concluida
      resultado    VARCHAR(30) NULL,          -- entrada_confirmada | descartada
      reagendas    INT NOT NULL DEFAULT 0,
      historial    LONGTEXT NULL,
      updated_at   TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
  });

  // 22. Sort_GESCA → Psico Social → Seguimiento psicológico: cita flow (like Pre Natal).
  //     programar = Fecha de cita; asistencia 'asistio' = Cita concluida.
  await step('sort_ges_seguimiento cita', async () => {
    const segCols = [
      ['confirmada',      'TINYINT(1) NOT NULL DEFAULT 0'],   // Confirmar WhatsApp
      ['no_acudio',       'LONGTEXT NULL'],                   // reagendas: JSON [{ fecha_cita, remarcada, confirmada }]
      ['entrega_reporte', 'DATE NULL'],
      ['resolucion',      'VARCHAR(40) NULL'],                // same options as Pre Natal
      ['observaciones',   'TEXT NULL'],
      ['eventos',         'LONGTEXT NULL'],                   // JSON [{ fecha, evento, usuario }]
    ];
    for (const [col, def] of segCols) {
      if (!(await columnExists(pool, 'sort_ges_seguimiento', col))) {
        await pool.query(`ALTER TABLE sort_ges_seguimiento ADD COLUMN ${col} ${def}`);
        console.log(`${tag} added column sort_ges_seguimiento.${col}`);
      }
    }
  });

  if (failed.length) {
    console.error(`${tag} ⚠ ${failed.length} step(s) failed: ${failed.join(' | ')} — ` +
      'creating registers that use them will fail with 500 until fixed.');
  } else {
    console.log(`${tag} schema OK (CURP link, contrato, cita previa, Sort_IPS)`);
  }
};