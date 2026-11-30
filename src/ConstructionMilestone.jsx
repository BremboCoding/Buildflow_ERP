import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, CheckCircle2, Clock3, Flag, Plus, Trash2 } from 'lucide-react';

const STORAGE_KEY = 'buildflow_construction_milestones';
const MILESTONE_TEMPLATES = [
  'เตรียมพื้นที่และงานฐานราก',
  'งานโครงสร้าง',
  'งานหลังคาและผนังภายนอก',
  'งานระบบไฟฟ้าและประปา',
  'งานตกแต่งภายใน',
  'ตรวจรับและส่งมอบ'
];

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function readMilestoneStorage() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (!saved) return { data: {}, error: '', dirty: false };
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('ข้อมูล Milestone ไม่อยู่ในรูปแบบที่รองรับ');
    }
    const validData = Object.values(parsed).every(items => Array.isArray(items) && items.every(item =>
      item && typeof item === 'object' && typeof item.id === 'string' && typeof item.title === 'string' &&
      ['plannedStart', 'plannedEnd', 'actualStart', 'actualEnd'].every(field =>
        item[field] === '' || isValidDate(item[field])
      )
    ));
    if (!validData) throw new Error('ข้อมูล Milestone ไม่อยู่ในรูปแบบที่รองรับ');
    return { data: parsed, error: '', dirty: false };
  } catch (error) {
    return {
      data: {},
      error: error instanceof Error ? error.message : 'อ่านข้อมูล Milestone ไม่สำเร็จ',
      dirty: false
    };
  }
}

function formatMoney(value) {
  return new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 }).format(Number(value) || 0);
}

function formatDate(value) {
  if (!isValidDate(value)) return 'ยังไม่ระบุ';
  return new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(`${value}T00:00:00Z`));
}

function addDays(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function createDefaultMilestones(startDate, completionDate) {
  const start = new Date(`${startDate}T00:00:00Z`);
  const completion = new Date(`${completionDate}T00:00:00Z`);
  const totalDays = Math.max(1, Math.round((completion - start) / 86_400_000));
  return MILESTONE_TEMPLATES.map((title, index) => {
    const plannedStart = addDays(startDate, Math.floor(totalDays * index / MILESTONE_TEMPLATES.length));
    const plannedEnd = index === MILESTONE_TEMPLATES.length - 1
      ? completionDate
      : addDays(startDate, Math.max(0, Math.floor(totalDays * (index + 1) / MILESTONE_TEMPLATES.length) - 1));
    return {
      id: `${Date.now()}-${index}`,
      title,
      plannedStart,
      plannedEnd,
      actualStart: '',
      actualEnd: ''
    };
  });
}

function getMilestoneState(milestone, today) {
  if (isValidDate(milestone.actualEnd)) {
    return isValidDate(milestone.plannedEnd) && milestone.actualEnd > milestone.plannedEnd
      ? { label: 'เสร็จล่าช้า', className: 'late' }
      : { label: 'เสร็จแล้ว', className: 'done' };
  }
  if (isValidDate(milestone.plannedEnd) && milestone.plannedEnd < today) {
    return { label: 'ล่าช้า', className: 'late' };
  }
  if (isValidDate(milestone.actualStart)) return { label: 'กำลังดำเนินการ', className: 'working' };
  return { label: 'ตามแผน', className: 'planned' };
}

function getDaysLate(milestone, today) {
  const endDate = isValidDate(milestone.actualEnd) ? milestone.actualEnd : today;
  return Math.max(0, Math.floor(
    (new Date(`${endDate}T00:00:00Z`) - new Date(`${milestone.plannedEnd}T00:00:00Z`)) / 86_400_000
  ));
}

function getTimeline(milestones, project) {
  const dates = milestones.flatMap(item => [
    item.plannedStart, item.plannedEnd, item.actualStart, item.actualEnd
  ]).filter(isValidDate);
  if (isValidDate(project.startDate)) dates.push(project.startDate);
  if (isValidDate(project.expectedCompletionDate)) dates.push(project.expectedCompletionDate);
  if (!dates.length) return null;

  const earliest = new Date(`${dates.sort()[0]}T00:00:00Z`);
  const latest = new Date(`${dates[dates.length - 1]}T00:00:00Z`);
  const start = new Date(Date.UTC(earliest.getUTCFullYear(), earliest.getUTCMonth(), 1));
  const end = new Date(Date.UTC(latest.getUTCFullYear(), latest.getUTCMonth() + 1, 0));
  const months = [];
  for (let cursor = new Date(start); cursor <= end; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
    months.push(new Intl.DateTimeFormat('th-TH', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(cursor));
  }
  return { start, end, months, totalDays: Math.max(1, (end - start) / 86_400_000 + 1) };
}

function getBarStyle(startDate, endDate, timeline) {
  if (!isValidDate(startDate) || !isValidDate(endDate) || !timeline) return null;
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const left = Math.max(0, (start - timeline.start) / 86_400_000);
  const right = Math.min(timeline.totalDays, (end - timeline.start) / 86_400_000 + 1);
  if (right <= left) return null;
  return { left: `${left / timeline.totalDays * 100}%`, width: `${(right - left) / timeline.totalDays * 100}%` };
}

export default function ConstructionMilestone({ projects, onEditProject }) {
  const [storage, setStorage] = useState(readMilestoneStorage);
  const [selectedProjectId, setSelectedProjectId] = useState(projects[0]?.id || '');
  const today = new Date().toISOString().slice(0, 10);
  const project = projects.find(item => item.id === selectedProjectId) || projects[0];
  const milestones = project && Array.isArray(storage.data[project.id]) ? storage.data[project.id] : [];

  useEffect(() => {
    if (!projects.some(item => item.id === selectedProjectId) && projects[0]) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  useEffect(() => {
    if (!storage.dirty) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(storage.data));
      setStorage(current => current.error ? { ...current, error: '' } : current);
    } catch (error) {
      setStorage(current => ({
        ...current,
        error: error instanceof Error ? `บันทึกข้อมูล Milestone ไม่สำเร็จ: ${error.message}` : 'บันทึกข้อมูล Milestone ไม่สำเร็จ'
      }));
    }
  }, [storage.data, storage.dirty]);

  const timeline = useMemo(
    () => project ? getTimeline(milestones, project) : null,
    [milestones, project]
  );
  const overdueMilestones = milestones.filter(item => {
    const state = getMilestoneState(item, today);
    return state.className === 'late';
  });
  const updateMilestone = (id, field, value) => {
    setStorage(current => ({
      ...current,
      dirty: true,
      data: {
        ...current.data,
        [project.id]: milestones.map(item => item.id === id ? { ...item, [field]: value } : item)
      }
    }));
  };
  const createMilestones = () => {
    if (!project || !isValidDate(project.startDate) || !isValidDate(project.expectedCompletionDate) ||
      project.expectedCompletionDate < project.startDate) return;
    setStorage(current => ({
      ...current,
      dirty: true,
      data: { ...current.data, [project.id]: createDefaultMilestones(project.startDate, project.expectedCompletionDate) }
    }));
  };
  const addMilestone = () => {
    if (!project) return;
    const nextMilestone = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      title: 'Milestone ใหม่',
      plannedStart: '',
      plannedEnd: '',
      actualStart: '',
      actualEnd: ''
    };
    setStorage(current => ({
      ...current,
      dirty: true,
      data: { ...current.data, [project.id]: [...milestones, nextMilestone] }
    }));
  };
  const deleteMilestone = id => {
    setStorage(current => ({
      ...current,
      dirty: true,
      data: { ...current.data, [project.id]: milestones.filter(item => item.id !== id) }
    }));
  };

  return <section className="milestone-dashboard">
    <div className="milestone-toolbar">
      <div>
        <h2>Construction Milestone</h2>
        <p>ติดตามภาพรวม แผนงาน และความคืบหน้าจริงของแต่ละโครงการ</p>
      </div>
      {projects.length > 0 && <label className="milestone-project-select">
        <span>โครงการ</span>
        <select value={project?.id || ''} onChange={event => setSelectedProjectId(event.target.value)}>
          {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
    </div>

    {storage.error && <div className="milestone-storage-error" role="alert"><AlertTriangle size={16}/>{storage.error}</div>}

    {!project ? <div className="milestone-empty panel">
      <div className="milestone-empty-icon"><CalendarDays size={25}/></div>
      <h3>ยังไม่มีโครงการสำหรับติดตาม</h3>
      <p>สร้างโครงการและกำหนดวันเริ่มกับวันคาดว่าจะเสร็จ เพื่อเริ่มวางแผน Milestone</p>
    </div> : <>
      <section className="milestone-summary panel">
        <div className="milestone-section-heading">
          <div><span className="milestone-index">01</span><div><h3>Project Summary</h3><p>{project.name} · {project.id}</p></div></div>
          <button type="button" className="btn btn-light" onClick={() => onEditProject(project)}>แก้ไขข้อมูลโครงการ</button>
        </div>
        <div className="milestone-summary-grid">
          <article className="milestone-summary-card">
            <span>Overall Progress</span><strong>{Math.min(100, Math.max(0, Number(project.progress) || 0))}%</strong>
            <div className="milestone-progress-track"><i style={{ width: `${Math.min(100, Math.max(0, Number(project.progress) || 0))}%` }}/></div>
          </article>
          <article className="milestone-summary-card">
            <span>Budget</span><strong>฿{formatMoney(project.budgetAmount ?? project.contractAmount ?? project.value)}</strong>
            <small>เบิกจ่ายแล้ว ฿{formatMoney(project.disbursedAmount)}</small>
          </article>
          <article className="milestone-summary-card">
            <span>Start Date</span><strong className="milestone-date">{formatDate(project.startDate)}</strong>
            <small>วันเริ่มโครงการ</small>
          </article>
          <article className="milestone-summary-card">
            <span>Expected Completion</span><strong className="milestone-date">{formatDate(project.expectedCompletionDate)}</strong>
            <small>วันคาดว่าจะแล้วเสร็จ</small>
          </article>
        </div>
      </section>

      <section className="milestone-tracking panel">
        <div className="milestone-section-heading">
          <div><span className="milestone-index">02</span><div><h3>Milestone Tracking</h3><p>เปรียบเทียบวันที่ตามแผนกับวันที่ดำเนินงานจริง</p></div></div>
          {milestones.length > 0 && <button type="button" className="btn btn-light" onClick={addMilestone}><Plus size={15}/> เพิ่ม Milestone</button>}
        </div>
        {milestones.length === 0 ? <div className="milestone-setup">
          <div className="milestone-empty-icon"><Flag size={23}/></div>
          <h4>ยังไม่มี Milestone ของโครงการนี้</h4>
          {isValidDate(project.startDate) && isValidDate(project.expectedCompletionDate) && project.expectedCompletionDate >= project.startDate
            ? <><p>สร้างแผนเริ่มต้น 6 ช่วงงาน แล้วแก้ไขวันที่และชื่อให้ตรงกับโครงการได้</p><button type="button" className="btn btn-primary" onClick={createMilestones}><Plus size={15}/> สร้าง Milestone เริ่มต้น</button></>
            : <><p>กรอกวันเริ่มและวันคาดว่าจะเสร็จในข้อมูลโครงการก่อนสร้างแผน</p><button type="button" className="btn btn-light" onClick={() => onEditProject(project)}>กำหนดวันที่โครงการ</button></>}
        </div> : <div className="milestone-table-scroll">
          <table className="milestone-table">
            <thead><tr>
              <th>Milestone</th><th>Plan Start</th><th>Plan End</th><th>Actual Start</th><th>Actual End</th><th>สถานะ</th><th aria-label="จัดการ"/>
            </tr></thead>
            <tbody>{milestones.map(item => {
              const status = getMilestoneState(item, today);
              return <tr key={item.id}>
                <td><input className="milestone-title-input" aria-label="ชื่อ Milestone" value={item.title || ''} onChange={event => updateMilestone(item.id, 'title', event.target.value)}/></td>
                <td><input aria-label={`วันเริ่มแผน ${item.title}`} type="date" value={isValidDate(item.plannedStart) ? item.plannedStart : ''} onChange={event => updateMilestone(item.id, 'plannedStart', event.target.value)}/></td>
                <td><input aria-label={`วันสิ้นสุดแผน ${item.title}`} type="date" value={isValidDate(item.plannedEnd) ? item.plannedEnd : ''} onChange={event => updateMilestone(item.id, 'plannedEnd', event.target.value)}/></td>
                <td><input aria-label={`วันเริ่มจริง ${item.title}`} type="date" value={isValidDate(item.actualStart) ? item.actualStart : ''} onChange={event => updateMilestone(item.id, 'actualStart', event.target.value)}/></td>
                <td><input aria-label={`วันสิ้นสุดจริง ${item.title}`} type="date" value={isValidDate(item.actualEnd) ? item.actualEnd : ''} onChange={event => updateMilestone(item.id, 'actualEnd', event.target.value)}/></td>
                <td><span className={`milestone-status ${status.className}`}>
                  {status.className === 'late' && <AlertTriangle size={12}/>}
                  {status.className === 'done' && <CheckCircle2 size={12}/>}
                  {status.className === 'working' && <Clock3 size={12}/>}
                  {status.label}
                </span></td>
                <td><button type="button" className="milestone-delete" aria-label={`ลบ ${item.title}`} onClick={() => deleteMilestone(item.id)}><Trash2 size={14}/></button></td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
      </section>

      <section className="milestone-gantt panel">
        <div className="milestone-section-heading">
          <div><span className="milestone-index">03</span><div><h3>Gantt Chart</h3><p>Timeline แผนงานเทียบกับงานจริง และรายการที่ล่าช้า</p></div></div>
          {milestones.length > 0 && <div className="gantt-legend"><span><i className="gantt-plan-key"/> Plan</span><span><i className="gantt-actual-key"/> Actual</span><span><i className="gantt-late-key"/> ล่าช้า</span></div>}
        </div>
        {milestones.length > 0 && timeline ? <>
          <div className="gantt-chart">
            <div className="gantt-month-labels"><div>รายการงาน</div><div className="gantt-months" style={{ '--month-count': timeline.months.length }}>{timeline.months.map((month, index) => <span key={`${month}-${index}`}>{month}</span>)}</div></div>
            {milestones.map(item => {
              const plan = getBarStyle(item.plannedStart, item.plannedEnd, timeline);
              const actual = getBarStyle(item.actualStart, item.actualEnd || today, timeline);
              const state = getMilestoneState(item, today);
              return <div className="gantt-row" key={`gantt-${item.id}`}>
                <div className="gantt-task-name">{item.title || 'Milestone ใหม่'}</div>
                <div className="gantt-track" style={{ '--month-count': timeline.months.length }}>
                  {timeline.months.slice(1).map((month, index) => <i className="gantt-month-gridline" key={`${month}-${index}`}/>)}
                  {plan && <div className={`gantt-bar plan ${state.className === 'late' ? 'late' : ''}`} style={plan} title={`Plan: ${formatDate(item.plannedStart)} – ${formatDate(item.plannedEnd)}`}/>}
                  {actual && <div className="gantt-bar actual" style={actual} title={`Actual: ${formatDate(item.actualStart)} – ${formatDate(item.actualEnd || today)}`}/>}
                  {today >= project.startDate && today <= project.expectedCompletionDate && timeline.totalDays > 0 &&
                    <i className="gantt-today" style={{ left: `${Math.max(0, (new Date(`${today}T00:00:00Z`) - timeline.start) / 86_400_000 / timeline.totalDays * 100)}%` }}/>}
                </div>
              </div>;
            })}
          </div>
          <div className={`milestone-overdue ${overdueMilestones.length ? 'has-overdue' : ''}`}>
            <div className="overdue-heading"><AlertTriangle size={16}/><strong>งานล่าช้า</strong><span>{overdueMilestones.length} รายการ</span></div>
            {overdueMilestones.length ? <ul>{overdueMilestones.map(item => <li key={`late-${item.id}`}>
              <span>{item.title || 'Milestone ใหม่'}</span><b>ล่าช้า {getDaysLate(item, today)} วัน</b>
            </li>)}</ul> : <p>ไม่มีงานที่เกินกำหนดในขณะนี้</p>}
          </div>
        </> : <div className="gantt-no-data">สร้าง Milestone เพื่อแสดง Timeline และติดตามงานที่ล่าช้า</div>}
      </section>
    </>}
  </section>;
}
