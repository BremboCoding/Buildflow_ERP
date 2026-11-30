import { useState } from 'react';
import { House, LockKeyhole } from 'lucide-react';

export default function LoginScreen({ onLogin, connectionError }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async event => {
    event.preventDefault();
    setError('');
    setIsSubmitting(true);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      if (!response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('ไม่พบ Backend API กรุณาตั้งค่า .env และเริ่มระบบด้วย npm run dev');
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'เข้าสู่ระบบไม่สำเร็จ');
      onLogin();
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setIsSubmitting(false);
    }
  };

  return <main className="login-page">
    <form className="login-card" onSubmit={submit}>
      <div className="brand-mark"><House size={22} strokeWidth={2.5}/></div>
      <h1>BuildFlow ERP</h1>
      <p>เข้าสู่ระบบเพื่อจัดการข้อมูลทางการเงิน</p>
      <label>รหัสผ่านผู้ดูแลระบบ<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)}/></label>
      {(error || connectionError) && <div className="finance-error" role="alert">{error || connectionError}</div>}
      <button className="btn btn-primary" disabled={isSubmitting}><LockKeyhole size={15}/>{isSubmitting ? 'กำลังเข้าสู่ระบบ...' : 'เข้าสู่ระบบ'}</button>
    </form>
  </main>;
}
