import { useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { api, useQuery } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, ErrorNote, Field, Input, Modal, Notice, useToast } from '../../ui/kit';

/** The QR code is drawn here in the browser. The secret never goes to any outside service. */
function Qr({ text }: { text: string }) {
  const svg = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [text]);
  return <div style={{ width: 196, height: 196, background: '#fff', padding: 6, borderRadius: 8, border: '1px solid var(--line)' }} role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Shown once, right after set-up or after making new ones. They are not kept anywhere readable, so the person must save them now. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const toast = useToast();
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');
  const copy = async () => { try { await navigator.clipboard.writeText(text); toast.ok('Codes copied'); } catch { toast.error('Could not copy: select the codes and copy them by hand'); } };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Interior Books recovery codes\nEach code works once.\n\n${text}\n`], { type: 'text/plain' }));
    a.download = 'interior-books-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="col gap-16">
      <Notice tone="warn"><strong>Save these recovery codes now.</strong> If you lose your phone, each code lets you sign in once without the app. They are shown only this one time. Keep them somewhere safe and private (a password manager or a printed copy), not on the same phone.</Notice>
      <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, fontSize: 16, letterSpacing: 1 }}>
        {codes.map((c) => <div key={c} style={{ padding: '6px 10px', border: '1px solid var(--line)', borderRadius: 8 }}>{c}</div>)}
      </div>
      <div className="row" style={{ gap: 8 }}><Button onClick={copy}>Copy</Button><Button onClick={download}>Download as a text file</Button></div>
      <Check checked={saved} onChange={setSaved} label="I have saved these codes" />
      <div><Button variant="primary" disabled={!saved} onClick={onDone}>Done</Button></div>
    </div>
  );
}

type Step = 'password' | 'scan' | 'codes';

/** The whole set-up in one modal: password, scan, first code, recovery codes. */
function SetupModal({ onClose, onFinished }: { onClose: () => void; onFinished: () => void }) {
  const [step, setStep] = useState<Step>('password');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const start = async () => {
    setBusy(true); setErr(null);
    try { setSecret(await api.post('/api/auth/2fa/setup', { password })); setPassword(''); setStep('scan'); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const enable = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.post<{ recoveryCodes: string[] }>('/api/auth/2fa/enable', { code: code.replace(/\s/g, '') }); setCodes(r.recoveryCodes); setStep('codes'); }
    catch (e: any) { setErr(e.message); setCode(''); } finally { setBusy(false); }
  };
  const groups = secret?.secret.match(/.{1,4}/g)?.join(' ');

  return (
    <Modal title="Turn on two-step sign-in" onClose={step === 'codes' ? () => undefined : onClose}
      footer={step === 'password' ? <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!password} onClick={start}>Continue</Button></>
        : step === 'scan' ? <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={code.replace(/\s/g, '').length !== 6} onClick={enable}>Turn on</Button></>
        : undefined}>
      {step === 'password' && (
        <div className="col gap-16">
          <p className="muted" style={{ margin: 0 }}>You will need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or Authy. First, confirm it is you.</p>
          <Field label="Your password"><Input type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && password && void start()} /></Field>
          <ErrorNote error={err} />
        </div>
      )}
      {step === 'scan' && secret && (
        <div className="col gap-16">
          <div className="row" style={{ gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <Qr text={secret.uri} />
            <div className="col gap-8" style={{ flex: 1, minWidth: 220 }}>
              <div><strong>1.</strong> In the app, add an account and scan this picture.</div>
              <div className="small muted">Cannot scan? Choose "enter a setup key" in the app and type this key (spaces do not matter):</div>
              <div className="mono" style={{ fontSize: 15, wordBreak: 'break-all' }}>{groups}</div>
            </div>
          </div>
          <div><strong>2.</strong> Type the 6-digit code the app now shows.</div>
          <Field label="6-digit code"><Input className="mono" autoFocus autoComplete="one-time-code" inputMode="numeric" maxLength={7} placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && code.replace(/\s/g, '').length === 6 && void enable()} /></Field>
          <ErrorNote error={err} />
        </div>
      )}
      {step === 'codes' && <RecoveryCodes codes={codes} onDone={onFinished} />}
    </Modal>
  );
}

/** Password plus a current code (or a recovery code): needed to turn it off or to make new recovery codes. */
function ProveModal({ title, confirm, danger, onClose, onDone, run }: {
  title: string; confirm: string; danger?: boolean; onClose: () => void; onDone: (r: any) => void; run: (body: object) => Promise<any>;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { onDone(await run({ password, ...(recovery ? { recoveryCode: code.trim() } : { code: code.replace(/\s/g, '') }) })); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} loading={busy} disabled={!password || !code} onClick={go}>{confirm}</Button></>}>
      <div className="col gap-16">
        <Field label="Your password"><Input type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label={recovery ? 'A recovery code' : 'Current 6-digit code from the app'}>
          <Input className="mono" autoComplete="off" inputMode={recovery ? 'text' : 'numeric'} maxLength={recovery ? 14 : 7} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <div><Button variant="ghost" size="sm" onClick={() => { setRecovery(!recovery); setCode(''); }}>{recovery ? 'Use the app code instead' : 'I lost my phone: use a recovery code'}</Button></div>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

/** The company-wide switch (people with company.edit). Its own small card on the company's settings. */
export function RequireTwoFactor() {
  const toast = useToast();
  const { me, can, refresh } = useSession();
  const q = useQuery<any>('/api/company');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!can('company.edit') || !q.data) return null;
  const on = !!q.data.require2fa;
  const flip = async (v: boolean) => {
    setBusy(true); setErr(null);
    try { await api.put('/api/company/require-2fa', { require2fa: v }); toast.ok(v ? 'Two-step sign-in is now required for everyone in this company' : 'Two-step sign-in is no longer required'); q.reload(); await refresh(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Card>
      <h3>Require it for everyone in this company</h3>
      <p className="muted">When on, anyone who works in this company and has not turned two-step sign-in on can do nothing except set it up, at their next click. Recommended before the system goes live.</p>
      <Check checked={on} disabled={busy} onChange={(v) => void flip(v)} label={<strong>Everyone must use two-step sign-in</strong>} />
      {!on && !me?.twoFactor.enabled && <div className="small muted mt-8">Turn it on for your own account first (above), then you can require it for everyone.</div>}
      <div className="mt-8"><ErrorNote error={err} /></div>
    </Card>
  );
}

export function TwoFactorCard({ forced }: { forced?: boolean }) {
  const toast = useToast();
  const { me, refresh } = useSession();
  const [setup, setSetup] = useState(false);
  const [off, setOff] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const tf = me?.twoFactor;
  if (!tf) return null;

  return (
    <Card>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <h3 style={{ margin: 0 }}>Two-step sign-in</h3>
        {tf.enabled ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
      </div>
      <p className="muted">
        A password alone can be guessed, reused from another site, or stolen. With two-step sign-in, signing in also needs a 6-digit code from an app on your phone, which changes every 30 seconds.
        Because this system holds financial and payroll records, <strong>we recommend it for everyone</strong>, and especially for administrators and accountants.
      </p>
      {forced && !tf.enabled && <Notice tone="warn">Your company requires two-step sign-in. Set it up now to carry on; it takes about two minutes.</Notice>}
      {!tf.enabled ? (
        <div className="mt-16"><Button variant="primary" onClick={() => setSetup(true)}>Turn on two-step sign-in</Button></div>
      ) : (
        <div className="col gap-8 mt-16">
          <div className="small muted">
            {tf.recoveryCodesLeft} recovery code{tf.recoveryCodesLeft === 1 ? '' : 's'} left.
            {tf.recoveryCodesLeft <= 3 && <strong style={{ color: 'var(--warn, inherit)' }}> Make new ones soon.</strong>}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button onClick={() => setFresh(true)}>New recovery codes</Button>
            <Button variant="ghost" onClick={() => setOff(true)}>Turn off</Button>
          </div>
        </div>
      )}
      {setup && <SetupModal onClose={() => setSetup(false)} onFinished={async () => { setSetup(false); toast.ok('Two-step sign-in is on'); await refresh(); }} />}
      {off && <ProveModal title="Turn off two-step sign-in" confirm="Turn off" danger onClose={() => setOff(false)}
        run={(b) => api.post('/api/auth/2fa/disable', b)} onDone={async () => { setOff(false); toast.ok('Two-step sign-in is off'); await refresh(); }} />}
      {fresh && <ProveModal title="Make new recovery codes" confirm="Make new codes" onClose={() => setFresh(false)}
        run={(b) => api.post('/api/auth/2fa/recovery-codes', b)} onDone={(r) => { setFresh(false); setCodes(r.recoveryCodes); }} />}
      {codes && <Modal title="Your new recovery codes" onClose={() => undefined}><RecoveryCodes codes={codes} onDone={async () => { setCodes(null); await refresh(); }} /></Modal>}
    </Card>
  );
}
