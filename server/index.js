import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import Database from 'better-sqlite3';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';
import { matchStatementTransactions, parseStatementTransactions } from './statement-parser.js';
import { reconstructPdfText } from './pdf-text.js';
import { extractSlipWithOpenAI } from './ai-finance.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, '..');
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const sessionCookieName = 'buildflow_session';
const sessionDurationSeconds = 8 * 60 * 60;
const maxPdfSize = 15 * 1024 * 1024;
const maxPdfPages = 20;
const maxSlipSize = 2 * 1024 * 1024;

if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 12) {
  throw new Error('Set ADMIN_PASSWORD to a password with at least 12 characters.');
}
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error('Set SESSION_SECRET to a random secret with at least 32 characters.');
}

process.umask(0o077);
fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
const ocrCacheDirectory = path.join(dataDirectory, 'ocr-cache');
fs.mkdirSync(ocrCacheDirectory, { recursive: true, mode: 0o700 });
const database = new Database(path.join(dataDirectory, 'buildflow.sqlite'));
database.pragma('journal_mode = WAL');
database.pragma('foreign_keys = ON');
database.exec(`
  CREATE TABLE IF NOT EXISTS disbursements (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    amount REAL NOT NULL,
    reference TEXT NOT NULL,
    date TEXT NOT NULL,
    slip_data_url TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS statements (
    id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    uploaded_at TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    pdf BLOB NOT NULL,
    transactions TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_finance_slips (
    id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    image BLOB NOT NULL,
    extracted_data TEXT NOT NULL,
    project_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'rejected')),
    created_at TEXT NOT NULL,
    reviewed_at TEXT,
    reviewed_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ai_finance_slips_status ON ai_finance_slips(status, created_at);
`);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'true');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'img-src': ["'self'", 'data:', 'blob:'],
      'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
      'connect-src': ["'self'", 'https://fonts.googleapis.com', 'https://fonts.gstatic.com']
    }
  }
}));
app.use(express.json({ limit: '25mb' }));

function signSession(payload) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest('base64url');
}

function createSessionToken() {
  const payload = `${Date.now() + sessionDurationSeconds * 1000}.${crypto.randomBytes(24).toString('base64url')}`;
  return `${payload}.${signSession(payload)}`;
}

function isValidSession(token) {
  if (!token) return false;
  const lastSeparator = token.lastIndexOf('.');
  if (lastSeparator < 0) return false;
  const payload = token.slice(0, lastSeparator);
  const signature = token.slice(lastSeparator + 1);
  const expected = signSession(payload);
  const suppliedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (suppliedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) return false;
  const expiresAt = Number(payload.slice(0, payload.indexOf('.')));
  return Number.isSafeInteger(expiresAt) && expiresAt > Date.now();
}

function requireSession(request, response, next) {
  const cookies = Object.fromEntries(
    (request.headers.cookie || '')
      .split(';')
      .map(value => value.trim().split(/=(.*)/s).slice(0, 2))
      .filter(parts => parts.length === 2)
      .map(([name, value]) => [name, value])
  );
  if (!isValidSession(cookies[sessionCookieName])) {
    response.status(401).json({ error: 'กรุณาเข้าสู่ระบบอีกครั้ง' });
    return;
  }
  next();
}

function passwordMatches(input) {
  const supplied = Buffer.from(String(input || ''));
  const expected = Buffer.from(process.env.ADMIN_PASSWORD);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

app.get('/api/health', (_request, response) => response.json({ status: 'ok' }));
app.get('/api/auth/session', requireSession, (_request, response) => response.json({ authenticated: true }));
app.post('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }), (request, response) => {
  if (!passwordMatches(request.body?.password)) {
    response.status(401).json({ error: 'รหัสผ่านไม่ถูกต้อง' });
    return;
  }
  response.cookie(sessionCookieName, createSessionToken(), {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: sessionDurationSeconds * 1000,
    path: '/'
  });
  response.json({ authenticated: true });
});
app.post('/api/auth/logout', requireSession, (_request, response) => {
  response.clearCookie(sessionCookieName, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/'
  });
  response.status(204).end();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxPdfSize, files: 1 }
});
const statementUploadRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false
});

async function extractPdfText(buffer) {
  const pdf = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
  try {
    if (pdf.numPages > maxPdfPages) throw new Error(`รองรับไฟล์ไม่เกิน ${maxPdfPages} หน้า`);
    const pageTexts = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pageTexts.push(reconstructPdfText(content.items));
    }

    const extractedText = pageTexts.join('\n');
    if (
      extractedText.replace(/\s/g, '').length >= 40 &&
      parseStatementTransactions(extractedText).length > 0
    ) return { text: extractedText, source: 'text' };

    const worker = await createWorker('tha+eng', undefined, {
      cachePath: ocrCacheDirectory
    });
    try {
      const ocrPages = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const context = canvas.getContext('2d');
        await page.render({ canvasContext: context, canvas, viewport }).promise;
        const result = await worker.recognize(canvas.toBuffer('image/png'));
        ocrPages.push(result.data.text);
      }
      return { text: ocrPages.join('\n'), source: 'ocr' };
    } finally {
      await worker.terminate();
    }
  } finally {
    await pdf.cleanup();
  }
}

function readDisbursements() {
  return database.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, amount, reference, date,
           slip_data_url AS slipDataUrl
    FROM disbursements ORDER BY updated_at, id
  `).all();
}

app.put('/api/disbursements/sync', requireSession, (request, response) => {
  const entries = request.body;
  if (!Array.isArray(entries) || entries.length > 1000) {
    response.status(400).json({ error: 'ข้อมูลบิลเบิกจ่ายไม่ถูกต้อง' });
    return;
  }
  const now = new Date().toISOString();
  const upsert = database.prepare(`
    INSERT INTO disbursements (id, project_id, project_name, amount, reference, date, slip_data_url, updated_at)
    VALUES (@id, @projectId, @projectName, @amount, @reference, @date, @slipDataUrl, @updatedAt)
    ON CONFLICT(id) DO UPDATE SET
      project_id = excluded.project_id,
      project_name = excluded.project_name,
      amount = excluded.amount,
      reference = excluded.reference,
      date = excluded.date,
      slip_data_url = excluded.slip_data_url,
      updated_at = excluded.updated_at
    WHERE project_id != excluded.project_id OR project_name != excluded.project_name OR
      amount != excluded.amount OR reference != excluded.reference OR date != excluded.date OR
      slip_data_url != excluded.slip_data_url
  `);
  const transaction = database.transaction(items => {
    for (const item of items) {
      if (
        !item || typeof item.id !== 'string' || item.id.length > 100 ||
        typeof item.projectId !== 'string' || typeof item.projectName !== 'string' ||
        typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
        !Number.isFinite(Number(item.amount)) || Number(item.amount) <= 0 ||
        typeof item.reference !== 'string' || typeof item.slipDataUrl !== 'string' ||
        item.slipDataUrl.length > maxSlipSize * 1.4 ||
        (item.slipDataUrl && !/^data:image\/(?:jpeg|png|webp);base64,/.test(item.slipDataUrl))
      ) {
        throw new Error('พบข้อมูลบิลเบิกจ่ายที่ไม่ถูกต้อง');
      }
      const slipBytes = item.slipDataUrl ? Buffer.from(item.slipDataUrl.split(',')[1], 'base64').length : 0;
      if (slipBytes > maxSlipSize) throw new Error('ไฟล์สลิปมีขนาดใหญ่เกิน 2 MB');
      upsert.run({
        id: item.id,
        projectId: item.projectId.slice(0, 100),
        projectName: item.projectName.slice(0, 240),
        amount: Number(item.amount),
        reference: item.reference.slice(0, 240),
        date: item.date,
        slipDataUrl: item.slipDataUrl,
        updatedAt: now
      });
    }
  });
  try {
    transaction(entries);
    response.json(readDisbursements());
  } catch (error) {
    response.status(400).json({ error: error instanceof Error ? error.message : 'บันทึกบิลเบิกจ่ายไม่สำเร็จ' });
  }
});

const slipUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});
const slipUploadRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

function readAiFinanceSlips() {
  return database.prepare(`
    SELECT id, filename, mime_type AS mimeType, file_size AS fileSize,
           extracted_data AS extractedData, project_id AS projectId,
           status, created_at AS createdAt, reviewed_at AS reviewedAt
    FROM ai_finance_slips ORDER BY created_at DESC
  `).all().map(row => ({ ...row, extractedData: JSON.parse(row.extractedData) }));
}

app.get('/api/ai-finance/slips', requireSession, (_request, response) => {
  response.json(readAiFinanceSlips());
});

app.post('/api/ai-finance/slips', requireSession, slipUploadRateLimit, slipUpload.single('slip'), async (request, response, next) => {
  try {
    const file = request.file;
    if (!file) {
      response.status(400).json({ error: 'กรุณาเลือกรูป Slip ก่อน' });
      return;
    }
    const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowedTypes.has(file.mimetype) || !file.buffer.length) {
      response.status(415).json({ error: 'รองรับรูป Slip เฉพาะ JPG, PNG และ WebP' });
      return;
    }

    let projects = [];
    try {
      projects = JSON.parse(String(request.body?.projects || '[]'));
      if (!Array.isArray(projects)) projects = [];
    } catch {
      projects = [];
    }
    const extracted = await extractSlipWithOpenAI(file.buffer, file.mimetype, projects);
    const project = projects.find(item =>
      item && (item.id === extracted.project_hint || item.name?.toLowerCase() === extracted.project_hint?.toLowerCase())
    );
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    database.prepare(`
      INSERT INTO ai_finance_slips
      (id, filename, mime_type, file_size, image, extracted_data, project_id, status, created_at)
      VALUES (@id, @filename, @mimeType, @fileSize, @image, @extractedData, @projectId, 'pending_review', @createdAt)
    `).run({
      id,
      filename: path.basename(file.originalname).slice(0, 180),
      mimeType: file.mimetype,
      fileSize: file.size,
      image: file.buffer,
      extractedData: JSON.stringify(extracted),
      projectId: project?.id || null,
      createdAt
    });
    response.status(201).json({
      id,
      filename: path.basename(file.originalname).slice(0, 180),
      extractedData: extracted,
      projectId: project?.id || null,
      status: 'pending_review',
      createdAt
    });
  } catch (error) {
    if (error && Number.isInteger(error.status)) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    next(error);
  }
});

app.get('/api/ai-finance/slips/:id/image', requireSession, (request, response) => {
  const row = database.prepare('SELECT mime_type, image FROM ai_finance_slips WHERE id = ?').get(request.params.id);
  if (!row) {
    response.status(404).json({ error: 'ไม่พบรูป Slip' });
    return;
  }
  response.set({
    'Content-Type': row.mime_type,
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store'
  });
  response.send(row.image);
});

app.post('/api/ai-finance/slips/:id/review', requireSession, (request, response) => {
  const { action, projectId, category, note, amount, transactionDate, recipient } = request.body || {};
  if (!['approve', 'reject'].includes(action)) {
    response.status(400).json({ error: 'คำสั่งตรวจสอบไม่ถูกต้อง' });
    return;
  }
  const row = database.prepare('SELECT * FROM ai_finance_slips WHERE id = ?').get(request.params.id);
  if (!row) {
    response.status(404).json({ error: 'ไม่พบรายการ Slip' });
    return;
  }
  if (row.status !== 'pending_review') {
    response.status(409).json({ error: 'รายการนี้ผ่านการตรวจสอบไปแล้ว' });
    return;
  }
  const reviewedAt = new Date().toISOString();
  if (action === 'reject') {
    database.prepare(`
      UPDATE ai_finance_slips SET status = 'rejected', reviewed_at = @reviewedAt, reviewed_by = 'admin'
      WHERE id = @id AND status = 'pending_review'
    `).run({ id: row.id, reviewedAt });
    response.json({ id: row.id, status: 'rejected' });
    return;
  }

  const parsed = JSON.parse(row.extracted_data);
  const finalAmount = Number(amount);
  const finalDate = String(transactionDate || '');
  const finalCategory = String(category || '');
  const finalNote = String(note || '').trim();
  if (!Number.isFinite(finalAmount) || finalAmount <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(finalDate) ||
      !['Material', 'Labor', 'Equipment', 'Transportation', 'Subcontractor', 'Utilities', 'Other'].includes(finalCategory) ||
      !finalNote || finalNote.length > 500) {
    response.status(400).json({ error: 'กรุณาตรวจสอบวันที่ จำนวนเงิน Note และหมวดหมู่ให้ถูกต้อง' });
    return;
  }
  const selectedProjectId = typeof projectId === 'string' && projectId.length <= 100 ? projectId : '';
  const projectName = String(request.body?.projectName || '').trim().slice(0, 240);
  if (!selectedProjectId || !projectName) {
    response.status(400).json({ error: 'กรุณาเลือกโครงการก่อนยืนยัน' });
    return;
  }
  const finalExtraction = {
    ...parsed,
    amount: finalAmount,
    transaction_date: finalDate,
    category: finalCategory,
    note: finalNote,
    recipient: String(recipient || '').slice(0, 240)
  };
  const disbursementId = `AI-${row.id}`;
  const slipDataUrl = `data:${row.mime_type};base64,${row.image.toString('base64')}`;
  const approveTransaction = database.transaction(() => {
    const update = database.prepare(`
      UPDATE ai_finance_slips
      SET status = 'approved', project_id = @projectId, extracted_data = @extractedData,
          reviewed_at = @reviewedAt, reviewed_by = 'admin'
      WHERE id = @id AND status = 'pending_review'
    `).run({
      id: row.id,
      projectId: selectedProjectId,
      extractedData: JSON.stringify(finalExtraction),
      reviewedAt
    });
    if (!update.changes) return false;
    database.prepare(`
      INSERT INTO disbursements (id, project_id, project_name, amount, reference, date, slip_data_url, updated_at)
      VALUES (@id, @projectId, @projectName, @amount, @reference, @date, @slipDataUrl, @updatedAt)
    `).run({
      id: disbursementId,
      projectId: selectedProjectId,
      projectName,
      amount: finalAmount,
      reference: finalNote.slice(0, 240),
      date: finalDate,
      slipDataUrl,
      updatedAt: reviewedAt
    });
    return true;
  });
  if (!approveTransaction()) {
    response.status(409).json({ error: 'รายการนี้ถูกตรวจสอบไปแล้ว' });
    return;
  }
  response.json({
    id: row.id, status: 'approved', extractedData: finalExtraction, projectId: selectedProjectId,
    disbursement: {
      id: disbursementId, projectId: selectedProjectId, projectName, amount: finalAmount,
      reference: finalNote.slice(0, 240), date: finalDate, slipDataUrl
    }
  });
});

app.get('/api/statements', requireSession, (_request, response) => {
  const rows = database.prepare(`
    SELECT id, filename, uploaded_at AS uploadedAt, file_size AS fileSize, transactions
    FROM statements ORDER BY uploaded_at DESC
  `).all();
  response.json(rows.map(row => ({ ...row, transactions: JSON.parse(row.transactions) })));
});

app.post('/api/statements', requireSession, statementUploadRateLimit, upload.single('statement'), async (request, response, next) => {
  try {
    const file = request.file;
    if (!file) {
      response.status(400).json({ error: 'เลือกไฟล์ PDF Statement ก่อน' });
      return;
    }
    if (file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      response.status(415).json({ error: 'รองรับเฉพาะไฟล์ PDF ที่ถูกต้อง' });
      return;
    }

    let extracted;
    try {
      extracted = await extractPdfText(file.buffer);
    } catch (error) {
      response.status(422).json({ error: error instanceof Error ? error.message : 'อ่าน PDF ไม่สำเร็จ' });
      return;
    }
    const parsed = parseStatementTransactions(extracted.text);
    const transactions = matchStatementTransactions(parsed, readDisbursements());
    const statement = {
      id: crypto.randomUUID(),
      filename: path.basename(file.originalname).slice(0, 180),
      uploadedAt: new Date().toISOString(),
      fileSize: file.size,
      transactions
    };
    database.prepare(`
      INSERT INTO statements (id, filename, uploaded_at, file_size, pdf, transactions)
      VALUES (@id, @filename, @uploadedAt, @fileSize, @pdf, @transactions)
    `).run({
      ...statement,
      pdf: file.buffer,
      transactions: JSON.stringify(transactions)
    });
    response.status(201).json({ ...statement, extraction: extracted.source });
  } catch (error) {
    next(error);
  }
});

app.get('/api/statements/:id/pdf', requireSession, (request, response) => {
  const statement = database.prepare('SELECT filename, pdf FROM statements WHERE id = ?').get(request.params.id);
  if (!statement) {
    response.status(404).json({ error: 'ไม่พบ Statement' });
    return;
  }
  response.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="statement-${request.params.id}.pdf"`,
    'X-Content-Type-Options': 'nosniff'
  });
  response.send(statement.pdf);
});

app.delete('/api/statements/:id', requireSession, (request, response) => {
  const result = database.prepare('DELETE FROM statements WHERE id = ?').run(request.params.id);
  if (!result.changes) {
    response.status(404).json({ error: 'ไม่พบ Statement' });
    return;
  }
  response.status(204).end();
});

app.use('/api', (_request, response) => response.status(404).json({ error: 'ไม่พบ API ที่ร้องขอ' }));

if (process.env.NODE_ENV === 'production') {
  const buildDirectory = path.join(root, 'dist');
  app.use(express.static(buildDirectory, { index: false, maxAge: '1h' }));
  app.get(/.*/, (_request, response) => response.sendFile(path.join(buildDirectory, 'index.html')));
}

app.use((error, _request, response, _next) => {
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? 'ไฟล์ใหญ่เกิน 15 MB'
      : 'อัปโหลดไฟล์ไม่สำเร็จ';
    response.status(413).json({ error: message });
    return;
  }
  console.error(error);
  response.status(500).json({ error: 'เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่' });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`BuildFlow API listening on port ${port}`));
