// Runs in a separate thread with a memory limit (see imports.ts). A hostile or corrupt workbook can crash THIS thread,
// never the API process.
import { parentPort, workerData } from 'node:worker_threads';
import readXlsxFile, { readSheetNames } from 'read-excel-file/node';

const cell = (v) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
const rowsOf = (sheet) => sheet.map((r) => r.map(cell));

try {
  const buf = Buffer.from(workerData.buf);
  if (workerData.all) {
    // every sheet of the workbook (at most 12, at most 5000 rows each)
    const names = (await readSheetNames(buf)).slice(0, 12);
    const sheets = [];
    for (const name of names) sheets.push({ name, rows: rowsOf(await readXlsxFile(buf, { sheet: name })).slice(0, 5000) });
    parentPort.postMessage({ ok: true, sheets });
  } else {
    parentPort.postMessage({ ok: true, rows: rowsOf(await readXlsxFile(buf)) });
  }
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e && e.message ? e.message : e) });
}
