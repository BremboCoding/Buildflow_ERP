import assert from 'node:assert/strict';
import test from 'node:test';
import { reconstructPdfText } from './pdf-text.js';
import { matchStatementTransactions, parseStatementTransactions } from './statement-parser.js';

test('reconstructs PDF rows in visual column order before parsing amounts', () => {
  const text = reconstructPdfText([
    { str: '30,000.00', transform: [1, 0, 0, 1, 520, 100] },
    { str: 'โอนออก', transform: [1, 0, 0, 1, 120, 100] },
    { str: '1,250.00', transform: [1, 0, 0, 1, 380, 100] },
    { str: '25/11/2569', transform: [1, 0, 0, 1, 20, 101] },
    { str: 'บริษัททดสอบ', transform: [1, 0, 0, 1, 180, 99] }
  ]);
  const [transaction] = parseStatementTransactions(text);

  assert.equal(transaction.date, '2026-11-25');
  assert.equal(transaction.amount, 1250);
  assert.equal(transaction.direction, 'outflow');
});

test('parses Thai Buddhist dates and classifies outgoing and incoming transactions', () => {
  const rows = parseStatementTransactions(
    '25/11/2569 โอนออก บริษัททดสอบ 1,250.00 30,000.00\n26/11/2569 รับโอน 500.00 30,500.00'
  );

  assert.deepEqual(rows.map(row => [row.date, row.amount, row.direction]), [
    ['2026-11-25', 1250, 'outflow'],
    ['2026-11-26', 500, 'inflow']
  ]);
});

test('matches only a unique outgoing transaction with an attached slip within one day', () => {
  const [outgoing, incoming] = parseStatementTransactions(
    '25/11/2569 TRANSFER OUT 1250.00 30000.00\n26/11/2569 DEPOSIT 500.00 30500.00'
  );
  const bills = [
    { id: 'BILL-1', amount: 1250, date: '2026-11-26', slipDataUrl: 'attached' },
    { id: 'BILL-2', amount: 500, date: '2026-11-26', slipDataUrl: 'attached' }
  ];

  const matches = matchStatementTransactions([outgoing, incoming], bills);
  assert.deepEqual(matches[0].match, { status: 'matched', disbursementId: 'BILL-1' });
  assert.equal(matches[1].match, null);
});

test('does not auto-match ambiguous amounts or bills without slips', () => {
  const [row] = parseStatementTransactions('25/11/2569 TRANSFER OUT 1250.00 30000.00');
  const ambiguous = matchStatementTransactions([row], [
    { id: 'A', amount: 1250, date: '2026-11-25', slipDataUrl: 'attached' },
    { id: 'B', amount: 1250, date: '2026-11-26', slipDataUrl: 'attached' }
  ]);
  const noSlip = matchStatementTransactions([row], [
    { id: 'A', amount: 1250, date: '2026-11-25', slipDataUrl: '' }
  ]);

  assert.equal(ambiguous[0].match.status, 'ambiguous');
  assert.equal(noSlip[0].match, null);
});

test('classifies KBank incoming transfers as inflow', () => {
  const rows = parseStatementTransactions(
    '04-10-26 10:50 รับโอนเงิน 989,216.90 1,001,297.96 K BIZ จาก X5976 บริษัท ตัวอย่าง'
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].direction, 'inflow');
  assert.equal(rows[0].amount, 989216.90);
  assert.equal(rows[0].date, '2026-10-04');
});

test('classifies KBank transfer-to and payment rows as outflow', () => {
  const rows = parseStatementTransactions([
    '04-10-26 12:43 โอนเงิน 50,000.00 951,297.96 K BIZ โอนไป BBL',
    '11-10-26 15:43 ชำระเงิน 3,500.00 819,335.96 K BIZ กรมสรรพากร'
  ].join('\\n'));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.direction), ['outflow', 'outflow']);
  assert.deepEqual(rows.map(row => row.amount), [50000, 3500]);
});

test('incoming wording takes precedence over generic transfer wording', () => {
  const rows = parseStatementTransactions(
    '03-11-26 11:20 รับโอนเงิน 971,962.62 1,186,431.67 K BIZ'
  );
  assert.equal(rows[0].direction, 'inflow');
});
