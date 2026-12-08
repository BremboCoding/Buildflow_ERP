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

export default function FinancialManagement({ notify, billSyncStatus, billSyncError, onRetryBillSync, projects = [], onApprovedDisbursement }) {
  const fileInput = useRef(null);
  const slipInput = useRef(null);
  const [slipRows, setSlipRows] = useState([]);
  const [isSlipUploading, setIsSlipUploading] = useState(false);
  const [slipError, setSlipError] = useState('');
  const [reviewDrafts, setReviewDrafts] = useState({});
  const [summaryScope, setSummaryScope] = useState('all');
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
  const statementFlow = useMemo(() => {
    const transactions = statements.flatMap(statement => statement.transactions);
    const incoming = transactions.filter(item => item.direction === 'inflow');
    const outgoing = transactions.filter(item => item.direction === 'outflow');
    const inflow = incoming.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const outflow = outgoing.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    return {
      inflow,
      outflow,
      net: inflow - outflow,
      inflowCount: incoming.length,
      outflowCount: outgoing.length,
      unknownCount: transactions.filter(item => item.direction === 'unknown').length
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

  const loadSlipRows = async () => {
    const response = await fetch('/api/ai-finance/slips');
    if (!response.ok) throw new Error(await readError(response));
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('ข้อมูล AI Finance ไม่ถูกต้อง');
    setSlipRows(rows);
    setReviewDrafts(current => {
      const updated = { ...current };
      for (const row of rows) {
        if (!updated[row.id]) updated[row.id] = {
          amount: String(row.extractedData.amount || ''),
          transactionDate: row.extractedData.transaction_date || '',
          category: row.extractedData.category || 'Other',
          note: row.extractedData.note || '',
          recipient: row.extractedData.recipient || '',
          projectId: row.projectId || ''
        };
      }
      return updated;
    });
  };

  useEffect(() => {
    loadSlipRows().catch(loadError => setSlipError(loadError.message || 'โหลด Slip ไม่สำเร็จ'));
  }, []);

  const uploadSlip = async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setSlipError('รองรับ JPG, PNG หรือ WebP ขนาดไม่เกิน 5 MB');
      input.value = '';
      return;
    }
    setIsSlipUploading(true);
    setSlipError('');
    try {
      const body = new FormData();
      body.append('slip', file);
      body.append('projects', JSON.stringify(projects.map(project => ({ id: project.id, name: project.name }))));
      const response = await fetch('/api/ai-finance/slips', { method: 'POST', body });
      if (!response.ok) throw new Error(await readError(response));
      const created = await response.json();
      setSlipRows(current => [created, ...current]);
      setReviewDrafts(current => ({
        ...current,
        [created.id]: {
          amount: String(created.extractedData.amount || ''),
          transactionDate: created.extractedData.transaction_date || '',
          category: created.extractedData.category || 'Other',
          note: created.extractedData.note || '',
          recipient: created.extractedData.recipient || '',
          projectId: created.projectId || ''
        }
      }));
      notify('AI อ่าน Slip แล้ว กรุณาตรวจสอบก่อนยืนยัน');
    } catch (uploadError) {
      setSlipError(uploadError instanceof Error ? uploadError.message : 'AI อ่าน Slip ไม่สำเร็จ');
    } finally {
      input.value = '';
      setIsSlipUploading(false);
    }
  };

  const updateReviewDraft = (id, key, value) => {
    setReviewDrafts(current => ({ ...current, [id]: { ...current[id], [key]: value } }));
  };

  const reviewSlip = async (row, action) => {
    const draft = reviewDrafts[row.id] || {};
    if (action === 'approve' && (!draft.projectId || !draft.amount || !draft.transactionDate || !draft.note?.trim())) {
      setSlipError('กรุณาระบุโครงการ วันที่ จำนวนเงิน และ Note ก่อนยืนยัน');
      return;
    }
    setSlipError('');
    try {
      const response = await fetch(`/api/ai-finance/slips/${encodeURIComponent(row.id)}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...draft, projectName: projects.find(project => project.id === draft.projectId)?.name || '' })
      });
      if (!response.ok) throw new Error(await readError(response));
      const result = await response.json();
      if (action === 'approve' && result.disbursement) onApprovedDisbursement?.(result.disbursement);
      setSlipRows(current => current.map(item => item.id === row.id
        ? { ...item, status: result.status, extractedData: result.extractedData || item.extractedData, projectId: result.projectId ?? item.projectId }
        : item));
      notify(action === 'approve' ? 'ยืนยันรายการ AI Finance แล้ว' : 'ปฏิเสธรายการแล้ว');
    } catch (reviewError) {
      setSlipError(reviewError instanceof Error ? reviewError.message : 'บันทึกผลตรวจสอบไม่สำเร็จ');
    }
  };

  const approvedRows = slipRows.filter(row => row.status === 'approved' &&
    (summaryScope === 'all' || row.projectId === summaryScope));
  const categoryTotals = approvedRows.reduce((acc, row) => {
    const category = row.extractedData.category || 'Other';
    acc[category] = (acc[category] || 0) + Number(row.extractedData.amount || 0);
    return acc;
  }, {});
  const projectTotals = approvedRows.reduce((acc, row) => {
    const project = projects.find(item => item.id === row.projectId);
    const name = project?.name || 'ไม่ระบุโครงการ';
    acc[name] = (acc[name] || 0) + Number(row.extractedData.amount || 0);
    return acc;
  }, {});
  const approvedTotal = approvedRows.reduce((sum, row) => sum + Number(row.extractedData.amount || 0), 0);
  const pendingCount = slipRows.filter(row => row.status === 'pending_review').length;
  const categories = ['Material', 'Labor', 'Equipment', 'Transportation', 'Subcontractor', 'Utilities', 'Other'];
  const projectName = id => projects.find(project => project.id === id)?.name || 'ไม่ระบุโครงการ';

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
      <div><h2>AI Finance – อ่าน Slip และจัดหมวดหมู่</h2><p>อัปโหลดสลิป แล้ว AI จะอ่าน Note เพื่อแนะนำหมวดค่าใช้จ่ายและโครงการ</p></div>
      <button className="btn btn-primary" onClick={() => slipInput.current?.click()} disabled={isSlipUploading}>
        {isSlipUploading ? <LoaderCircle className="spin" size={16}/> : <Upload size={16}/>}
        {isSlipUploading ? 'AI กำลังอ่าน Slip...' : 'Upload Slip'}
      </button>
      <input ref={slipInput} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadSlip}/>
    </div>
    <div className="finance-note"><FileText size={16}/><span>AI อ่านวันที่ จำนวนเงิน ผู้รับเงิน และ Note อัตโนมัติ พร้อมแนะนำ Project และ Category ข้อมูลจะยังไม่ลงบัญชีจนกว่าผู้ใช้จะตรวจสอบและกดยืนยัน</span></div>
    {slipError && <div className="finance-error" role="alert">{slipError}</div>}
    <div className="finance-stats">
      <div><small>Slip ทั้งหมด</small><strong>{slipRows.length}</strong></div>
      <div><small>รอตรวจสอบ</small><strong className="unmatched-value">{pendingCount}</strong></div>
      <div><small>ยืนยันแล้ว</small><strong className="matched-value">{slipRows.filter(row => row.status === 'approved').length}</strong></div>
      <div><small>ยอดที่ยืนยันแล้ว</small><strong>฿{formatMoney(slipRows.filter(row => row.status === 'approved').reduce((sum, row) => sum + Number(row.extractedData.amount || 0), 0))}</strong></div>
    </div>
    <div className="finance-summary-card">
      <div className="finance-summary-heading">
        <div><h3>Financial Summary</h3><p>สรุปจากรายการ Slip ที่ผ่านการยืนยันแล้วเท่านั้น</p></div>
        <select aria-label="เลือกโครงการสำหรับสรุป" value={summaryScope} onChange={event => setSummaryScope(event.target.value)}>
          <option value="all">ทุกโครงการ</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </div>
      <div className="finance-summary-total"><small>ยอดรายจ่ายที่ยืนยันแล้ว</small><strong>฿{formatMoney(approvedTotal)}</strong></div>
      <div className="finance-summary-columns">
        <div><h4>แยกตามหมวดค่าใช้จ่าย</h4>{Object.entries(categoryTotals).length
          ? Object.entries(categoryTotals).sort((a,b) => b[1]-a[1]).map(([name, amount]) => <div className="finance-summary-row" key={name}><span>{name}</span><b>฿{formatMoney(amount)}</b></div>)
          : <p className="finance-muted">ยังไม่มีรายการที่ยืนยัน</p>}</div>
        <div><h4>แยกตามโครงการ</h4>{Object.entries(projectTotals).length
          ? Object.entries(projectTotals).sort((a,b) => b[1]-a[1]).map(([name, amount]) => <div className="finance-summary-row" key={name}><span>{name}</span><b>฿{formatMoney(amount)}</b></div>)
          : <p className="finance-muted">ยังไม่มีรายการที่ยืนยัน</p>}</div>
      </div>
    </div>
    <div className="finance-review-heading"><div><h3>Slip Review Queue</h3><p>แก้ไขข้อมูลที่ AI อ่านผิด แล้วกดยืนยันเพื่อบันทึกรายการ</p></div><span>{pendingCount} รอตรวจสอบ</span></div>
    {slipRows.length === 0 ? <div className="finance-empty"><div className="empty-icon"><Upload size={26}/></div><h3>ยังไม่มี Slip</h3><p>เริ่มต้นด้วยการอัปโหลดสลิปโอนเงิน</p></div>
      : <div className="finance-review-list">{slipRows.map(row => {
        const draft = reviewDrafts[row.id] || {};
        return <article className="finance-review-card" key={row.id}>
          <div className="finance-review-top">
            <img src={`/api/ai-finance/slips/${encodeURIComponent(row.id)}/image`} alt="Slip preview"/>
            <div><strong>{row.filename}</strong><small>{new Date(row.createdAt).toLocaleString('th-TH')}</small><span className={`finance-review-status ${row.status}`}>{row.status === 'pending_review' ? 'รอตรวจสอบ' : row.status === 'approved' ? 'ยืนยันแล้ว' : 'ปฏิเสธ'}</span></div>
            <div className="finance-confidence">AI Confidence<br/><b>{Math.round((row.extractedData.confidence || 0) * 100)}%</b></div>
          </div>
          <div className="finance-ai-note"><small>AI อ่าน Note ได้ว่า</small><strong>{row.extractedData.note || 'ไม่พบ Note ในสลิป'}</strong><p>{row.extractedData.summary || ''}</p></div>
          {row.status === 'pending_review' ? <>
            <div className="finance-review-fields">
              <label>โครงการ<select value={draft.projectId || ''} onChange={event => updateReviewDraft(row.id,'projectId',event.target.value)}><option value="">เลือกโครงการ</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
              <label>วันที่<input type="date" value={draft.transactionDate || ''} onChange={event => updateReviewDraft(row.id,'transactionDate',event.target.value)}/></label>
              <label>จำนวนเงิน (บาท)<input type="number" min="0.01" step="0.01" value={draft.amount ?? ''} onChange={event => updateReviewDraft(row.id,'amount',event.target.value)}/></label>
              <label>ผู้รับเงิน<input value={draft.recipient || ''} onChange={event => updateReviewDraft(row.id,'recipient',event.target.value)}/></label>
              <label>หมวดค่าใช้จ่าย<select value={draft.category || 'Other'} onChange={event => updateReviewDraft(row.id,'category',event.target.value)}>{categories.map(category => <option key={category}>{category}</option>)}</select></label>
              <label className="finance-review-note-field">Note / รายละเอียด<input value={draft.note || ''} onChange={event => updateReviewDraft(row.id,'note',event.target.value)}/></label>
            </div>
            <div className="finance-review-actions"><button className="btn btn-light" onClick={() => reviewSlip(row,'reject')}>ปฏิเสธรายการ</button><button className="btn btn-primary" onClick={() => reviewSlip(row,'approve')}>ตรวจสอบแล้ว ยืนยันบันทึก</button></div>
          </> : <div className="finance-approved-details"><span>{projectName(row.projectId)}</span><b>฿{formatMoney(row.extractedData.amount)}</b><span>{row.extractedData.category}</span><span>{row.extractedData.note}</span></div>}
        </article>;
      })}</div>}
    <div className="finance-section-divider"></div>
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
    <div className="finance-stats">
      <div><small>เงินรับเข้า</small><strong className="matched-value">฿{formatMoney(statementFlow.inflow)}</strong><small>{statementFlow.inflowCount} รายการ</small></div>
      <div><small>เงินโอนออก / จ่ายออก</small><strong className="unmatched-value">฿{formatMoney(statementFlow.outflow)}</strong><small>{statementFlow.outflowCount} รายการ</small></div>
      <div><small>Net Cash Flow</small><strong className={statementFlow.net >= 0 ? 'matched-value' : 'unmatched-value'}>{statementFlow.net < 0 ? '-' : ''}฿{formatMoney(Math.abs(statementFlow.net))}</strong><small>รับเข้า - จ่ายออก</small></div>
      <div><small>ไม่ทราบประเภทรายการ</small><strong>{statementFlow.unknownCount}</strong><small>ต้องตรวจสอบ</small></div>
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
