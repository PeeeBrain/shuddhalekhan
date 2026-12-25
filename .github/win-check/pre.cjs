// Test rig only: api.openai.com is a local stub behind a modelled link (upload time = bytes * 8 / rate + 1 RTT).
const { safeStorage } = require('electron'); const fs = require('fs');
// Throwaway profile, fake key: this container has no keyring.
Object.assign(safeStorage, { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(v), decryptString: (b) => b.toString() });
const real = globalThis.fetch; const mbps = Number(process.env.RIG_MBPS), rtt = Number(process.env.RIG_RTT), log = process.env.RIG_LOG;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://api.openai.com/')) return real(url, init);
  const body = Buffer.from(await new Response(init.body).arrayBuffer());
  const file = init.body.get('file'); const bytes = Buffer.from(await file.arrayBuffer());
  const n = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').length - 1 : 0;
  fs.writeFileSync(`${log}.${n}.${file.name.split('.').pop()}`, bytes);
  fs.appendFileSync(log, JSON.stringify({ name: file.name, type: file.type, body: body.length }) + '\n');
  if (process.env.RIG_REJECT && file.name.endsWith('webm')) { await new Promise(r => setTimeout(r, body.length * 8 / mbps / 1000 + rtt)); return new Response('{}', { status: 415 }); }
  await new Promise((r, j) => { const t = setTimeout(r, body.length * 8 / mbps / 1000 + rtt); init.signal?.addEventListener('abort', () => { clearTimeout(t); j(init.signal.reason); }); });
  return Response.json({ text: 'Shuddhalekhan perf check.' });
};
