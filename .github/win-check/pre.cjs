// Test rig only: api.openai.com becomes a local speech server behind a modelled link; the app's own network code runs.
const { safeStorage } = require('electron');
// Throwaway profile, fake key.
Object.assign(safeStorage, { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(v), decryptString: (b) => b.toString() });
const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(String(url).replace('https://api.openai.com/', `http://127.0.0.1:${process.env.LINK_PORT}/`), init);
