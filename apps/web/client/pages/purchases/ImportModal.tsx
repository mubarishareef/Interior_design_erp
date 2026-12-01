import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { downloadCsv } from '../../lib/fmt';
import { Badge, Button, ErrorNote, Modal, Notice, Table, useToast } from '../../ui/kit';

interface DryRun { dryRun: boolean; valid: number; errors: { row: number; message: string }[]; preview?: Record<string, unknown>[]; created?: number }

/** Two-step CSV / Excel import: preview with row errors first, then commit. Nothing is saved until you press Import. */
export function ImportModal({ title, endpoint, columns, example, onClose, onDone }: {
  title: string; endpoint: string; columns: string; example: string[][]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<DryRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async (f: File, commit: boolean) => {
    setBusy(true); setErr(null);
    try {
      const r = await api.upload<DryRun>(`${endpoint}${endpoint.includes('?') ? '&' : '?'}commit=${commit ? 1 : 0}`, f);
      if (commit) { toast.ok(`Imported ${r.created ?? r.valid} rows`); onDone(); onClose(); } else setRes(r);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const pick = (f: File | undefined) => { if (!f) return; setFile(f); setRes(null); void run(f, false); };
  const previewCols = res?.preview?.[0] ? Object.keys(res.preview[0]) : [];

  return (
    <Modal wide title={title} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Close</Button>
      <Button variant="primary" loading={busy} disabled={!file || !res || res.errors.length > 0 || res.valid === 0} onClick={() => file && run(file, true)}>
        Import {res && res.errors.length === 0 ? `${res.valid} rows` : ''}
      </Button>
    </>}>
      <div className="col">
        <p className="muted" style={{ margin: 0 }}>Upload a CSV or Excel (.xlsx) file with these columns: <span className="mono">{columns}</span>. The first row must be the column names. You will see a preview and any row errors before anything is saved.</p>
        <div className="row wrap">
          <input ref={input} type="file" hidden accept=".csv,.xlsx,text/csv" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          <Button icon="upload" onClick={() => input.current?.click()} loading={busy && !res}>{file ? 'Choose a different file' : 'Choose file'}</Button>
          <Button variant="ghost" icon="download" onClick={() => downloadCsv('import-template.csv', example)}>Download template</Button>
          {file && <span className="small muted">{file.name}</span>}
        </div>
        <ErrorNote error={err} />
        {res && res.errors.length === 0 && <Notice tone="good">{res.valid} rows are ready to import. Nothing has been saved yet.</Notice>}
        {res && res.errors.length > 0 && (
          <Notice tone="bad">
            <strong>{res.errors.length} problem{res.errors.length > 1 ? 's' : ''} found — fix the file and choose it again.</strong>
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>{res.errors.slice(0, 12).map((e, i) => <li key={i}>{e.row ? `Row ${e.row}: ` : ''}{e.message}</li>)}</ul>
            {res.errors.length > 12 && <div className="small">…and {res.errors.length - 12} more.</div>}
          </Notice>
        )}
        {res?.preview && res.preview.length > 0 && (
          <div>
            <div className="label mb-8">Preview <Badge>{res.valid} valid</Badge></div>
            <Table dense rows={res.preview} rowKey={(_, i) => String(i)} cols={previewCols.map((k) => ({ key: k, header: k, render: (r: Record<string, unknown>) => String(r[k] ?? '') }))} />
          </div>
        )}
      </div>
    </Modal>
  );
}
