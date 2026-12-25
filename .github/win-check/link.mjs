// node link.mjs <port> <rtt> <mbps> <mode> <log>: a speech server behind a slow link. Test rig only.
import http from 'node:http'; import net from 'node:net'; import { appendFileSync, writeFileSync } from 'node:fs';
const [port, rtt, mbps, mode, log] = process.argv.slice(2);
/** One-way propagation rtt/2 each direction; upload serialized at upMbps; first client chunk of a connection waits one extra RTT (SYN/SYN-ACK). */
export function createShaper({ port: upstreamPort, rttMs = 0, upMbps = 0, scale = 1, listen = 0 }) {
  // scale k: every delay is divided by k and bandwidth multiplied by k, so a run k times faster
  // measures the same ratios; report measured*k for real-equivalent time.
  const oneWay = rttMs / 2 / scale;
  const rttEff = rttMs / scale;
  const upEff = upMbps * scale;
  const live = new Set(); let epoch = 0;
  const stats = { upBytes: 0, downBytes: 0, connections: 0 };
  const server = net.createServer((client) => {
    stats.connections++; const born = epoch;
    const up = net.connect(upstreamPort, '127.0.0.1');
    client.setNoDelay(true); up.setNoDelay(true);
    live.add(client); live.add(up);
    const close = () => { client.destroy(); up.destroy(); live.delete(client); live.delete(up); };
    client.on('error', close); up.on('error', close);
    client.on('close', close); up.on('close', close);
    const upQ = [], downQ = [];
    let upFree = 0, lastUp = 0, lastDown = 0, first = true;
    client.on('data', (chunk) => {
      if (born !== epoch) return;
      const now = performance.now();
      const start = Math.max(now, upFree);
      stats.upBytes += chunk.length;
      upFree = start + (upEff > 0 ? (chunk.length * 8) / (upEff * 1000) : 0);
      let at = upFree + oneWay;
      if (first) { at += rttEff; first = false; }
      at = Math.max(at, lastUp); lastUp = at;
      upQ.push(chunk); setTimeout(() => { const next = upQ.shift(); if (!up.destroyed) up.write(next); }, at - now);
    });
    up.on('data', (chunk) => {
      if (born !== epoch) return;
      const now = performance.now();
      stats.downBytes += chunk.length;
      const at = Math.max(now + oneWay, lastDown); lastDown = at;
      downQ.push(chunk); setTimeout(() => { const next = downQ.shift(); if (!client.destroyed) client.write(next); }, at - now);
    });
    client.on('end', () => { setTimeout(() => up.end(), oneWay); });
    up.on('end', () => { setTimeout(() => client.end(), oneWay); });
  });
  return new Promise((resolve) => server.listen(listen, '127.0.0.1', () => resolve({
    port: server.address().port,
    stats,
    /** Existing connections silently stop carrying data, as after a network change. */
    freeze() { epoch++; },
    /** Drop every live socket now (network loss). */
    dropAll() { for (const s of live) s.destroy(); live.clear(); },
    close() { server.close(); for (const s of live) s.destroy(); },
  })));
}


let count = 0, link;
const server = http.createServer((req, res) => {
  if (req.method !== 'POST') { res.writeHead(404); return res.end('{}'); }
  const live = req.headers['transfer-encoding'] === 'chunked', n = count++, parts = []; let bytes = 0;
  if (live && mode === 'freeze') setTimeout(() => link.freeze(), 5000);
  if (live && mode === 'drop') setTimeout(() => link.dropAll(), 5000);
  const note = (state) => appendFileSync(log, JSON.stringify({ n, live, kb: Math.round(bytes / 1024), state }) + '\n');
  req.on('data', c => { bytes += c.length; parts.push(c); }); req.on('error', () => note('stopped'));
  req.on('end', () => { note('finished'); const b = Buffer.concat(parts), i = b.indexOf(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])); if (i > 0) writeFileSync(`${log}.${n}.webm`, b.subarray(i, live ? b.lastIndexOf('\r\n--') : undefined)); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ text: 'Shuddhalekhan perf check.' })); });
});
server.requestTimeout = 0; await new Promise(r => server.listen(0, '127.0.0.1', r));
link = await createShaper({ port: server.address().port, rttMs: Number(rtt), upMbps: Number(mbps), listen: Number(port) }); console.log('link ready');
