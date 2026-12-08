const thaiDigits = '๐๑๒๓๔๕๖๗๘๙';
const westernDigits = '0123456789';

export function normalizeDigits(value) {
  return value.replace(/[๐-๙]/g, digit => westernDigits[thaiDigits.indexOf(digit)]);
}

function parseStatementDate(day, month, year) {
  let numericYear = Number(year);
  if (numericYear < 100) numericYear += numericYear >= 70 ? 1900 : 2000;
  if (numericYear >= 2400) numericYear -= 543;
  const date = new Date(Date.UTC(numericYear, Number(month) - 1, Number(day)));
  if (
    date.getUTCFullYear() !== numericYear ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  ) return null;
  return date.toISOString().slice(0, 10);
}

function getAmounts(line) {
  const matches = [...line.matchAll(/(?<![\d/])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})(?!\d)/g)];
  return matches
    .map(match => Number(match[0].replaceAll(',', '')))
    .filter(amount => Number.isFinite(amount) && amount > 0);
}

export function parseStatementTransactions(text) {
  const normalizedText = normalizeDigits(text);
  const transactions = [];
  const seen = new Set();
  const datePattern = /(?:^|\s)(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?=\s|$)/;
  // Check incoming first because “รับโอนเงิน” also contains the generic “โอนเงิน” wording.
  const incomingPattern = /รับโอน|โอนเข้า|ฝากเงิน|ฝาก|เงินเข้า|credit|deposit|transfer\s*in/i;
  const outgoingPattern = /โอนไป|โอนเงิน|โอนออก|ถอนเงิน|ถอน|ชำระเงิน|ชำระ|จ่าย|เงินออก|ตัดบัญชี|ค่าธรรมเนียม|debit|withdraw|transfer\s*out|payment|fee/i;

  for (const rawLine of normalizedText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const dateMatch = datePattern.exec(line);
    if (!dateMatch) continue;

    const date = parseStatementDate(dateMatch[1], dateMatch[2], dateMatch[3]);
    const dateIndex = dateMatch.index + dateMatch[0].indexOf(dateMatch[1]);
    const detail = `${line.slice(0, dateIndex)} ${line.slice(dateIndex + dateMatch[0].trim().length)}`.trim();
    const amounts = getAmounts(detail);
    if (!date || amounts.length === 0) continue;

    const amount = amounts[0];
    const direction = incomingPattern.test(detail)
      ? 'inflow'
      : outgoingPattern.test(detail)
        ? 'outflow'
        : 'unknown';
    const key = `${date}:${amount}:${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transactions.push({
      id: `tx-${transactions.length + 1}`,
      date,
      amount,
      description: detail.slice(0, 240),
      direction,
      match: null
    });
  }
  return transactions;
}

function utcDay(value) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : Math.floor(date.getTime() / 86_400_000);
}

export function matchStatementTransactions(transactions, disbursements) {
  const eligible = disbursements.filter(item =>
    item && item.slipDataUrl && Number(item.amount) > 0 && utcDay(item.date) !== null
  );
  const claimed = new Set();

  return transactions.map(transaction => {
    if (transaction.direction !== 'outflow') return { ...transaction, match: null };
    const transactionDay = utcDay(transaction.date);
    if (transactionDay === null) return { ...transaction, match: null };

    const candidates = eligible.filter(item =>
      !claimed.has(item.id) &&
      Number(item.amount) === Number(transaction.amount) &&
      Math.abs(utcDay(item.date) - transactionDay) <= 1
    );
    if (candidates.length !== 1) {
      return {
        ...transaction,
        match: candidates.length > 1
          ? { status: 'ambiguous', candidates: candidates.map(item => item.id) }
          : null
      };
    }

    claimed.add(candidates[0].id);
    return {
      ...transaction,
      match: { status: 'matched', disbursementId: candidates[0].id }
    };
  });
}
