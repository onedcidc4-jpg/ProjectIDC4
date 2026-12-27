/**
 * IDC4 Construction Project Dashboard — Google Apps Script (GAS) Backend
 * แยกต่างหากจาก FackRack (gas/Code.gs) เพื่อแยกโควตาและฐานข้อมูล Google Sheets
 *
 * วิธีติดตั้ง:
 * 1. สร้าง Google Sheet ใหม่สำหรับ Construction Project Dashboard
 * 2. ไปที่เมนู ส่วนขยาย (Extensions) -> Apps Script
 * 3. ลบโค้ดเดิมใน รหัส.gs แล้ววางโค้ดนี้ทั้งหมด -> กด Ctrl+S
 * 4. (แนะนำ) เลือกฟังก์ชัน setupSheets แล้วกด "เรียกใช้" (Run) 1 ครั้ง เพื่อสร้างแท็บ Tasks และ Snapshots
 * 5. กด "การทำให้ใช้งานได้" (Deploy) -> "การทำให้ใช้งานได้รายการใหม่" (New deployment) -> Web app
 *    - ดำเนินการในฐานะ (Execute as): ฉัน (Me)
 *    - ผู้ที่มีสิทธิ์เข้าถึง (Who has access): ทุกคน (Anyone)
 * 6. คัดลอก Web App URL (.../exec) ไปใส่ใน public/construction/index.html (ตัวแปร CONSTRUCTION_GAS_URL)
 */

function doGet() {
  return jsonOut({ ok: true, service: 'IDC4 Construction Dashboard GAS', status: 'running' });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const req = JSON.parse(raw);
    const route = String(req.route || '');
    const method = String(req.method || 'GET').toUpperCase();
    const body = req.body || {};

    // Read-only routes (no ScriptLock needed)
    if (route === '/health' && method === 'GET') {
      return jsonOut({ ok: true, service: 'IDC4 Construction Dashboard GAS', status: 'running' });
    }
    if (route === '/tasks' && method === 'GET') {
      return jsonOut({ ok: true, tasks: readObjects_('Tasks').map(mapTaskRow_) });
    }
    if (route === '/snapshots' && method === 'GET') {
      const snaps = readObjects_('Snapshots').map(mapSnapshotRow_).sort((a, b) => a.week - b.week);
      return jsonOut({ ok: true, snapshots: snaps });
    }

    // Write routes protected by ScriptLock for safe multi-user editing
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      ensureSheets_();
      let m;

      if (route === '/tasks' && method === 'POST') {
        return jsonOut(handleCreateTask_(body));
      }
      if (route === '/tasks/import' && method === 'POST') {
        return jsonOut(handleImportTasks_(body));
      }
      if (route === '/reset' && method === 'POST') {
        return jsonOut(handleResetTasks_());
      }
      if ((m = route.match(/^\/tasks\/([^/]+)\/progress$/)) && method === 'PATCH') {
        return jsonOut(handlePatchProgress_(decodeURIComponent(m[1]), body));
      }
      if ((m = route.match(/^\/tasks\/([^/]+)$/)) && method === 'PUT') {
        return jsonOut(handleUpdateTask_(decodeURIComponent(m[1]), body));
      }
      if ((m = route.match(/^\/tasks\/([^/]+)$/)) && method === 'DELETE') {
        return jsonOut(handleDeleteTask_(decodeURIComponent(m[1])));
      }
      if (route === '/snapshots' && method === 'POST') {
        return jsonOut(handleSaveSnapshot_(body));
      }
      if ((m = route.match(/^\/snapshots\/([^/]+)$/)) && method === 'DELETE') {
        return jsonOut(handleDeleteSnapshot_(decodeURIComponent(m[1])));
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

const TASK_HEADERS = [
  'id', 'category', 'phase', 'subType', 'name', 'owner',
  'startWeek', 'endWeek', 'budget', 'progress', 'severity',
  'notes', 'photos', 'updatedAt'
];

const SNAPSHOT_HEADERS = [
  'week', 'date', 'overallActual', 'overallPlan', 'taskCount', 'note'
];

function setupSheets() {
  ensureSheets_();
  return 'สร้างแท็บ Tasks และ Snapshots เรียบร้อยแล้ว';
}

function ensureSheets_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let tSh = ss.getSheetByName('Tasks');
  if (!tSh) {
    tSh = ss.insertSheet('Tasks');
    tSh.appendRow(TASK_HEADERS);
    tSh.setFrozenRows(1);
  }
  let sSh = ss.getSheetByName('Snapshots');
  if (!sSh) {
    sSh = ss.insertSheet('Snapshots');
    sSh.appendRow(SNAPSHOT_HEADERS);
    sSh.setFrozenRows(1);
  }
}

function readObjects_(sheetName) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() <= 1) return [];
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (row[0] === '' || row[0] === null || typeof row[0] === 'undefined') continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = row[c];
    }
    out.push(obj);
  }
  return out;
}

function safePhotosJson_(photos) {
  if (!Array.isArray(photos)) return '[]';
  // Guard Google Sheets 50,000-char cell limit by keeping only lightweight metadata if too large
  const raw = JSON.stringify(photos);
  if (raw.length <= 45000) return raw;
  const slim = photos.map(p => ({
    name: String((p && p.name) || 'photo'),
    filename: String((p && p.filename) || ''),
    url: String((p && p.url) || '')
  }));
  return JSON.stringify(slim).slice(0, 45000);
}

function mapTaskRow_(r) {
  let photos = [];
  if (typeof r.photos === 'string' && r.photos.trim()) {
    try { const parsed = JSON.parse(r.photos); if (Array.isArray(parsed)) photos = parsed; } catch (e) {}
  } else if (Array.isArray(r.photos)) {
    photos = r.photos;
  }
  return {
    id: String(r.id || '').trim(),
    category: String(r.category || ''),
    phase: String(r.phase || 'Installation'),
    subType: String(r.subType || ''),
    name: String(r.name || ''),
    owner: String(r.owner || ''),
    startWeek: Number(r.startWeek) || 1,
    endWeek: Number(r.endWeek) || 1,
    budget: Number(r.budget) || 0,
    progress: Math.max(0, Math.min(100, Number(r.progress) || 0)),
    severity: String(r.severity || 'none'),
    notes: String(r.notes || ''),
    photos,
    updatedAt: String(r.updatedAt || todayIso_())
  };
}

function mapSnapshotRow_(r) {
  return {
    week: Number(r.week) || 1,
    date: String(r.date || todayIso_()),
    overallActual: Number(r.overallActual) || 0,
    overallPlan: Number(r.overallPlan) || 0,
    taskCount: Number(r.taskCount) || 0,
    note: String(r.note || '')
  };
}

function todayIso_() {
  return Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
}

function taskToRow_(t) {
  const mapped = mapTaskRow_(t);
  return [
    mapped.id, mapped.category, mapped.phase, mapped.subType, mapped.name, mapped.owner,
    mapped.startWeek, mapped.endWeek, mapped.budget, mapped.progress, mapped.severity,
    mapped.notes, safePhotosJson_(mapped.photos), mapped.updatedAt
  ];
}

function handleCreateTask_(body) {
  const t = mapTaskRow_({ ...body, updatedAt: body.updatedAt || todayIso_() });
  if (!t.id || !t.name) return { ok: false, status: 400, error: 'กรุณาระบุ id และ name ของงาน' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Tasks');
  const existing = readObjects_('Tasks');
  if (existing.some(r => String(r.id) === t.id)) {
    return handleUpdateTask_(t.id, t);
  }
  sh.appendRow(taskToRow_(t));
  return { ok: true, task: t };
}

function handleUpdateTask_(id, body) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Tasks');
  const values = sh.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(id)) {
      const updated = mapTaskRow_({ ...body, id: String(id), updatedAt: body.updatedAt || todayIso_() });
      sh.getRange(i + 1, 1, 1, TASK_HEADERS.length).setValues([taskToRow_(updated)]);
      return { ok: true, task: updated };
    }
  }
  return handleCreateTask_({ ...body, id: String(id) });
}

function handlePatchProgress_(id, body) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Tasks');
  const values = sh.getDataRange().getValues();
  const progIdx = TASK_HEADERS.indexOf('progress');
  const updIdx = TASK_HEADERS.indexOf('updatedAt');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(id)) {
      const progress = Math.max(0, Math.min(100, Number(body.progress) || 0));
      const updatedAt = todayIso_();
      sh.getRange(i + 1, progIdx + 1).setValue(progress);
      sh.getRange(i + 1, updIdx + 1).setValue(updatedAt);
      return { ok: true, id: String(id), progress, updatedAt };
    }
  }
  return { ok: false, status: 404, error: 'ไม่พบงาน: ' + id };
}

function handleDeleteTask_(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Tasks');
  const values = sh.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(id)) {
      sh.deleteRow(i + 1);
      return { ok: true, deletedId: String(id) };
    }
  }
  return { ok: false, status: 404, error: 'ไม่พบงาน: ' + id };
}

function handleImportTasks_(body) {
  const incoming = Array.isArray(body.tasks) ? body.tasks : [];
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Tasks');
  const lastRow = sh.getLastRow();
  if (lastRow > 1) sh.deleteRows(2, lastRow - 1);
  if (incoming.length > 0) {
    const rows = incoming.map(taskToRow_);
    sh.getRange(2, 1, rows.length, TASK_HEADERS.length).setValues(rows);
  }
  return { ok: true, count: incoming.length };
}

function handleResetTasks_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Tasks');
  const lastRow = sh.getLastRow();
  if (lastRow > 1) sh.deleteRows(2, lastRow - 1);
  return { ok: true, reset: true };
}

function handleSaveSnapshot_(body) {
  const snap = mapSnapshotRow_(body);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Snapshots');
  const values = sh.getDataRange().getValues();
  const row = [snap.week, snap.date, snap.overallActual, snap.overallPlan, snap.taskCount, snap.note];
  for (let i = 1; i < values.length; i++) {
    if (Number(values[i][0]) === snap.week) {
      sh.getRange(i + 1, 1, 1, SNAPSHOT_HEADERS.length).setValues([row]);
      return { ok: true, snapshot: snap };
    }
  }
  sh.appendRow(row);
  return { ok: true, snapshot: snap };
}

function handleDeleteSnapshot_(weekStr) {
  const week = Number(weekStr);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Snapshots');
  const values = sh.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (Number(values[i][0]) === week) {
      sh.deleteRow(i + 1);
      return { ok: true, deletedWeek: week };
    }
  }
  return { ok: false, status: 404, error: 'ไม่พบ Snapshot สัปดาห์: ' + weekStr };
}
