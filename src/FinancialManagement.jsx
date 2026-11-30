import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownRight, CheckCircle2, FileText, Link2, LoaderCircle, Trash2, Upload, X } from 'lucide-react';

function formatMoney(value) {
  return new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 }).format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return '-';
  return new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium' }).format(new Date(`${value.slice(0, 10)}T00:00:00`));
}

async function readError(response) {
  if (!response.headers.get('content-type')?.includes('application/json')) {
    return 'ไม่ได้รับคำตอบจาก Backend API กรุณาตั้งค่า .env และเริ่มระบบด้วย npm run dev';
  }
  const body = await response.json().catch(() => ({}));
  return body.error || 'ไม่สามารถเชื่อมต่อระบบการเงินได้';
}

export default function FinancialManagement({ notify, billSyncStatus, billSyncError, onRetryBillSync }) {
  const fileInput = useRef(null);
  const [statements, setStatements] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState('');
  const totals = useMemo(() => {
    const transactions = statements.flatMap(statement => statement.transactions);
    return {
      statements: statements.length,
      transactions: transactions.length,
      matched: transactions.filter(item => item.match?.status === 'matched').length,
      unmatched: transactions.filter(item => item.direction === 'outflow' && !item.match).length
    };
  }, [statements]);

  const loadStatements = async () => {
    setError('');
    const response = await fetch('/api/statements');
    if (!response.ok) throw new Error(await readError(response));
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Backend ไม่ได้ส่งข้อมูล Statement กรุณาเริ่มระบบด้วย npm run dev');
    }
    const records = await response.json();
    if (!Array.isArray(records)) throw new Error('รูปแบบข้อมูล Statement จาก Backend ไม่ถูกต้อง');
    setStatements(records);
  };

  useEffect(() => {
    loadStatements()
      .catch(loadError => setError(loadError instanceof Error ? loadError.message : 'โหลด Statement ไม่สำเร็จ'))
      .finally(() => setIsLoading(false));
  }, []);

  const uploadStatement = async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf || file.size > 15 * 1024 * 1024) {
      setError(!isPdf ? 'รองรับเฉพาะไฟล์ PDF' : 'ไฟล์ต้องมีขนาดไม่เกิน 15 MB');
      input.value = '';
      return;
    }

    setIsUploading(true);
    setError('');
    try {
      const body = new FormData();
      body.append('statement', file);
      const response = await fetch('/api/statements', { method: 'POST', body });
      if (!response.ok) throw new Error(await readError(response));
      const statement = await response.json();
      await loadStatements();
      const matched = statement.transactions.filter(item => item.match?.status === 'matched').length;
      notify(`แยกข้อมูล ${statement.transactions.length} รายการ และจับคู่สลิปได้ ${matched} รายการ`);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'อัปโหลด Statement ไม่สำเร็จ');
    } finally {
      input.value = '';
      setIsUploading(false);
    }
  };

  const deleteStatement = async statement => {
    if (!window.confirm(`ลบ Statement "${statement.filename}" และผลการจับคู่หรือไม่?`)) return;
    setError('');
    try {
      const response = await fetch(`/api/statements/${encodeURIComponent(statement.id)}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await readError(response));
      setStatements(current => current.filter(item => item.id !== statement.id));
      notify('ลบ Statement แล้ว');
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'ลบ Statement ไม่สำเร็จ');
    }
  };

  return <section className="panel finance-panel">
    <div className="finance-heading">
      <div><h2>กระทบยอดธนาคาร</h2><p>อัปโหลด PDF เพื่อแยกรายการและจับคู่กับบิลเบิกจ่ายที่มีสลิป</p></div>
      <button className="btn btn-primary" onClick={() => fileInput.current?.click()} disabled={isUploading}>
        {isUploading ? <LoaderCircle className="spin" size={16}/> : <Upload size={16}/>}
        {isUploading ? 'กำลังแยกข้อมูล...' : 'อัปโหลด Statement'}
      </button>
      <input ref={fileInput} className="visually-hidden" type="file" accept="application/pdf,.pdf" onChange={uploadStatement}/>
    </div>
    <div className="finance-note"><FileText size={16}/><span>รองรับ PDF ไม่เกิน 15 MB และ 20 หน้า ทั้ง PDF ที่มีข้อความและไฟล์สแกน (OCR ภาษาไทย/อังกฤษ)</span></div>
    {billSyncStatus !== 'ready' && <div className={billSyncStatus === 'error' ? 'finance-error' : 'finance-sync-state'} role={billSyncStatus === 'error' ? 'alert' : 'status'}>
      <span>{billSyncStatus === 'error' ? `ซิงก์บิลเบิกจ่ายไม่สำเร็จ: ${billSyncError}` : 'กำลังซิงก์บิลและสลิปก่อนจับคู่...'}</span>
      {billSyncStatus === 'error' && <button className="text-link" onClick={onRetryBillSync}>ลองอีกครั้ง</button>}
    </div>}
    {error && <div className="finance-error" role="alert">{error}</div>}
    <div className="finance-stats">
      <div><small>ไฟล์ Statement</small><strong>{totals.statements}</strong></div>
      <div><small>รายการที่แยกได้</small><strong>{totals.transactions}</strong></div>
      <div><small>จับคู่สลิปแล้ว</small><strong className="matched-value">{totals.matched}</strong></div>
      <div><small>รายการจ่ายที่ยังไม่จับคู่</small><strong className="unmatched-value">{totals.unmatched}</strong></div>
    </div>
    {isLoading ? <div className="finance-loading"><LoaderCircle className="spin" size={20}/> กำลังโหลดข้อมูล...</div>
      : statements.length === 0 ? <div className="finance-empty"><div className="empty-icon"><FileText size={26}/></div><h3>ยังไม่มี Statement</h3><p>เพิ่ม PDF Statement เพื่อเริ่มแยกรายการและกระทบยอดกับสลิป</p></div>
        : <div className="statement-list">{statements.map(statement => {
          const matches = statement.transactions.filter(item => item.match?.status === 'matched').length;
          return <article className="statement-card" key={statement.id}>
            <div className="statement-card-head">
              <div className="statement-file-icon"><FileText size={18}/></div>
              <div className="statement-meta"><strong>{statement.filename}</strong><small>อัปโหลด {new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(statement.uploadedAt))} · {formatMoney(statement.fileSize / 1024)} KB</small></div>
              <span className="statement-match-count"><CheckCircle2 size={14}/>{matches}/{statement.transactions.length} จับคู่</span>
              <a className="table-action" href={`/api/statements/${encodeURIComponent(statement.id)}/pdf`} download aria-label="ดาวน์โหลด Statement"><ArrowDownRight size={15}/></a>
              <button className="table-action delete" onClick={() => deleteStatement(statement)} aria-label="ลบ Statement"><Trash2 size={14}/></button>
            </div>
            {statement.transactions.length === 0
              ? <div className="no-results">ไม่พบรายการที่แยกได้ โปรดตรวจสอบไฟล์ PDF หรือลองส่งไฟล์จากธนาคารอีกครั้ง</div>
              : <div className="table-scroll"><table className="project-table finance-table"><thead><tr><th>วันที่</th><th>รายละเอียด</th><th>ประเภท</th><th>จำนวนเงิน</th><th>ผลการจับคู่</th></tr></thead><tbody>
                {statement.transactions.map(transaction => {
                  const match = transaction.match;
                  return <tr key={transaction.id}>
                    <td>{formatDate(transaction.date)}</td><td className="finance-description">{transaction.description || '-'}</td>
                    <td><span className={`finance-direction ${transaction.direction}`}>{transaction.direction === 'outflow' ? 'จ่ายออก' : transaction.direction === 'inflow' ? 'รับเข้า' : 'ไม่ทราบ'}</span></td>
                    <td className="money">฿{formatMoney(transaction.amount)}</td>
                    <td>{match?.status === 'matched'
                      ? <span className="match-status matched"><Link2 size={13}/> {match.disbursementId}</span>
                      : match?.status === 'ambiguous'
                        ? <span className="match-status ambiguous">พบสลิปที่ยอดตรงกันหลายรายการ</span>
                        : transaction.direction === 'outflow'
                          ? <span className="match-status unmatched">ไม่พบสลิปที่ยอด/วันที่ตรงกัน</span>
                          : <span className="match-status pending">ไม่ได้จับคู่อัตโนมัติ</span>}</td>
                  </tr>;
                })}
              </tbody></table></div>}
          </article>;
        })}</div>}
    <div className="finance-footnote"><X size={14}/> ระบบจับคู่อัตโนมัติเฉพาะรายการจ่ายออกที่มียอดตรงกันและวันที่คลาดเคลื่อนไม่เกิน 1 วัน โดยต้องมีสลิปแนบในบิลเบิกจ่าย</div>
  </section>;
}
