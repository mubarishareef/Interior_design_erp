import { useState } from 'react';
import { useSession } from '../lib/session';
import { Button, ErrorNote, Field, Input } from '../ui/kit';
import { TwoFactorCard } from './settings/TwoFactor';

export function Login() {
  const { login, loginSecond } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // after the password: the code step (the ticket from the server is kept here, in memory only)
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await login(email, password);
      if (r.needs2fa) { setTicket(r.challenge); setPassword(''); }
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket) return;
    setBusy(true); setErr(null);
    try { await loginSecond(ticket, useRecovery ? { recoveryCode: code.trim() } : { code: code.replace(/\s/g, '') }); }
    catch (x: any) { setErr(x.message); setCode(''); } // stay here: a typo should not cost a new password entry (Back is always available)
    finally { setBusy(false); }
  };
  const back = () => { setTicket(null); setCode(''); setUseRecovery(false); setErr(null); };
  return (
    <div className="login-wrap">
      <div className="login-art">
        <div className="row"><div className="brand-mark">B</div><div className="brand-name">Interior Books</div></div>
        <div>
          <div className="display">Every project, every dirham, in order.</div>
          <p className="muted mt-16" style={{ maxWidth: '44ch' }}>Sales, purchases, payroll, vehicles and VAT for both companies — with VAT and non-VAT kept apart, and the books always balanced.</p>
        </div>
        <div className="small muted">Records are kept for five years, as the FTA requires.</div>
      </div>
      <div className="login-form">
        {ticket ? (
          <form onSubmit={submitCode} className="col gap-16">
            <div>
              <h1 className="display" style={{ fontSize: 34, fontFamily: 'var(--serif)', fontWeight: 500 }}>Second step</h1>
              <p className="muted" style={{ margin: '6px 0 0' }}>
                {useRecovery ? 'Enter one of the recovery codes you saved when you set this up. Each works only once.' : 'Open your authenticator app and enter the 6-digit code for Interior Books.'}
              </p>
            </div>
            {useRecovery
              ? <Field label="Recovery code"><Input className="mono" autoFocus autoComplete="off" required placeholder="XXXXX-XXXXX" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
              : <Field label="6-digit code"><Input className="mono" autoFocus autoComplete="one-time-code" inputMode="numeric" pattern="[0-9 ]*" maxLength={7} required placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value)} /></Field>}
            <ErrorNote error={err} />
            <Button type="submit" variant="primary" loading={busy}>Sign in</Button>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <Button type="button" variant="ghost" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setErr(null); }}>{useRecovery ? 'Use the app code instead' : 'I lost my phone'}</Button>
              <Button type="button" variant="ghost" onClick={back}>Back</Button>
            </div>
            <p className="small muted" style={{ margin: 0 }}>Wrong codes count towards the same lockout as wrong passwords.</p>
          </form>
        ) : (
        <form onSubmit={submit} className="col gap-16">
          <div>
            <h1 className="display" style={{ fontSize: 34, fontFamily: 'var(--serif)', fontWeight: 500 }}>Sign in</h1>
            <p className="muted" style={{ margin: '6px 0 0' }}>Use the email and password your administrator gave you.</p>
          </div>
          <Field label="Email"><Input type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <ErrorNote error={err} />
          <Button type="submit" variant="primary" loading={busy}>Sign in</Button>
          <p className="small muted" style={{ margin: 0 }}>After 5 wrong attempts the account is locked for 15 minutes.</p>
        </form>
        )}
      </div>
    </div>
  );
}

/** A company requires two-step sign-in and this person has not set it up: nothing else works until they do (the server enforces it too). */
export function ForcedTwoFactor() {
  const { logout } = useSession();
  return (
    <div className="login-form" style={{ minHeight: '100%' }}>
      <div style={{ width: 'min(560px, 100%)' }}>
        <h1 className="display" style={{ fontSize: 34, fontFamily: 'var(--serif)', fontWeight: 500 }}>One more step</h1>
        <div className="mt-16"><TwoFactorCard forced /></div>
        <div className="mt-24"><Button variant="ghost" onClick={() => void logout()}>Sign out</Button></div>
      </div>
    </div>
  );
}

export function ChooseCompany() {
  const { me, switchCompany, logout } = useSession();
  return (
    <div className="login-form" style={{ minHeight: '100%' }}>
      <div style={{ width: 'min(480px, 100%)' }}>
        <h1 className="display" style={{ fontSize: 34, fontFamily: 'var(--serif)', fontWeight: 500 }}>Which company?</h1>
        <p className="muted">You have access to more than one set of books. You can switch at any time from the top of the sidebar.</p>
        <div className="col mt-24">
          {me?.companies.map((c) => (
            <button key={c.id} className="card" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => void switchCompany(c.id)}>
              <div className="display" style={{ fontSize: 22 }}>{c.name}</div>
              <div className="small muted">{c.trn ? `TRN ${c.trn}` : 'No TRN set'} · {c.role}</div>
            </button>
          ))}
          {me?.companies.length === 0 && <div className="notice warn">Your account is not linked to any company yet. Ask an administrator to add you.</div>}
        </div>
        <div className="mt-24"><Button variant="ghost" onClick={() => void logout()}>Sign out</Button></div>
      </div>
    </div>
  );
}
