/**
 * IDC4 Rack Management — Google Apps Script (GAS) + Google Sheets Backend
 * Compatible with GitHub Pages Frontend (index.html)
 *
 * วิธีติดตั้ง:
 * 1. สร้าง Google Sheet ใหม่ -> เมนู Extensions -> Apps Script
 * 2. วางโค้ดนี้ลงใน Code.gs แล้วกด Save
 * 3. (ไม่บังคับ) รันฟังก์ชัน setupSheets() 1 ครั้งเพื่อสร้างแท็บและข้อมูลตู้ 544 ตู้ล่วงหน้า
 * 4. กด Deploy -> New deployment -> Web app
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 5. คัดลอก Web App URL (.../exec) ไปใส่ใน index.html (ตัวแปร GAS_WEBAPP_URL) หรือกรอกที่หน้า Login
 */

const IDLE_TTL_SEC = 900; // 15 นาที

function doGet(e) {
  return jsonOut({ ok: true, status: 200, data: { service: 'IDC4 Fackrack GAS Backend', status: 'running' } });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const req = JSON.parse(raw);
    const route = String(req.route || '');
    const method = String(req.method || 'GET').toUpperCase();
    const token = String(req.token || '');
    const body = req.body || {};

    // Public login & first-time register endpoints
    if (route === '/api/login' && method === 'POST') {
      return jsonOut(handleLogin(body));
    }
    if (route === '/api/register-password' && method === 'POST') {
      return jsonOut(handleRegisterPassword(body));
    }

    // Auth check for all other /api/* routes
    const sess = verifyToken(token);
    if (!sess) {
      return jsonOut({ ok: false, status: 401, error: 'กรุณาเข้าสู่ระบบใหม่' });
    }

    // Read routes (no lock needed)
    if (route === '/api/racks' && method === 'GET') return jsonOut(handleGetRacks());
    if (route === '/api/devices' && method === 'GET') return jsonOut(handleGetDevices());
    if (route === '/api/logs' && method === 'GET') return jsonOut(handleGetLogs());
    if (route === '/api/customers' && method === 'GET') return jsonOut(handleGetCustomers());

    // Write routes (use ScriptLock to prevent concurrent U-slot collisions)
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      let m;
      if ((m = route.match(/^\/api\/racks\/([^/]+)\/weight$/)) && method === 'PATCH') {
        return jsonOut(handlePatchRackWeight(decodeURIComponent(m[1]), body));
      }
      if ((m = route.match(/^\/api\/racks\/([^/]+)\/name$/)) && method === 'PATCH') {
        return jsonOut(handlePatchRackName(decodeURIComponent(m[1]), body));
      }
      if ((m = route.match(/^\/api\/racks\/([^/]+)\/power-sources$/)) && method === 'PATCH') {
        return jsonOut(handlePatchRackPowerSources(decodeURIComponent(m[1]), body));
      }
      if (route === '/api/logs' && method === 'POST') {
        return jsonOut(handlePostLog(body));
      }
      if (route === '/api/devices' && method === 'POST') {
        return jsonOut(handlePostDevice(body));
      }
      if ((m = route.match(/^\/api\/devices\/([^/]+)$/)) && method === 'PUT') {
        return jsonOut(handlePutDevice(decodeURIComponent(m[1]), body));
      }
      if ((m = route.match(/^\/api\/devices\/([^/]+)$/)) && method === 'DELETE') {
        return jsonOut(handleDeleteDevice(decodeURIComponent(m[1]), body));
      }
      if (route === '/api/customers' && method === 'POST') {
        return jsonOut(handlePostCustomer(body));
      }
      if ((m = route.match(/^\/api\/customers\/([^/]+)$/)) && method === 'DELETE') {
        return jsonOut(handleDeleteCustomer(decodeURIComponent(m[1])));
      }
      return jsonOut({ ok: false, status: 404, error: 'ไม่พบ Endpoint: ' + method + ' ' + route });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonOut({ ok: false, status: 500, error: 'GAS Error: ' + (err && err.message ? err.message : String(err)) });
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------- Spreadsheet Setup & Helpers ----------

function getSS() {
  const propId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  return propId ? SpreadsheetApp.openById(propId) : SpreadsheetApp.getActiveSpreadsheet();
}

function ensureSheet(name, headers) {
  const ss = getSS();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  } else if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function setupSheets() {
  const rackHeaders = ['id', 'rackCode', 'areaKey', 'areaLabel', 'zoneName', 'rowKey', 'rowLabel', 'totalU', 'rackWeight', 'phase', 'rackName', 'powerSourceA', 'powerSourceB'];
  const devHeaders = ['id', 'rackId', 'deviceType', 'vendorModel', 'serialNumber', 'storageSlots', 'pduInput', 'pduA', 'pduB', 'powerInput', 'serverWeight', 'uStart', 'uHeight', 'face', 'ownerTeam', 'inspectorName', 'customerName', 'customerNo', 'ticketNo', 'status', 'notes', 'createdAt', 'updatedAt'];
  const logHeaders = ['id', 'logDate', 'logTime', 'action', 'rackId', 'uPosition', 'deviceDetail', 'ownerTeam', 'inspectorName', 'customerName', 'customerNo', 'ticketNo', 'serialNumber', 'pduInput', 'pduA', 'pduB', 'powerInput', 'serverWeight', 'staffName', 'notes', 'createdAt'];
  const custHeaders = ['id', 'customerName', 'customerNo'];
  const userHeaders = ['id', 'username', 'password', 'displayName', 'status', 'registered'];

  const shRacks = ensureSheet('Racks', rackHeaders);
  ensureSheet('Devices', devHeaders);
  ensureSheet('DeviceLogs', logHeaders);
  ensureSheet('Customers', custHeaders);
  const shUsers = ensureSheet('Users', userHeaders);

  if (shRacks.getLastRow() <= 1) {
    const rows = generatePhase1RackRows();
    shRacks.getRange(2, 1, rows.length, rackHeaders.length).setValues(rows);
  }
  if (shUsers.getLastRow() <= 1) {
    shUsers.appendRow(['1', 'admin', hashPasswordGAS('idc4@2026'), 'IDC4 Admin', 'active', 'TRUE']);
  }
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function generatePhase1RackRows() {
  const rows = [];
  for (let n = 1; n <= 2; n++) {
    for (let r = 1; r <= 10; r++) {
      const c = `IDC4-NET${n}-R${pad2(r)}`;
      rows.push([c, c, `net${n}`, `Network ${n}`, `Zone ${n}`, `NET${n}`, `Network ${n} (10 Racks)`, 42, 110, 1, '', '', '']);
    }
  }
  for (let t = 1; t <= 2; t++) {
    for (let r = 1; r <= 10; r++) {
      const c = `IDC4-TEL${t}-R${pad2(r)}`;
      rows.push([c, c, `tel${t}`, `Telecom ${t}`, `Zone ${t}`, `TEL${t}`, `Telecom ${t} (10 Racks)`, 42, 110, 1, '', '', '']);
    }
  }
  for (let z = 1; z <= 2; z++) {
    for (let row = 1; row <= 12; row++) {
      const rowCode = `ROW${pad2(row)}`;
      for (let r = 1; r <= 21; r++) {
        const c = `IDC4-Z${z}-R${pad2(row)}-${pad2(r)}`;
        rows.push([c, c, `dc_z${z}`, `DC Hall Zone ${z}`, `Zone ${z}`, rowCode, `Row ${pad2(row)}`, 42, 110, 1, '', '', '']);
      }
    }
  }
  return rows;
}

function readObjects(sheetName) {
  const sh = getSS().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() <= 1) return [];
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (row.every(v => v === '' || v === null)) continue;
    const obj = { _row: i + 1 };
    headers.forEach((h, idx) => { obj[h] = row[idx]; });
    out.push(obj);
  }
  return out;
}

function nextId(sheetName) {
  const rows = readObjects(sheetName);
  let maxId = 0;
  rows.forEach(r => {
    const n = parseInt(r.id, 10);
    if (!isNaN(n) && n > maxId) maxId = n;
  });
  return String(maxId + 1);
}

// ---------- Auth & Password Encryption (Salted SHA-256) ----------

function sha256Hex(str) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  return raw.map(b => {
    const v = (b < 0) ? b + 256 : b;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

function hashPasswordGAS(pw, salt) {
  const s = salt || Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  let h = sha256Hex(s + ':' + pw);
  for (let i = 0; i < 250; i++) {
    h = sha256Hex(s + ':' + h);
  }
  return 'sha256$' + s + '$' + h;
}

function verifyPasswordGAS(pw, stored) {
  const str = String(stored || '');
  if (str.indexOf('sha256$') === 0) {
    const parts = str.split('$');
    if (parts.length !== 3) return false;
    const expected = hashPasswordGAS(pw, parts[1]);
    if (expected.length !== str.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
      diff |= expected.charCodeAt(i) ^ str.charCodeAt(i);
    }
    return diff === 0;
  }
  return str === pw;
}

function verifyToken(token) {
  if (!token) return null;
  const cache = CacheService.getScriptCache();
  const raw = cache.get('sess_' + token);
  if (!raw) return null;
  cache.put('sess_' + token, raw, IDLE_TTL_SEC);
  return JSON.parse(raw);
}

function isUserRegistered(u) {
  const val = String(u.registered || '').trim().toUpperCase();
  if (val === 'TRUE' || val === 'YES' || val === '1') return true;
  if (String(u.password || '').indexOf('sha256$') === 0 && val === '') return true;
  return false;
}

function handleLogin(body) {
  setupSheets();
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const users = readObjects('Users');
  const u = users.find(x => String(x.username || '').trim().toLowerCase() === username.toLowerCase());
  if (!u || String(u.status || 'active').toLowerCase() === 'disabled' || !verifyPasswordGAS(password, u.password)) {
    return { ok: false, status: 401, error: 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง' };
  }

  // First-time user: require registering a new 6-char password
  if (!isUserRegistered(u)) {
    const regToken = 'reg_' + Utilities.getUuid().replace(/-/g, '');
    CacheService.getScriptCache().put(regToken, JSON.stringify({ id: String(u.id), username: String(u.username) }), 600);
    return {
      ok: true,
      status: 200,
      data: {
        requireRegister: true,
        registerToken: regToken,
        user: { id: String(u.id), username: String(u.username), displayName: u.displayName || u.username }
      }
    };
  }

  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const userObj = { id: String(u.id), username: String(u.username), displayName: u.displayName || u.username };
  CacheService.getScriptCache().put('sess_' + token, JSON.stringify(userObj), IDLE_TTL_SEC);
  return { ok: true, status: 200, data: { user: userObj, token } };
}

function handleRegisterPassword(body) {
  const regToken = String(body.registerToken || '').trim();
  const newPassword = String(body.newPassword || '').trim();
  if (!regToken) return { ok: false, status: 401, error: 'หมดเวลาการลงทะเบียน กรุณาเข้าสู่ระบบใหม่อีกครั้ง' };
  if (newPassword.length < 6) {
    return { ok: false, status: 400, error: 'กรุณาตั้งรหัสผ่านใหม่อย่างน้อย 6 ตัวอักษร' };
  }

  const cache = CacheService.getScriptCache();
  const raw = cache.get(regToken);
  if (!raw) return { ok: false, status: 401, error: 'หมดเวลาการลงทะเบียน กรุณากรอกรหัสเริ่มต้นใหม่อีกครั้ง' };
  const regInfo = JSON.parse(raw);

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = getSS().getSheetByName('Users');
    if (!sh || sh.getLastRow() <= 1) return { ok: false, status: 404, error: 'ไม่พบบัญชีผู้ใช้งาน' };
    const values = sh.getDataRange().getValues();
    const headers = values[0].map(String);
    const idIdx = headers.indexOf('id');
    const userIdx = headers.indexOf('username');
    const pwIdx = headers.indexOf('password');
    let regIdx = headers.indexOf('registered');
    if (regIdx < 0) {
      regIdx = headers.length;
      sh.getRange(1, regIdx + 1).setValue('registered');
    }

    const targetUsername = String(regInfo.username || '').trim().toLowerCase();
    for (let i = 1; i < values.length; i++) {
      const rowUsername = userIdx >= 0 ? String(values[i][userIdx] || '').trim().toLowerCase() : '';
      const matched = (userIdx >= 0 && targetUsername)
        ? (rowUsername === targetUsername)
        : (String(values[i][idIdx]) === String(regInfo.id));
      if (matched) {
        const encrypted = hashPasswordGAS(newPassword);
        sh.getRange(i + 1, pwIdx + 1).setValue(encrypted);
        sh.getRange(i + 1, regIdx + 1).setValue('TRUE');
        cache.remove(regToken);

        const dispIdx = headers.indexOf('displayName');
        const displayName = dispIdx >= 0 ? String(values[i][dispIdx] || regInfo.username) : regInfo.username;
        const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
        const userObj = { id: String(regInfo.id), username: String(regInfo.username), displayName };
        cache.put('sess_' + token, JSON.stringify(userObj), IDLE_TTL_SEC);
        return { ok: true, status: 200, data: { user: userObj, token } };
      }
    }
    return { ok: false, status: 404, error: 'ไม่พบบัญชีผู้ใช้งาน' };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Racks ----------

function handleGetRacks() {
  setupSheets();
  const rows = readObjects('Racks').map(r => ({
    id: String(r.id),
    rackCode: String(r.rackCode || r.id),
    areaKey: String(r.areaKey || ''),
    areaLabel: String(r.areaLabel || ''),
    zoneName: String(r.zoneName || ''),
    rowKey: String(r.rowKey || ''),
    rowLabel: String(r.rowLabel || ''),
    totalU: Number(r.totalU) || 42,
    rackWeight: Number(r.rackWeight) || 110,
    phase: 1,
    rackName: String(r.rackName || ''),
    powerSourceA: String(r.powerSourceA || ''),
    powerSourceB: String(r.powerSourceB || '')
  }));
  return { ok: true, status: 200, data: rows };
}

function updateRackField(rackId, updates) {
  const sh = getSS().getSheetByName('Racks');
  if (!sh || sh.getLastRow() <= 1) return null;
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const idIdx = headers.indexOf('id');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idIdx]) === String(rackId)) {
      Object.keys(updates).forEach(col => {
        const cIdx = headers.indexOf(col);
        if (cIdx >= 0) sh.getRange(i + 1, cIdx + 1).setValue(updates[col]);
      });
      return true;
    }
  }
  return null;
}

function handlePatchRackWeight(rackId, body) {
  const weight = parseFloat(body.rackWeight);
  if (isNaN(weight) || weight < 0) return { ok: false, status: 400, error: 'น้ำหนักตู้ไม่ถูกต้อง' };
  const ok = updateRackField(rackId, { rackWeight: weight });
  if (!ok) return { ok: false, status: 404, error: 'ไม่พบตู้ Rack' };
  return { ok: true, status: 200, data: { id: rackId, rackWeight: weight } };
}

function handlePatchRackName(rackId, body) {
  const rackName = String(body.rackName || '').trim().slice(0, 120);
  const ok = updateRackField(rackId, { rackName });
  if (!ok) return { ok: false, status: 404, error: 'ไม่พบตู้ Rack' };
  return { ok: true, status: 200, data: { id: rackId, rackName } };
}

function handlePatchRackPowerSources(rackId, body) {
  const powerSourceA = String(body.powerSourceA || '').trim().slice(0, 80);
  const powerSourceB = String(body.powerSourceB || '').trim().slice(0, 80);
  const ok = updateRackField(rackId, { powerSourceA, powerSourceB });
  if (!ok) return { ok: false, status: 404, error: 'ไม่พบตู้ Rack' };
  return { ok: true, status: 200, data: { id: rackId, powerSourceA, powerSourceB } };
}

// ---------- Devices & Logs ----------

function mapDeviceRow(d) {
  let slots = [];
  try { slots = d.storageSlots ? JSON.parse(String(d.storageSlots)) : []; } catch (e) { slots = []; }
  return {
    id: String(d.id),
    rackId: String(d.rackId),
    deviceType: String(d.deviceType || ''),
    vendorModel: String(d.vendorModel || ''),
    serialNumber: d.serialNumber ? String(d.serialNumber) : null,
    storageSlots: Array.isArray(slots) ? slots : [],
    pduInput: d.pduInput ? String(d.pduInput) : null,
    pduA: String(d.pduA || ''),
    pduB: String(d.pduB || ''),
    powerInput: String(d.powerInput || 'Dual'),
    serverWeight: Number(d.serverWeight) || 0,
    uStart: Number(d.uStart) || 1,
    uHeight: Number(d.uHeight) || 1,
    face: String(d.face || 'front'),
    ownerTeam: d.ownerTeam ? String(d.ownerTeam) : null,
    inspectorName: d.inspectorName ? String(d.inspectorName) : null,
    customerName: d.customerName ? String(d.customerName) : null,
    customerNo: d.customerNo ? String(d.customerNo) : null,
    ticketNo: d.ticketNo ? String(d.ticketNo) : null,
    status: String(d.status || 'online'),
    notes: d.notes ? String(d.notes) : null
  };
}

function handleGetDevices() {
  const rows = readObjects('Devices').map(mapDeviceRow);
  rows.sort((a, b) => a.rackId.localeCompare(b.rackId) || b.uStart - a.uStart);
  return { ok: true, status: 200, data: rows };
}

function handleGetLogs() {
  const rows = readObjects('DeviceLogs').map(l => ({
    id: String(l.id),
    logDate: String(l.logDate || ''),
    logTime: String(l.logTime || ''),
    action: String(l.action || ''),
    rackId: String(l.rackId || ''),
    uPosition: String(l.uPosition || ''),
    deviceDetail: String(l.deviceDetail || ''),
    ownerTeam: l.ownerTeam ? String(l.ownerTeam) : null,
    inspectorName: l.inspectorName ? String(l.inspectorName) : null,
    customerName: l.customerName ? String(l.customerName) : null,
    customerNo: l.customerNo ? String(l.customerNo) : null,
    ticketNo: l.ticketNo ? String(l.ticketNo) : null,
    serialNumber: l.serialNumber ? String(l.serialNumber) : null,
    pduInput: l.pduInput ? String(l.pduInput) : null,
    pduA: String(l.pduA || ''),
    pduB: String(l.pduB || ''),
    powerInput: l.powerInput ? String(l.powerInput) : null,
    serverWeight: Number(l.serverWeight) || 0,
    staffName: String(l.staffName || ''),
    notes: l.notes ? String(l.notes) : null
  }));
  rows.reverse();
  return { ok: true, status: 200, data: rows };
}

function facesOverlap(f1, f2) {
  return f1 === 'both' || f2 === 'both' || f1 === f2;
}

function checkOverlapGAS(rackId, uStart, uHeight, face, ignoreId) {
  if (!Number.isInteger(uStart) || !Number.isInteger(uHeight)) return 'ตำแหน่ง U ต้องเป็นตัวเลข';
  if (['front', 'rear', 'both'].indexOf(face) < 0) return 'ด้านติดตั้ง (face) ไม่ถูกต้อง';
  const racks = readObjects('Racks');
  const rack = racks.find(r => String(r.id) === String(rackId));
  if (!rack) return 'ไม่พบตู้ Rack ที่ระบุ';
  const totalU = Number(rack.totalU) || 42;
  const uEnd = uStart + uHeight - 1;
  if (uStart < 1 || uHeight < 1 || uEnd > totalU) return `ตำแหน่ง U เกินขอบเขตตู้ ${totalU}U (U${uStart}–U${uEnd})`;

  const devs = readObjects('Devices').filter(d => String(d.rackId) === String(rackId));
  for (let i = 0; i < devs.length; i++) {
    const d = devs[i];
    if (ignoreId && String(d.id) === String(ignoreId)) continue;
    if (!facesOverlap(String(d.face), face)) continue;
    const dStart = Number(d.uStart);
    const dEnd = dStart + Number(d.uHeight) - 1;
    if (uStart <= dEnd && uEnd >= dStart) {
      return `ตำแหน่งซ้อนทับกับ ${d.vendorModel || d.deviceType} (U${dStart}–U${dEnd}, ${d.face})`;
    }
  }
  return null;
}

function normalizeSerialGAS(sn) {
  const s = String(sn || '').trim().toLowerCase();
  if (!s || s === '-' || s === 'n/a' || s === 'na' || s === 'none') return '';
  return s;
}

function checkDuplicateSerialGAS(rawSerial, storageSlots, ignoreId) {
  let slotsArr = [];
  if (Array.isArray(storageSlots)) {
    slotsArr = storageSlots;
  } else if (typeof storageSlots === 'string' && storageSlots.trim()) {
    try { const parsed = JSON.parse(storageSlots); if (Array.isArray(parsed)) slotsArr = parsed; } catch (e) {}
  }

  // Collect all candidate serials from this payload (main + slots)
  const candidates = [];
  const mainNorm = normalizeSerialGAS(rawSerial);
  if (mainNorm) candidates.push({ raw: String(rawSerial).trim(), norm: mainNorm, slot: null });

  const seenInSlots = {};
  for (let i = 0; i < slotsArr.length; i++) {
    const sl = slotsArr[i];
    if (!sl) continue;
    const snNorm = normalizeSerialGAS(sl.serial);
    if (!snNorm) continue;
    const slNum = sl.slot || (i + 1);
    if (seenInSlots[snNorm]) {
      return `ไม่สามารถบันทึกได้: Serial Number "${String(sl.serial).trim()}" ซ้ำกันภายใน Slot ${seenInSlots[snNorm]} และ Slot ${slNum}`;
    }
    seenInSlots[snNorm] = slNum;
    if (!candidates.some(c => c.norm === snNorm)) {
      candidates.push({ raw: String(sl.serial).trim(), norm: snNorm, slot: slNum });
    }
  }
  if (!candidates.length) return null;

  const devs = readObjects('Devices');
  for (let i = 0; i < devs.length; i++) {
    const d = devs[i];
    if (ignoreId && String(d.id) === String(ignoreId)) continue;
    const uStart = Number(d.uStart) || 1;
    const uEnd = uStart + Math.max(1, Number(d.uHeight) || 1) - 1;
    const uText = uEnd > uStart ? `U${uStart}–U${uEnd}` : `U${uStart}`;
    const faceText = String(d.face || '').toLowerCase() === 'rear' ? 'Rear' : 'Front';
    const devMainNorm = normalizeSerialGAS(d.serialNumber);

    let devSlots = [];
    if (d.storageSlots) {
      try {
        const parsed = typeof d.storageSlots === 'string' ? JSON.parse(d.storageSlots) : d.storageSlots;
        if (Array.isArray(parsed)) devSlots = parsed;
      } catch (e) {}
    }

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      if (devMainNorm && devMainNorm === cand.norm) {
        return `ไม่สามารถบันทึกได้: Serial Number "${cand.raw}" ซ้ำกับอุปกรณ์ที่มีอยู่แล้วที่ Rack ${d.rackId} ตำแหน่ง ${uText} (${faceText}) — ถ้าจะนำเข้า กรุณาลบ (นำออก) จากตำแหน่งเดิมก่อน`;
      }
      for (let s = 0; s < devSlots.length; s++) {
        const sl = devSlots[s];
        if (sl && normalizeSerialGAS(sl.serial) === cand.norm) {
          const slNum = sl.slot || (s + 1);
          return `ไม่สามารถบันทึกได้: Serial Number "${cand.raw}" ซ้ำกับอุปกรณ์ที่มีอยู่แล้วที่ Rack ${d.rackId} ตำแหน่ง ${uText} (${faceText} · Slot ${slNum}) — ถ้าจะนำเข้า กรุณาลบ (นำออก) จากตำแหน่งเดิมก่อน`;
        }
      }
    }
  }
  return null;
}

function insertLogGAS(action, dev, staffName, logDate, logTime) {
  const sh = getSS().getSheetByName('DeviceLogs');
  const id = nextId('DeviceLogs');
  const now = new Date();
  const tz = Session.getScriptTimeZone() || 'Asia/Bangkok';
  const dStr = logDate || Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const tStr = logTime ? (logTime.length === 5 ? logTime + ':00' : logTime) : Utilities.formatDate(now, tz, 'HH:mm:ss');
  const uPos = Number(dev.uHeight) > 1 ? `U${dev.uStart}-${Number(dev.uStart) + Number(dev.uHeight) - 1} (${dev.uHeight}U)` : `U${dev.uStart}`;
  const detail = `${dev.vendorModel || dev.deviceType} (${dev.deviceType})`;
  const createdAt = now.toISOString();

  sh.appendRow([
    id, dStr, tStr, action, dev.rackId, uPos, detail,
    dev.ownerTeam || '', dev.inspectorName || '', dev.customerName || '', dev.customerNo || '', dev.ticketNo || '',
    dev.serialNumber || '-', dev.pduInput || '-', dev.pduA || '', dev.pduB || '', dev.powerInput || 'Dual',
    Number(dev.serverWeight) || 0, staffName || '-', dev.notes || '', createdAt
  ]);

  return {
    id, logDate: dStr, logTime: tStr, action, rackId: dev.rackId, uPosition: uPos, deviceDetail: detail,
    ownerTeam: dev.ownerTeam || null, inspectorName: dev.inspectorName || null,
    customerName: dev.customerName || null, customerNo: dev.customerNo || null, ticketNo: dev.ticketNo || null,
    serialNumber: dev.serialNumber || '-', pduInput: dev.pduInput || '-',
    pduA: dev.pduA || '', pduB: dev.pduB || '', powerInput: dev.powerInput || 'Dual',
    serverWeight: Number(dev.serverWeight) || 0, staffName: staffName || '-', notes: dev.notes || null
  };
}

function handlePostLog(body) {
  if (!body.staffName || !String(body.staffName).trim()) {
    return { ok: false, status: 400, error: 'กรุณาระบุชื่อเจ้าหน้าที่ผู้บันทึก' };
  }
  const log = insertLogGAS(body.action || 'นำเข้า (IN)', {
    rackId: body.rackId || '-',
    deviceType: body.deviceType || 'internal_hardware',
    vendorModel: body.vendorModel || 'Internal hardware',
    serialNumber: body.serialNumber || '-',
    pduInput: '-', pduA: '', pduB: '', powerInput: '-',
    serverWeight: parseFloat(body.serverWeight) || 0,
    uStart: parseInt(body.uStart, 10) || 1,
    uHeight: parseInt(body.uHeight, 10) || 1,
    ownerTeam: body.ownerTeam || null, inspectorName: body.inspectorName || null,
    customerName: body.customerName || null, customerNo: body.customerNo || null,
    ticketNo: body.ticketNo || null, notes: body.notes || null
  }, String(body.staffName).trim(), body.logDate, body.logTime);
  return { ok: true, status: 201, data: { log } };
}

function handlePostDevice(body) {
  if (!body.staffName || !String(body.staffName).trim()) {
    return { ok: false, status: 400, error: 'กรุณาระบุชื่อเจ้าหน้าที่ผู้นำอุปกรณ์เข้า' };
  }
  const uS = parseInt(body.uStart, 10);
  const uH = parseInt(body.uHeight, 10);
  const face = body.face || 'front';
  const overlapErr = checkOverlapGAS(body.rackId, uS, uH, face, null);
  if (overlapErr) return { ok: false, status: 400, error: overlapErr };
  const dupErr = checkDuplicateSerialGAS(body.serialNumber, body.storageSlots, null);
  if (dupErr) return { ok: false, status: 409, error: dupErr };

  const sh = getSS().getSheetByName('Devices');
  const id = nextId('Devices');
  const pduCombined = body.pduInput || [body.pduA, body.pduB].filter(Boolean).join(', ') || '';
  const wt = parseFloat(body.serverWeight) || 0;
  const nowIso = new Date().toISOString();

  sh.appendRow([
    id, body.rackId, body.deviceType, body.vendorModel, body.serialNumber || '',
    JSON.stringify(body.storageSlots || []), pduCombined, body.pduA || '', body.pduB || '',
    body.powerInput || 'Dual', wt, uS, uH, face,
    body.ownerTeam || '', body.inspectorName || '', body.customerName || '', body.customerNo || '',
    body.ticketNo || '', body.status || 'online', body.notes || '', nowIso, nowIso
  ]);

  const device = mapDeviceRow({
    id, rackId: body.rackId, deviceType: body.deviceType, vendorModel: body.vendorModel,
    serialNumber: body.serialNumber || null, storageSlots: JSON.stringify(body.storageSlots || []),
    pduInput: pduCombined || null, pduA: body.pduA || '', pduB: body.pduB || '',
    powerInput: body.powerInput || 'Dual', serverWeight: wt, uStart: uS, uHeight: uH, face,
    ownerTeam: body.ownerTeam || null, inspectorName: body.inspectorName || null,
    customerName: body.customerName || null, customerNo: body.customerNo || null,
    ticketNo: body.ticketNo || null, status: body.status || 'online', notes: body.notes || null
  });
  const log = insertLogGAS('นำเข้า (IN)', device, String(body.staffName).trim(), body.logDate, body.logTime);
  return { ok: true, status: 201, data: { device, log } };
}

function handlePutDevice(id, body) {
  const sh = getSS().getSheetByName('Devices');
  if (!sh || sh.getLastRow() <= 1) return { ok: false, status: 404, error: 'ไม่พบอุปกรณ์' };
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const idIdx = headers.indexOf('id');

  let rowNum = -1;
  let existing = null;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idIdx]) === String(id)) {
      rowNum = i + 1;
      existing = {};
      headers.forEach((h, idx) => { existing[h] = values[i][idx]; });
      break;
    }
  }
  if (rowNum < 0) return { ok: false, status: 404, error: 'ไม่พบอุปกรณ์' };

  const uS = parseInt(body.uStart, 10);
  const uH = parseInt(body.uHeight, 10);
  const face = body.face || existing.face;
  const overlapErr = checkOverlapGAS(existing.rackId, uS, uH, face, id);
  if (overlapErr) return { ok: false, status: 400, error: overlapErr };
  const slotsForDupCheck = body.storageSlots !== undefined ? body.storageSlots : existing.storageSlots;
  const dupErr = checkDuplicateSerialGAS(body.serialNumber, slotsForDupCheck, id);
  if (dupErr) return { ok: false, status: 409, error: dupErr };

  const pduCombined = body.pduInput || [body.pduA, body.pduB].filter(Boolean).join(', ') || '';
  const wt = parseFloat(body.serverWeight) || 0;
  const slotsStr = body.storageSlots ? JSON.stringify(body.storageSlots) : String(existing.storageSlots || '[]');
  const statusVal = body.status || existing.status || 'online';
  const nowIso = new Date().toISOString();

  const updatedObj = {
    id: String(id),
    rackId: String(existing.rackId),
    deviceType: String(existing.deviceType),
    vendorModel: body.vendorModel,
    serialNumber: body.serialNumber || '',
    storageSlots: slotsStr,
    pduInput: pduCombined,
    pduA: body.pduA || '',
    pduB: body.pduB || '',
    powerInput: body.powerInput || 'Dual',
    serverWeight: wt,
    uStart: uS,
    uHeight: uH,
    face,
    ownerTeam: body.ownerTeam || '',
    inspectorName: body.inspectorName || '',
    customerName: body.customerName || '',
    customerNo: body.customerNo || '',
    ticketNo: body.ticketNo || '',
    status: statusVal,
    notes: body.notes || '',
    createdAt: existing.createdAt || nowIso,
    updatedAt: nowIso
  };
  sh.getRange(rowNum, 1, 1, headers.length).setValues([headers.map(h => updatedObj[h])]);

  const device = mapDeviceRow(updatedObj);
  const log = insertLogGAS('แก้ไข (UPDATE)', device, (body.staffName && String(body.staffName).trim()) || '-', body.logDate, body.logTime);
  return { ok: true, status: 200, data: { device, log } };
}

function handleDeleteDevice(id, body) {
  const staffName = body && body.staffName ? String(body.staffName).trim() : '';
  if (!staffName) return { ok: false, status: 400, error: 'กรุณาระบุชื่อเจ้าหน้าที่ผู้นำอุปกรณ์ออก' };

  const sh = getSS().getSheetByName('Devices');
  if (!sh || sh.getLastRow() <= 1) return { ok: false, status: 404, error: 'ไม่พบอุปกรณ์' };
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const idIdx = headers.indexOf('id');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idIdx]) === String(id)) {
      const existing = {};
      headers.forEach((h, idx) => { existing[h] = values[i][idx]; });
      const dev = mapDeviceRow(existing);
      sh.deleteRow(i + 1);
      const log = insertLogGAS('นำออก (OUT)', dev, staffName, body.logDate, body.logTime);
      return { ok: true, status: 200, data: { ok: true, log } };
    }
  }
  return { ok: false, status: 404, error: 'ไม่พบอุปกรณ์' };
}

// ---------- Customers ----------

function handleGetCustomers() {
  const rows = readObjects('Customers').map(c => ({
    id: String(c.id),
    customerName: String(c.customerName || ''),
    customerNo: String(c.customerNo || '')
  }));
  rows.sort((a, b) => a.customerName.localeCompare(b.customerName));
  return { ok: true, status: 200, data: rows };
}

function handlePostCustomer(body) {
  const customerName = String(body.customerName || '').trim();
  const customerNo = String(body.customerNo || '').trim();
  if (!customerName || !customerNo) return { ok: false, status: 400, error: 'กรุณากรอกชื่อและรหัสลูกค้า' };

  const existing = readObjects('Customers');
  if (existing.some(c => String(c.customerNo) === customerNo)) {
    return { ok: false, status: 400, error: 'Customer No. นี้มีอยู่ในระบบแล้ว' };
  }
  const sh = getSS().getSheetByName('Customers');
  const id = nextId('Customers');
  sh.appendRow([id, customerName, customerNo]);
  return { ok: true, status: 201, data: { id, customerName, customerNo } };
}

function handleDeleteCustomer(id) {
  if (!/^\d+$/.test(String(id))) return { ok: false, status: 400, error: 'รหัสลูกค้าไม่ถูกต้อง' };
  const sh = getSS().getSheetByName('Customers');
  if (!sh || sh.getLastRow() <= 1) return { ok: true, status: 200, data: { ok: true } };
  const values = sh.getDataRange().getValues();
  const idIdx = values[0].map(String).indexOf('id');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idIdx]) === String(id)) {
      sh.deleteRow(i + 1);
      break;
    }
  }
  return { ok: true, status: 200, data: { ok: true } };
}
