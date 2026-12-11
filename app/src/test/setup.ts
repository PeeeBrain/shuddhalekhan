import { GlobalRegistrator } from '@happy-dom/global-registrator'

const nativeAbortController = AbortController
const nativeWebSocket = WebSocket

GlobalRegistrator.register()
// The sidecar reaches the agent browser's Chrome with the runtime's WebSocket; happy-dom's applies a page's origin
// rules, which Chrome's DevTools endpoint refuses.
globalThis.WebSocket = nativeWebSocket

Object.assign(globalThis, { __nativeAbortController: nativeAbortController })

import '@testing-library/jest-dom'
