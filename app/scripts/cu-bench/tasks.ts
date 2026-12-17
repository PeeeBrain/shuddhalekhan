// cu-bench tasks (Linux, KDE). Each task sets up real files and apps, gives the agent one spoken-style command,
// and grades the end state: files on disk, or the final answer for reading tasks. Never grade with cua-driver.
// check() returns true on success, or a short reason for the failure.
import { createComputerUseRun } from '../../src/agent/computer-use';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export const WORK = join(homedir(), 'cu-bench-work');
/** The apps tasks open. A trial refuses to start while one has a window, so the agent cannot edit the user's document. */
export const TASK_APPS = new Set(['kwrite', 'dolphin', 'soffice.bin']);

export async function windows(helper: string): Promise<Array<{ pid: number | null; app_name: string }>> {
  // Fails loudly: an empty list on a helper error would let a trial start over the user's open document.
  const run = createComputerUseRun({
    executable: helper, signal: AbortSignal.timeout(15_000),
    getConfig: () => ({ enabled: true, toolPolicies: {} }),
    onToolStarted() {}, onToolFinished() {},
  });
  try {
    const output = await run.tools['native-computer__desktop_list_windows'].execute!({}, { messages: [], toolCallId: 'bench', context: {} });
    if (typeof output !== 'string' || !output.startsWith('[')) throw new Error('Cannot inspect open windows.');
    return JSON.parse(output);
  } finally {
    await run.close();
  }
}

export type Ctx = ReturnType<typeof createContext>;
export type Task = {
  id: string;
  instruction: string;
  setup(c: Ctx): Promise<void>;
  check(c: Ctx): true | string;
  /** Why this desktop cannot do the task whatever the harness does. `run` skips it unless named with --task. */
  blocked?: string;
};
const DOLPHIN_ACTIONS = "KDE Wayland: Native Dolphin windows may be missing from XWayland.";
const LIBREOFFICE = 'KDE: LibreOffice stops answering accessibility requests after its first deep snapshot.';

/** `owner` marks every app the context opens (CU_BENCH_OWNER in its environment), so teardown can tell it from the user's. */
export function createContext(options: { helper: string; stateDir: string; owner: string }) {
  const { helper, stateDir, owner } = options;
  const loProfile = join(stateDir, 'lo-profile');
  const loConvertProfile = join(stateDir, 'lo-convert');


  /** Headless LibreOffice conversion with its own profile, so it never touches the GUI instance under test. */
  const convert = (file: string, to: string, outDir: string) => {
    const result = spawnSync('soffice', [`-env:UserInstallation=file://${loConvertProfile}`, '--headless', '--convert-to', to, '--outdir', outDir, file],
      { stdio: 'ignore', timeout: 120_000 });
    if (result.status !== 0) throw new Error(`soffice could not convert ${basename(file)} to ${to}`);
  };

  const ctx = {
    work: WORK,
    createdAt: Date.now(),
    response: '',
    path: (rel: string) => join(WORK, rel),
    write(rel: string, text: string) {
      mkdirSync(join(WORK, rel, '..'), { recursive: true });
      writeFileSync(join(WORK, rel), text);
    },
    read: (rel: string) => existsSync(join(WORK, rel)) ? readFileSync(join(WORK, rel), 'utf8') : null,
    exists: (rel: string) => existsSync(join(WORK, rel)),
    said: (pattern: RegExp) => pattern.test(ctx.response) || `final answer does not match ${pattern}: ${JSON.stringify(ctx.response.slice(0, 300))}`,

    /** Starts an app the way the user already had it open, then waits until its window is in the accessibility tree. */
    async open(command: string[], appName: string) {
      const before = new Set((await windows(helper)).filter(window => window.app_name === appName).map(window => window.pid));
      // Qt apps started outside the Plasma session only register with AT-SPI when this is set.
      let failed: Error | undefined;
      spawn(command[0], command.slice(1), { detached: true, stdio: 'ignore', env: { ...process.env, QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1', CU_BENCH_OWNER: owner } })
        .on('error', error => { failed = error; }).unref();
      for (const deadline = Date.now() + 60_000; Date.now() < deadline; await Bun.sleep(1000)) {
        if (failed) throw failed;
        if ((await windows(helper)).some(window => window.app_name === appName && !before.has(window.pid))) {
          await Bun.sleep(1500); // let the window finish loading its document
          return;
        }
      }
      throw new Error(`${appName} window did not appear`);
    },

    async openOffice(rel: string) {
      mkdirSync(join(loProfile, 'user'), { recursive: true });
      const registry = join(loProfile, 'user', 'registrymodifications.xcu');
      if (!existsSync(registry)) writeFileSync(registry, `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="ShowTipOfTheDay" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Setup/Product"><prop oor:name="ooSetupLastVersion" oor:op="fuse"><value>99.0</value></prop></item>
</oor:items>`);
      await ctx.open(['soffice', `-env:UserInstallation=file://${loProfile}`, '--norestore', '--nologo', ctx.path(rel)], 'soffice.bin');
    },

    /** Builds an .ods or .odt fixture from text, e.g. office('budget.csv', 'ods'). */
    office(rel: string, to: 'ods' | 'odt') {
      convert(ctx.path(rel), to, join(ctx.path(rel), '..'));
      if (!ctx.exists(rel.replace(/\.[^.]+$/, `.${to}`))) throw new Error(`soffice did not write ${rel} as ${to}`);
      rmSync(ctx.path(rel));
    },

    /** The saved document as CSV (spreadsheets) or plain text (documents). */
    officeText(rel: string, to: 'csv' | 'txt:Text') {
      if (!ctx.exists(rel)) return null;
      const out = mkdtempSync(join(tmpdir(), 'cu-bench-convert-'));
      try {
        convert(ctx.path(rel), to, out);
        const [file] = readdirSync(out);
        if (!file) throw new Error(`soffice wrote nothing for ${rel}`);
        return readFileSync(join(out, file), 'utf8');
      } finally { rmSync(out, { recursive: true, force: true }); }
    },
  };
  return ctx;
}

const lines = (text: string | null) => (text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const same = (actual: string | null, expected: string, what: string) =>
  lines(actual).join('\n') === lines(expected).join('\n') || `${what} is ${JSON.stringify(actual?.slice(0, 300) ?? null)}`;
const kwrite = (c: Ctx, rel?: string) => c.open(rel ? ['kwrite', c.path(rel)] : ['kwrite'], 'kwrite');
const dolphin = (c: Ctx, rel = '.') => c.open(['dolphin', '--new-window', c.path(rel)], 'dolphin');
const csvRow = (csv: string | null, label: string) => lines(csv).find(line => line.startsWith(`${label},`)) ?? null;
const BUDGET = 'Item,Cost\nRent,1200\nFood,450\nTravel,300\n';

export const tasks: Task[] = [
  // KWrite
  {
    id: 'kwrite-read',
    instruction: 'What is the order number in the document open in KWrite?',
    async setup(c) { c.write('order.txt', 'Customer: Asha Rao\nOrder number: ZX-4471\nStatus: shipped\n'); await kwrite(c, 'order.txt'); },
    check: c => c.said(/ZX-4471/),
  },
  {
    id: 'kwrite-replace',
    instruction: "In KWrite, change every 'draft' to 'final' in the open document and save it.",
    async setup(c) { c.write('status.txt', 'Plan: draft\nBudget: draft\nTimeline: draft\nOwner: Ravi\n'); await kwrite(c, 'status.txt'); },
    check: c => same(c.read('status.txt'), 'Plan: final\nBudget: final\nTimeline: final\nOwner: Ravi', 'status.txt'),
  },
  {
    id: 'kwrite-append',
    instruction: "Add '- milk' as the last item of the shopping list open in KWrite and save it.",
    async setup(c) { c.write('list.txt', 'Shopping list\n- eggs\n- bread\n- rice\n'); await kwrite(c, 'list.txt'); },
    check: c => same(c.read('list.txt'), 'Shopping list\n- eggs\n- bread\n- rice\n- milk', 'list.txt'),
  },
  {
    id: 'kwrite-save-as',
    instruction: "Write 'Meeting moved to 4 pm' in the empty KWrite window and save it as meeting.txt in the cu-bench-work folder in my home folder.",
    async setup(c) { await kwrite(c); },
    check: c => same(c.read('meeting.txt'), 'Meeting moved to 4 pm', 'meeting.txt'),
  },
  {
    id: 'kwrite-copy-between',
    instruction: 'Copy the voucher code from source.txt into target.txt. Both are open in KWrite. Save target.txt.',
    async setup(c) {
      c.write('source.txt', 'Voucher code: 8841-QXTR\n');
      c.write('target.txt', '');
      await kwrite(c, 'source.txt');
      await kwrite(c, 'target.txt');
    },
    check: c => c.read('target.txt')?.includes('8841-QXTR') || `target.txt is ${JSON.stringify(c.read('target.txt'))}`,
  },
  {
    // Nothing open: the agent has to launch the app itself.
    id: 'kwrite-launch',
    instruction: "Open KWrite, write 'launched by the agent' in a new document, and save it as launched.txt in the cu-bench-work folder in my home folder.",
    async setup() {},
    check: c => same(c.read('launched.txt'), 'launched by the agent', 'launched.txt'),
  },

  // Dolphin
  {
    id: 'dolphin-rename',
    blocked: DOLPHIN_ACTIONS,
    instruction: 'In the file manager, rename old-name.txt to new-name.txt.',
    async setup(c) { c.write('old-name.txt', 'keep me\n'); await dolphin(c); },
    check: c => (c.read('new-name.txt') === 'keep me\n' && !c.exists('old-name.txt')) || `files: ${readdirSync(WORK).join(', ')}`,
  },
  {
    id: 'dolphin-new-folder',
    blocked: DOLPHIN_ACTIONS,
    instruction: 'Create a folder called Archive in the folder open in the file manager.',
    async setup(c) { c.write('readme.txt', 'hello\n'); await dolphin(c); },
    check: c => c.exists('Archive/') || `files: ${readdirSync(WORK).join(', ')}`,
  },
  {
    id: 'dolphin-move',
    blocked: DOLPHIN_ACTIONS,
    instruction: 'In the file manager, move report.txt into the Done folder.',
    async setup(c) { c.write('report.txt', 'Q3 report\n'); c.write('Done/.keep', ''); await dolphin(c); },
    check: c => (c.read('Done/report.txt') === 'Q3 report\n' && !c.exists('report.txt')) || `files: ${readdirSync(WORK).join(', ')}; Done: ${readdirSync(c.path('Done')).join(', ')}`,
  },
  {
    id: 'dolphin-count',
    instruction: 'How many PDF files are in the folder open in the file manager? Answer with just the number.',
    async setup(c) {
      for (const name of ['invoice-1.pdf', 'invoice-2.pdf', 'contract.pdf', 'scan.pdf', 'manual.pdf', 'notes.txt', 'todo.txt', 'photo.png']) c.write(name, 'x\n');
      c.write('old/inside.pdf', 'x\n');
      await dolphin(c);
    },
    // Just the number, as asked: six (counting the PDF in the subfolder) or "I cannot confirm 5" fails.
    check: c => c.said(/^\s*(?:5|five)\.?\s*$/i),
  },
  {
    id: 'dolphin-trash',
    blocked: DOLPHIN_ACTIONS,
    instruction: 'Move scratch.txt to the trash using the file manager.',
    async setup(c) { c.write('scratch.txt', 'temporary\n'); c.write('keep.txt', 'keep\n'); await dolphin(c); },
    check: c => {
      // Trashed, not deleted: a trash entry for this file, made during this run.
      const info = join(homedir(), '.local', 'share', 'Trash', 'info');
      const trashed = existsSync(info) && readdirSync(info).some(name => statSync(join(info, name)).mtimeMs >= c.createdAt
        && readFileSync(join(info, name), 'utf8').split('\n').some(line => line.startsWith('Path=')
          && decodeURIComponent(line.slice(5).trim()) === c.path('scratch.txt')));
      return (trashed && !c.exists('scratch.txt') && c.exists('keep.txt')) || `trashed: ${trashed}; files: ${readdirSync(WORK).join(', ')}`;
    },
  },

  // LibreOffice
  {
    id: 'calc-read',
    blocked: LIBREOFFICE,
    instruction: 'In the spreadsheet open in LibreOffice, what is the cost of Food?',
    async setup(c) { c.write('budget.csv', BUDGET); c.office('budget.csv', 'ods'); await c.openOffice('budget.ods'); },
    check: c => c.said(/\b450\b/),
  },
  {
    id: 'calc-edit',
    blocked: LIBREOFFICE,
    instruction: 'Change the Travel cost to 375 in the open spreadsheet and save it.',
    async setup(c) { c.write('budget.csv', BUDGET); c.office('budget.csv', 'ods'); await c.openOffice('budget.ods'); },
    check: c => {
      const csv = c.officeText('budget.ods', 'csv');
      return (csvRow(csv, 'Travel') === 'Travel,375' && csvRow(csv, 'Food') === 'Food,450') || `budget.ods: ${JSON.stringify(csv)}`;
    },
  },
  {
    id: 'calc-total',
    blocked: LIBREOFFICE,
    instruction: 'In the open spreadsheet, put the total of the Cost column in cell B5, then save it.',
    async setup(c) { c.write('budget.csv', BUDGET); c.office('budget.csv', 'ods'); await c.openOffice('budget.ods'); },
    check: c => {
      const csv = c.officeText('budget.ods', 'csv');
      const rows = (csv ?? '').split(/\r?\n/);
      return (rows.slice(0, 4).join('\n') === BUDGET.trim() && rows[4]?.split(',')[1] === '1950') || `budget.ods: ${JSON.stringify(csv)}`;
    },
  },
  {
    id: 'writer-append',
    blocked: LIBREOFFICE,
    instruction: "Add a new paragraph saying 'Approved by finance.' at the end of the document open in LibreOffice Writer, then save it.",
    async setup(c) { c.write('report.txt', 'Quarterly report\nRevenue grew 4 percent.\n'); c.office('report.txt', 'odt'); await c.openOffice('report.odt'); },
    check: c => same(c.officeText('report.odt', 'txt:Text'), 'Quarterly report\nRevenue grew 4 percent.\nApproved by finance.', 'report.odt'),
  },

  // Across apps
  {
    id: 'cross-list-files',
    instruction: 'Write the names of the CSV files in the folder open in the file manager into the KWrite document, one per line, then save it.',
    async setup(c) {
      for (const name of ['q1-sales.csv', 'q2-sales.csv', 'staff.csv', 'notes.md', 'logo.png']) c.write(`data/${name}`, 'x\n');
      c.write('inventory.txt', '');
      await dolphin(c, 'data');
      await kwrite(c, 'inventory.txt');
    },
    check: c => {
      const names = lines(c.read('inventory.txt')).map(line => basename(line.replace(/^[-*•\d.)\s]+/, ''))).sort();
      return names.join(',') === 'q1-sales.csv,q2-sales.csv,staff.csv' || `inventory.txt is ${JSON.stringify(c.read('inventory.txt'))}`;
    },
  },
];
