require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const cors = require('cors');
const app = express();
app.use(cors());
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Auth ----------
const sessions = new Map();
const IDLE_MS = 60 * 60 * 1000;
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  `s1$${salt}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
const checkPw = (pw, stored) => {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 's1' || !parts[1] || !parts[2]) return false;
  const computed = Buffer.from(hashPw(pw, parts[1]));
  const expected = Buffer.from(String(stored));
  return computed.length === expected.length && crypto.timingSafeEqual(computed, expected);
};
app.use('/api', (req, res, next) => {
  if (req.path === '/login') return next();
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const sess = sessions.get(token);
  if (!sess || Date.now() - sess.seen > IDLE_MS) {
    sessions.delete(token);
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบใหม่' });
  }
  sess.seen = Date.now();
  next();
});

// ---------- Transaction + validation ----------
async function tx(fn) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const out = await fn(db);
    await db.query('COMMIT');
    return out;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}
const httpError = (status, message) => Object.assign(new Error(message), { status });
function fail(res, err, message) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(err);
  const badInput = /^(22|23)/.test(err.code || '');
  res.status(badInput ? 400 : 500).json({ error: message + (badInput ? ' (ข้อมูลไม่ถูกต้อง)' : '') });
}

function facesOverlap(f1, f2) {
  return f1 === 'both' || f2 === 'both' || f1 === f2;
}

function formatUPosition(uStart, uHeight) {
  return uHeight > 1 ? `U${uStart}-${uStart + uHeight - 1} (${uHeight}U)` : `U${uStart}`;
}

async function checkOverlap(db, rackId, uStart, uHeight, face, ignoreId = null) {
  if (!Number.isInteger(uStart) || !Number.isInteger(uHeight)) return { error: 'ตำแหน่ง U ต้องเป็นตัวเลข' };
  if (!['front', 'rear', 'both'].includes(face)) return { error: 'ด้านติดตั้ง (face) ไม่ถูกต้อง' };
  const rackRes = await db.query('SELECT total_u FROM racks WHERE id = $1 FOR UPDATE', [rackId]);
  if (rackRes.rows.length === 0) {
    return { error: 'ไม่พบตู้ Rack ที่ระบุ' };
  }
  const totalU = rackRes.rows[0].total_u;
  const uEnd = uStart + uHeight - 1;
  if (uStart < 1 || uHeight < 1 || uEnd > totalU) {
    return { error: `ตำแหน่ง U เกินขอบเขตตู้ ${totalU}U (U${uStart}–U${uEnd})` };
  }

  const devRes = await db.query(
    'SELECT id, vendor_model, device_type, u_start, u_height, face FROM devices WHERE rack_id = $1',
    [rackId]
  );

  for (const d of devRes.rows) {
    if (ignoreId && String(d.id) === String(ignoreId)) continue;
    if (!facesOverlap(d.face, face)) continue;
    const dEnd = d.u_start + d.u_height - 1;
    if (uStart <= dEnd && uEnd >= d.u_start) {
      return {
        error: `ตำแหน่งซ้อนทับกับ ${d.vendor_model || d.device_type} (U${d.u_start}–U${dEnd}, ${d.face})`
      };
    }
  }
  return { ok: true };
}

async function insertLog(db, action, dev, staffName, logDate, logTime) {
  const uPos = formatUPosition(dev.uStart, dev.uHeight);
  const detail = `${dev.vendorModel || dev.deviceType} (${dev.deviceType})`;
  let customTs = null;
  if (logDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(logDate))) {
      throw httpError(400, 'รูปแบบวันที่ไม่ถูกต้อง (YYYY-MM-DD)');
    }
    let t = '00:00:00';
    if (logTime) {
      if (!/^\d{2}:\d{2}(:\d{2})?$/.test(String(logTime))) {
        throw httpError(400, 'รูปแบบเวลาไม่ถูกต้อง (HH:MM หรือ HH:MM:SS)');
      }
      t = logTime.length === 5 ? `${logTime}:00` : logTime;
    }
    customTs = `${logDate} ${t}`;
  }
  const res = await db.query(
    `INSERT INTO device_logs
      (action, rack_id, u_position, device_detail, owner_team, inspector_name, customer_name, customer_no, ticket_no, serial_number, pdu_input, pdu_a, pdu_b, power_input, server_weight_kg, staff_name, notes, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, COALESCE($18::timestamp, NOW()))
     RETURNING id::text, TO_CHAR(created_at, 'YYYY-MM-DD') AS "logDate", TO_CHAR(created_at, 'HH24:MI:SS') AS "logTime",
               action, rack_id AS "rackId", u_position AS "uPosition", device_detail AS "deviceDetail", owner_team AS "ownerTeam", inspector_name AS "inspectorName", customer_name AS "customerName", customer_no AS "customerNo", ticket_no AS "ticketNo",
               serial_number AS "serialNumber", pdu_input AS "pduInput", COALESCE(pdu_a, '') AS "pduA", COALESCE(pdu_b, '') AS "pduB", power_input AS "powerInput",
               server_weight_kg::float AS "serverWeight", staff_name AS "staffName", notes`,
    [action, dev.rackId, uPos, detail, dev.ownerTeam || '', dev.inspectorName || '', dev.customerName || '', dev.customerNo || '', dev.ticketNo || '', dev.serialNumber || '-', dev.pduInput || '-', dev.pduA || '', dev.pduB || '', dev.powerInput || 'Dual', dev.serverWeight ?? 0, staffName || '-', dev.notes || '', customTs]
  );
  return res.rows[0];
}

// GET all racks (544)
app.get('/api/racks', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, rack_code AS "rackCode", area_key AS "areaKey", area_label AS "areaLabel",
              zone_name AS "zoneName", row_key AS "rowKey", row_label AS "rowLabel",
              total_u AS "totalU", rack_weight_kg::float AS "rackWeight", COALESCE(phase, 1) AS "phase", COALESCE(rack_name, '') AS "rackName", COALESCE(power_source_a, '') AS "powerSourceA", COALESCE(power_source_b, '') AS "powerSourceB"
       FROM racks
       WHERE COALESCE(phase, 1) = 1
       ORDER BY rack_code`
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'ไม่สามารถดึงข้อมูลตู้ Rack ได้' });
  }
});

// PATCH rack weight
app.patch('/api/racks/:id/weight', async (req, res) => {
  try {
    const weight = parseFloat(req.body.rackWeight);
    if (Number.isNaN(weight) || weight < 0) {
      return res.status(400).json({ error: 'น้ำหนักตู้ไม่ถูกต้อง' });
    }
    const result = await pool.query(
      'UPDATE racks SET rack_weight_kg = $1, updated_at = NOW() WHERE id = $2 RETURNING id, rack_weight_kg::float AS "rackWeight"',
      [weight, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'ไม่พบตู้ Rack' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'อัปเดตน้ำหนักตู้ไม่สำเร็จ' });
  }
});

// PATCH rack custom name
app.patch('/api/racks/:id/name', async (req, res) => {
  try {
    const rackName = String(req.body.rackName || '').trim().slice(0, 120);
    const result = await pool.query(
      'UPDATE racks SET rack_name = $1, updated_at = NOW() WHERE id = $2 RETURNING id, COALESCE(rack_name, \'\') AS "rackName"',
      [rackName, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'ไม่พบตู้ Rack' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'อัปเดตชื่อตู้ไม่สำเร็จ' });
  }
});

// PATCH rack Power Source A & B
app.patch('/api/racks/:id/power-sources', async (req, res) => {
  try {
    const powerSourceA = String(req.body.powerSourceA || '').trim().slice(0, 80);
    const powerSourceB = String(req.body.powerSourceB || '').trim().slice(0, 80);
    const result = await pool.query(
      'UPDATE racks SET power_source_a = $1, power_source_b = $2, updated_at = NOW() WHERE id = $3 RETURNING id, COALESCE(power_source_a, \'\') AS "powerSourceA", COALESCE(power_source_b, \'\') AS "powerSourceB"',
      [powerSourceA, powerSourceB, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'ไม่พบตู้ Rack' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'อัปเดต Power Source ไม่สำเร็จ' });
  }
});

// GET all devices
app.get('/api/devices', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id::text, rack_id AS "rackId", device_type AS "deviceType", vendor_model AS "vendorModel",
              serial_number AS "serialNumber", COALESCE(storage_slots, '[]'::jsonb) AS "storageSlots", pdu_input AS "pduInput", COALESCE(pdu_a, '') AS "pduA", COALESCE(pdu_b, '') AS "pduB", power_input AS "powerInput",
              server_weight_kg::float AS "serverWeight", u_start AS "uStart", u_height AS "uHeight",
              face, owner_team AS "ownerTeam", inspector_name AS "inspectorName", customer_name AS "customerName", customer_no AS "customerNo", ticket_no AS "ticketNo", status, notes
       FROM devices
       ORDER BY rack_id, u_start DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'ไม่สามารถดึงข้อมูลอุปกรณ์ได้' });
  }
});

// GET all logs
app.get('/api/logs', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id::text, TO_CHAR(created_at, 'YYYY-MM-DD') AS "logDate", TO_CHAR(created_at, 'HH24:MI:SS') AS "logTime",
              action, rack_id AS "rackId", u_position AS "uPosition", device_detail AS "deviceDetail", owner_team AS "ownerTeam", inspector_name AS "inspectorName", customer_name AS "customerName", customer_no AS "customerNo", ticket_no AS "ticketNo",
              serial_number AS "serialNumber", pdu_input AS "pduInput", COALESCE(pdu_a, '') AS "pduA", COALESCE(pdu_b, '') AS "pduB", power_input AS "powerInput",
              server_weight_kg::float AS "serverWeight", staff_name AS "staffName", notes
       FROM device_logs
       ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'ไม่สามารถดึงประวัติ Log ได้' });
  }
});

// POST create log-only entry (e.g. Internal hardware IN/OUT without rack slot)
app.post('/api/logs', async (req, res) => {
  try {
    const {
      action, rackId, deviceType, vendorModel, serialNumber,
      serverWeight, uStart, uHeight, ownerTeam, inspectorName,
      customerName, customerNo, ticketNo, staffName, logDate, logTime, notes
    } = req.body;

    if (!rackId) {
      return res.status(400).json({ error: 'กรุณาระบุตู้ Rack' });
    }
    const rackCheck = await pool.query('SELECT id FROM racks WHERE id = $1', [rackId]);
    if (rackCheck.rows.length === 0) {
      return res.status(400).json({ error: 'ไม่พบตู้ Rack ที่ระบุ' });
    }
    if (!staffName || !String(staffName).trim()) {
      return res.status(400).json({ error: 'กรุณาระบุชื่อเจ้าหน้าที่ผู้ดำเนินการ' });
    }

    const log = await insertLog(
      pool,
      action || 'นำเข้า (IN)',
      {
        rackId,
        deviceType: deviceType || 'internal_hardware',
        vendorModel: vendorModel || 'Internal hardware',
        serialNumber: serialNumber || '-',
        pduInput: '-',
        pduA: '',
        pduB: '',
        powerInput: '-',
        serverWeight: parseFloat(serverWeight) || 0,
        uStart: parseInt(uStart, 10) || 1,
        uHeight: parseInt(uHeight, 10) || 1,
        ownerTeam: ownerTeam || '',
        inspectorName: inspectorName || '',
        customerName: customerName || '',
        customerNo: customerNo || '',
        ticketNo: ticketNo || '',
        notes: notes || ''
      },
      String(staffName).trim(),
      logDate,
      logTime
    );
    res.status(201).json({ log });
  } catch (err) {
    console.error(err);
    fail(res, err, 'บันทึก Log ไม่สำเร็จ');
  }
});

// POST create device + log IN
app.post('/api/devices', async (req, res) => {
  try {
    const {
      rackId, deviceType, vendorModel, serialNumber, storageSlots, pduInput, pduA, pduB,
      powerInput, serverWeight, uStart, uHeight, face, ownerTeam, inspectorName, customerName, customerNo, ticketNo, staffName, logDate, logTime, status, notes
    } = req.body;

    if (!staffName || !String(staffName).trim()) {
      return res.status(400).json({ error: 'กรุณาระบุชื่อเจ้าหน้าที่ผู้นำเข้า' });
    }

    const uS = parseInt(uStart, 10);
    const uH = parseInt(uHeight, 10);
    const wt = parseFloat(serverWeight) || 0;

    const out = await tx(async db => {
    const check = await checkOverlap(db, rackId, uS, uH, face || 'front');
    if (check.error) throw httpError(400, check.error);

    const pduCombined = pduInput || [pduA, pduB].filter(Boolean).join(', ') || null;
    const result = await db.query(
      `INSERT INTO devices
        (rack_id, device_type, vendor_model, serial_number, storage_slots, pdu_input, pdu_a, pdu_b, power_input, server_weight_kg, u_start, u_height, face, owner_team, inspector_name, customer_name, customer_no, ticket_no, status, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING id::text, rack_id AS "rackId", device_type AS "deviceType", vendor_model AS "vendorModel",
                 serial_number AS "serialNumber", COALESCE(storage_slots, '[]'::jsonb) AS "storageSlots", pdu_input AS "pduInput", COALESCE(pdu_a, '') AS "pduA", COALESCE(pdu_b, '') AS "pduB", power_input AS "powerInput",
                 server_weight_kg::float AS "serverWeight", u_start AS "uStart", u_height AS "uHeight",
                 face, owner_team AS "ownerTeam", inspector_name AS "inspectorName", customer_name AS "customerName", customer_no AS "customerNo", ticket_no AS "ticketNo", status, notes`,
      [rackId, deviceType, vendorModel, serialNumber || null, JSON.stringify(storageSlots || []), pduCombined, pduA || null, pduB || null, powerInput || 'Dual', wt, uS, uH, face || 'front', ownerTeam || null, inspectorName || null, customerName || null, customerNo || null, ticketNo || null, status || 'online', notes || null]
    );

    const device = result.rows[0];
    const log = await insertLog(db, 'นำเข้า (IN)', device, String(staffName).trim(), logDate, logTime);
    return { device, log };
    });
    res.status(201).json(out);
  } catch (err) {
    fail(res, err, 'บันทึกอุปกรณ์ไม่สำเร็จ');
  }
});

// PUT update device + log UPDATE
app.put('/api/devices/:id', async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      return res.status(400).json({ error: 'รหัสอุปกรณ์ไม่ตรงกับฐานข้อมูล กรุณารีเฟรชหน้าเว็บ (F5) เพื่อซิงค์ข้อมูลล่าสุด' });
    }
    const existing = await pool.query('SELECT rack_id, vendor_model, face FROM devices WHERE id = $1', [req.params.id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'ไม่พบอุปกรณ์' });
    }
    const rackId = existing.rows[0].rack_id;

    const {
      vendorModel, serialNumber, storageSlots, pduInput, pduA, pduB, powerInput,
      serverWeight, uStart, uHeight, face, ownerTeam, inspectorName, customerName, customerNo, ticketNo, staffName, logDate, logTime, status, notes
    } = req.body;

    const finalVendorModel = vendorModel !== undefined ? String(vendorModel).trim() : existing.rows[0].vendor_model;
    const finalFace = face || existing.rows[0].face || 'front';
    const uS = parseInt(uStart, 10);
    const uH = parseInt(uHeight, 10);
    const wt = parseFloat(serverWeight) || 0;

    const out = await tx(async db => {
    const check = await checkOverlap(db, rackId, uS, uH, finalFace, req.params.id);
    if (check.error) throw httpError(400, check.error);

    const pduCombined = pduInput || [pduA, pduB].filter(Boolean).join(', ') || null;
    const result = await db.query(
      `UPDATE devices
       SET vendor_model = $1, serial_number = $2, storage_slots = COALESCE($3::jsonb, storage_slots), pdu_input = $4, pdu_a = $5, pdu_b = $6, power_input = $7,
           server_weight_kg = $8, u_start = $9, u_height = $10, face = $11,
           owner_team = $12, inspector_name = $13, customer_name = $14, customer_no = $15, ticket_no = $16, status = COALESCE($17, status), notes = $18, updated_at = NOW()
       WHERE id = $19
       RETURNING id::text, rack_id AS "rackId", device_type AS "deviceType", vendor_model AS "vendorModel",
                 serial_number AS "serialNumber", COALESCE(storage_slots, '[]'::jsonb) AS "storageSlots", pdu_input AS "pduInput", COALESCE(pdu_a, '') AS "pduA", COALESCE(pdu_b, '') AS "pduB", power_input AS "powerInput",
                 server_weight_kg::float AS "serverWeight", u_start AS "uStart", u_height AS "uHeight",
                 face, owner_team AS "ownerTeam", inspector_name AS "inspectorName", customer_name AS "customerName", customer_no AS "customerNo", ticket_no AS "ticketNo", status, notes`,
      [finalVendorModel, serialNumber || null, storageSlots ? JSON.stringify(storageSlots) : null, pduCombined, pduA || null, pduB || null, powerInput || 'Dual', wt, uS, uH, finalFace, ownerTeam || null, inspectorName || null, customerName || null, customerNo || null, ticketNo || null, status, notes || null, req.params.id]
    );

    if (!result.rows.length) throw httpError(404, 'ไม่พบอุปกรณ์');
    const device = result.rows[0];
    const log = await insertLog(db, 'แก้ไข (UPDATE)', device, (staffName && String(staffName).trim()) || '-', logDate, logTime);
    return { device, log };
    });
    res.json(out);
  } catch (err) {
    fail(res, err, 'อัปเดตอุปกรณ์ไม่สำเร็จ');
  }
});

// DELETE device + log OUT
app.delete('/api/devices/:id', async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      return res.status(400).json({ error: 'รหัสอุปกรณ์ไม่ตรงกับฐานข้อมูล กรุณารีเฟรชหน้าเว็บ (F5) เพื่อซิงค์ข้อมูลล่าสุด' });
    }
    const staffName = req.body && req.body.staffName ? String(req.body.staffName).trim() : '';
    if (!staffName) {
      return res.status(400).json({ error: 'กรุณาระบุชื่อเจ้าหน้าที่ผู้นำอุปกรณ์ออก' });
    }
    const out = await tx(async db => {
    const result = await db.query(
      `DELETE FROM devices WHERE id = $1
       RETURNING id::text, rack_id AS "rackId", device_type AS "deviceType", vendor_model AS "vendorModel",
                 serial_number AS "serialNumber", COALESCE(storage_slots, '[]'::jsonb) AS "storageSlots", pdu_input AS "pduInput", COALESCE(pdu_a, '') AS "pduA", COALESCE(pdu_b, '') AS "pduB", power_input AS "powerInput",
                 server_weight_kg::float AS "serverWeight", u_start AS "uStart", u_height AS "uHeight",
                 face, owner_team AS "ownerTeam", inspector_name AS "inspectorName", customer_name AS "customerName", customer_no AS "customerNo", ticket_no AS "ticketNo", status, notes`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      throw httpError(404, 'ไม่พบอุปกรณ์');
    }
    const logDate = req.body && req.body.logDate ? String(req.body.logDate).trim() : null;
    const logTime = req.body && req.body.logTime ? String(req.body.logTime).trim() : null;
    const log = await insertLog(db, 'นำออก (OUT)', result.rows[0], staffName, logDate, logTime);
    return { ok: true, log };
    });
    res.json(out);
  } catch (err) {
    fail(res, err, 'ลบอุปกรณ์ไม่สำเร็จ');
  }
});



// Auth Login API
app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const r = await pool.query('SELECT id::text, username, password, display_name AS "displayName" FROM users WHERE username = $1',
      [String(username || '').trim()]);
    const user = r.rows[0];
    if (!user || !checkPw(String(password || ''), user.password)) {
      return res.status(401).json({ error: 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง' });
    }
    delete user.password;
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { username: user.username, seen: Date.now() });
    res.json({ user, token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'เข้าสู่ระบบไม่สำเร็จ' });
  }
});

// Customers API
app.get('/api/customers', async (req, res) => {
  try {
    const result = await pool.query('SELECT id::text, customer_name AS "customerName", customer_no AS "customerNo" FROM customers ORDER BY customer_name');
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'ไม่สามารถดึงรายชื่อลูกค้าได้' });
  }
});

app.post('/api/customers', async (req, res) => {
  try {
    const { customerName, customerNo } = req.body;
    if (!customerName || !customerNo) {
      return res.status(400).json({ error: 'กรุณากรอกชื่อและรหัสลูกค้า' });
    }
    const result = await pool.query(
      'INSERT INTO customers (customer_name, customer_no) VALUES ($1, $2) RETURNING id::text, customer_name AS "customerName", customer_no AS "customerNo"',
      [String(customerName).trim(), String(customerNo).trim()]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Customer No. นี้มีอยู่ในระบบแล้ว' });
    }
    console.error(err);
    res.status(500).json({ error: 'บันทึกรายชื่อลูกค้าไม่สำเร็จ' });
  }
});

app.delete('/api/customers/:id', async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'รหัสลูกค้าไม่ถูกต้อง' });
  try {
    await pool.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'ลบรายชื่อลูกค้าไม่สำเร็จ' });
  }
});

async function ensureSchema() {
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    await pool.query(`ALTER TABLE racks ADD COLUMN IF NOT EXISTS phase INTEGER NOT NULL DEFAULT 1;`);
    await pool.query(`ALTER TABLE racks ADD COLUMN IF NOT EXISTS rack_name VARCHAR(120) DEFAULT '';`);
    await pool.query(`ALTER TABLE racks ADD COLUMN IF NOT EXISTS power_source_a VARCHAR(80) DEFAULT '';`);
    await pool.query(`ALTER TABLE racks ADD COLUMN IF NOT EXISTS power_source_b VARCHAR(80) DEFAULT '';`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS storage_slots JSONB DEFAULT '[]'::jsonb;`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS owner_team VARCHAR(80);`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS inspector_name VARCHAR(100);`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120);`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS customer_no VARCHAR(60);`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS ticket_no VARCHAR(60);`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS pdu_a VARCHAR(60);`);
    await pool.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS pdu_b VARCHAR(60);`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS pdu_a VARCHAR(60);`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS pdu_b VARCHAR(60);`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS inspector_name VARCHAR(100);`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120);`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS customer_no VARCHAR(60);`);
    await pool.query(`ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS ticket_no VARCHAR(60);`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS device_logs (
        id BIGSERIAL PRIMARY KEY,
        action VARCHAR(30) NOT NULL,
        rack_id VARCHAR(40) NOT NULL,
        u_position VARCHAR(30) NOT NULL,
        device_detail VARCHAR(180) NOT NULL,
        serial_number VARCHAR(80),
        pdu_input VARCHAR(60),
        power_input VARCHAR(10),
        server_weight_kg NUMERIC(6,2),
        staff_name VARCHAR(100) NOT NULL,
        notes TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS customers (
        id BIGSERIAL PRIMARY KEY,
        customer_name VARCHAR(120) NOT NULL,
        customer_no VARCHAR(60) UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGSERIAL PRIMARY KEY,
        username VARCHAR(60) UNIQUE NOT NULL,
        password VARCHAR(120) NOT NULL,
        display_name VARCHAR(100)
      );
    `);
    const users = await pool.query('SELECT id, password FROM users');
    for (const u of users.rows.filter(u => !u.password.startsWith('s1$'))) {
      await pool.query('UPDATE users SET password = $1 WHERE id = $2', [hashPw(u.password), u.id]);
    }
    if (!users.rows.length) {
      const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
      await pool.query("INSERT INTO users (username, password, display_name) VALUES ('admin', $1, 'IDC4 Admin')", [hashPw(pw)]);
      console.log(process.env.ADMIN_PASSWORD ? 'Created user admin' : `Created user admin, password: ${pw}`);
    }
    await seedOnce();
    console.log('PostgreSQL schema verified.');
  } catch (err) {
    console.error('Schema setup failed:', err.message);
    process.exit(1);
  }
}

// Seed rack names and customers one time only (later edits/deletes are kept)
async function seedOnce() {
  await pool.query('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY)');
  await tx(async db => {
    const first = await db.query("INSERT INTO app_meta VALUES ('seed_v1') ON CONFLICT DO NOTHING RETURNING key");
    if (!first.rowCount) return;
    const seed = require('./seed.json');
    for (const [id, name] of Object.entries(seed.rackNames)) {
      await db.query("UPDATE racks SET rack_name = $2 WHERE id = $1 AND COALESCE(rack_name, '') = ''", [id, name]);
    }
    for (const c of seed.customers) {
      await db.query('INSERT INTO customers (customer_name, customer_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.customerName, c.customerNo]);
    }
  });
}

ensureSchema().then(() => {
  app.listen(PORT, () => {
    console.log(`IDC4 Fackrack Server running at http://localhost:${PORT}`);
  });
});
