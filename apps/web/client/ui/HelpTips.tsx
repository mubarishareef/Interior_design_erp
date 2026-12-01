import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { HELP, helpKeyFor } from '../help';
import { useSession } from '../lib/session';
import { Button, Modal } from './kit';

/**
 * First-visit help. The first time a person opens a section, a short dialog explains what it is and how to start.
 * "Got it" remembers that this person has seen it; "Skip all tips" stops every later dialog. The round "?" button reopens the
 * text for the section on screen at any time.
 *
 * "Seen" is kept in this browser only (localStorage, keyed by user id). That is a convenience, not a record: if the browser forgets
 * (private window, cleared data) the tip simply shows again, and nothing breaks. Every read and write is wrapped for that reason.
 */
const seenKey = (userId: string) => `ib-tips-seen:${userId}`;
const offKey = (userId: string) => `ib-tips-off:${userId}`;

function readSeen(userId: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(seenKey(userId)) ?? '[]') as string[]); } catch { return new Set(); }
}
function writeSeen(userId: string, s: Set<string>) {
  try { localStorage.setItem(seenKey(userId), JSON.stringify([...s])); } catch { /* browser refused storage: tip may show again */ }
}
function readOff(userId: string): boolean {
  try { return localStorage.getItem(offKey(userId)) === '1'; } catch { return false; }
}

export function HelpTips() {
  const { me } = useSession();
  const loc = useLocation();
  const userId = me?.user.id ?? '';
  const key = helpKeyFor(loc.pathname);
  const [shown, setShown] = useState<string | null>(null); // the key whose dialog is open

  // Open the dialog automatically on the first visit to a section.
  useEffect(() => {
    setShown(null);
    if (!userId || key === null) return;
    if (readOff(userId) || readSeen(userId).has(key)) return;
    setShown(key);
  }, [userId, key]);

  if (!userId || key === null) return null;
  const entry = HELP[shown ?? key];

  const done = (all?: boolean) => {
    const id = shown ?? key;
    const s = readSeen(userId); s.add(id); writeSeen(userId, s);
    if (all) { try { localStorage.setItem(offKey(userId), '1'); } catch { /* ignore */ } }
    setShown(null);
  };

  return (
    <>
      <button type="button" className="help-fab no-print" onClick={() => setShown(key)} title="How does this section work?" aria-label="How does this section work?">?</button>
      {shown !== null && entry && (
        <Modal
          title={entry.title}
          onClose={() => done()}
          footer={<>
            <Button variant="ghost" onClick={() => done(true)}>Skip all tips</Button>
            <Button variant="primary" onClick={() => done()}>Got it</Button>
          </>}
        >
          <div className="col help-body">
            <p>{entry.what}</p>
            <ol>{entry.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            {entry.watch && <div className="notice warn"><strong>Watch out:</strong> {entry.watch}</div>}
            <p className="small muted">Press the round ? button at the bottom right to read this again.</p>
          </div>
        </Modal>
      )}
    </>
  );
}
