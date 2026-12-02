// ═══════════════════════════════════════════════════════════════
//  💙 HATSUNE MIKU · index.js — arranque, conexión y eventos
//  Baileys v7 · LID · pairing code · reconexión con backoff
//  Powered by AJ
// ═══════════════════════════════════════════════════════════════
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys'

import settings from './settings.js'
import main from './main.js'
import db from './core/database.js'
import { banner, log } from './core/ui.js'
import { loadPlugins, watchPlugins } from './core/plugins.js'
import { bannerBuffer, newsletterCtx, stampOf } from './core/message.js'
import { groupCache, invalidateGroup, userOf } from './core/identity.js'
import { TTLCache, cleanDir, mb, sleep, withTimeout } from './core/utils.js'

const { behavior: B, limits: L, maintenance: M, paths: P } = settings
const args = process.argv.slice(2)
const logger = pino({ level: process.env.LOG_LEVEL || 'silent' })

const sentCache = new TTLCache({ ttl: 60 * 60_000, max: 800 })   // lo que enviamos (reintentos y encuestas)
const retryCache = new TTLCache({ ttl: 10 * 60_000, max: 2000 }) // reintentos de descifrado

let sock = null
let version
let login = null
let attempts = 0
let closing = false

// ── Login: sesión guardada, QR o código de 8 dígitos ─────────
function isRegistered() {
  try {
    return JSON.parse(fs.readFileSync(path.join(P.session, 'creds.json'), 'utf8')).registered === true
  } catch {
    return false
  }
}

async function ask(question, fallback = '') {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(question, { signal: AbortSignal.timeout(90_000) })).trim()
  } catch {
    return fallback // sin respuesta en 90 s → QR
  } finally {
    rl.close()
  }
}

async function readPhone() {
  for (let i = 0; i < 3; i++) {
    const n = (await ask('📱 Tu número con código de país, solo dígitos (ej. 573001234567): ')).replace(/\D/g, '')
    if (n.length >= 8 && n.length <= 15) return n
    log.warn('Ese número no parece válido.')
  }
  return ''
}

async function pickLogin() {
  if (isRegistered()) return { method: 'session' }
  fs.rmSync(P.session, { recursive: true, force: true }) // vinculación a medias → empezar limpio

  if (args.includes('--qr')) return { method: 'qr' }
  const preset = settings.phone.replace(/\D/g, '')
  if (args.includes('--code') || preset) {
    const phone = preset || (await readPhone())
    return phone ? { method: 'code', phone } : { method: 'qr' }
  }

  const pick = await ask('\n💙 ¿Cómo quieres vincular?\n  1) Código QR\n  2) Código de 8 dígitos\n--> ', '1')
  if (pick === '2') {
    const phone = await readPhone()
    if (phone) return { method: 'code', phone }
  }
  return { method: 'qr' }
}

async function sendPairingCode(s, phone) {
  for (let i = 1; i <= 3; i++) {
    try {
      const code = await s.requestPairingCode(phone)
      log.ok('Código de vinculación: ' + (code.match(/.{1,4}/g) ?? [code]).join('-'))
      log.info('WhatsApp → Dispositivos vinculados → Vincular con número de teléfono')
      return
    } catch (e) {
      log.warn('No se pudo pedir el código (' + i + '/3): ' + e.message)
      await sleep(2500)
    }
  }
}

async function latestVersion() {
  try {
    const found = await fetchLatestBaileysVersion()
    return Array.isArray(found?.version) ? found.version : undefined
  } catch {
    return undefined
  }
}

// ── Conexión ─────────────────────────────────────────────────
async function start() {
  if (closing) return
  login ??= await pickLogin()
  const { state, saveCreds } = await useMultiFileAuthState(P.session)
  version ??= await latestVersion()

  const s = makeWASocket({
    version,
    logger,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: B.markOnline,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => jid?.endsWith('@broadcast'), // estados y listas: no gastar CPU descifrándolos
    msgRetryCounterCache: retryCache,
    cachedGroupMetadata: async (jid) => groupCache.get(jid),
    getMessage: async (key) => sentCache.get(key.id),
    keepAliveIntervalMs: 30_000,
    connectTimeoutMs: 60_000,
    defaultQueryTimeoutMs: 60_000,
    retryRequestDelayMs: 350,
    maxMsgRetryCount: 5,
  })
  sock = s

  // Cola de envío: una pausa entre mensajes + recuerda lo enviado
  const rawSend = s.sendMessage.bind(s)
  let tail = Promise.resolve()
  s.sendMessage = (jid, content, options) => {
    const job = tail.then(() => withTimeout(rawSend(jid, content, options), 45_000, 'envío'))
    tail = job.then(() => sleep(L.sendGapMs), () => sleep(L.sendGapMs))
    return job.then((sent) => {
      if (sent?.key?.id && sent.message) sentCache.set(sent.key.id, sent.message)
      return sent
    })
  }

  wire(s, saveCreds)
}

function wire(s, saveCreds) {
  let codeAsked = false
  const askCode = () => {
    if (codeAsked || login.method !== 'code' || s.authState.creds.registered) return
    codeAsked = true
    sendPairingCode(s, login.phone)
  }
  if (login.method === 'code') setTimeout(askCode, 5000)

  s.ev.on('creds.update', saveCreds)

  s.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      if (login.method === 'code') askCode()
      else {
        log.info('Escanea el QR: WhatsApp → Dispositivos vinculados → Vincular dispositivo')
        qrcode.generate(qr, { small: true })
      }
    }
    if (connection === 'open') onOpen(s)
    if (connection === 'close') onClose(s, lastDisconnect?.error)
  })

  s.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return
    for (const raw of messages) intake(s, raw)
  })

  s.ev.on('groups.update', (list) => list.forEach((g) => g.id && invalidateGroup(g.id)))
  s.ev.on('group-participants.update', ({ id }) => invalidateGroup(id))

  s.ev.on('call', async (calls) => {
    if (!B.antiCall) return
    for (const call of calls) {
      if (call.status === 'offer') await s.rejectCall(call.id, call.from).catch(() => {})
    }
  })
}

function onOpen(s) {
  attempts = 0
  log.ok('Conectada como ' + (s.user?.name || settings.bot.short) + ' · +' + userOf(s.user?.id))
  if (!settings.owners.length) log.warn('Sin dueños en settings.js: solo la cuenta del bot tiene permisos de owner.')
}

function onClose(s, error) {
  for (const ev of ['messages.upsert', 'groups.update', 'group-participants.update', 'call']) s.ev.removeAllListeners(ev)
  if (closing) return

  const code = error?.output?.statusCode ?? 0
  const name = Object.entries(DisconnectReason).find(([, v]) => v === code)?.[0] ?? code

  if (code === DisconnectReason.loggedOut || code === DisconnectReason.multideviceMismatch) {
    log.warn('La sesión se cerró desde el teléfono. Vamos a vincular de nuevo.')
    fs.rmSync(P.session, { recursive: true, force: true })
    login = null
    return retry(1000)
  }
  if (code === DisconnectReason.connectionReplaced) {
    log.err('Otra instancia está usando esta sesión. Cerrando para no pelear con ella.')
    return shutdown(0)
  }
  if (code === DisconnectReason.forbidden) {
    log.err('WhatsApp rechazó la conexión (403). La cuenta puede estar restringida.')
    return shutdown(1)
  }
  if (code === DisconnectReason.restartRequired) return retry(0) // normal justo después de vincular

  attempts++
  if (attempts > L.maxReconnects) {
    log.err('Demasiados intentos seguidos (' + L.maxReconnects + '). Reinicia el proceso.')
    return shutdown(1)
  }
  const wait = Math.min(1000 * 2 ** (attempts - 1), 60_000) + Math.floor(Math.random() * 1000)
  log.warn('Conexión cerrada (' + name + '). Reintento ' + attempts + ' en ' + Math.round(wait / 1000) + 's…')
  retry(wait)
}

function retry(ms) {
  setTimeout(() => start().catch((e) => {
    log.err('No se pudo iniciar:', e)
    retry(5000)
  }), ms)
}

// ── Mensajes entrantes ───────────────────────────────────────
function intake(s, raw) {
  const jid = raw?.key?.remoteJid
  if (!raw?.message || !jid || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return
  if (raw.key.fromMe && (!B.selfCommands || sentCache.get(raw.key.id))) return // nuestros propios envíos
  const sent = stampOf(raw)
  if (sent && Date.now() / 1000 - sent > B.ignoreOlderThanSec) return          // mensajes viejos al reconectar
  main(s, raw).catch((e) => log.err('main:', e))
}

// ── Mantenimiento y cierre ───────────────────────────────────
setInterval(async () => {
  const removed = await cleanDir(P.tmp, M.tmpMaxAgeMin * 60_000)
  sentCache.prune()
  retryCache.prune()
  groupCache.prune()
  if (M.gc && global.gc) global.gc()
  if (removed) log.info('Limpieza: ' + removed + ' archivos temporales')
  const rss = process.memoryUsage().rss
  if (rss > M.memWarnMB * 1048576) log.warn('Memoria alta: ' + mb(rss))
}, M.everyMin * 60_000).unref()

async function shutdown(code = 0) {
  if (closing) return
  closing = true
  log.warn('Apagando…')
  try { await db.flush() } catch {}
  try { sock?.end(undefined) } catch {}
  process.exit(code)
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown(0))
process.on('unhandledRejection', (e) => log.err('Promesa sin capturar:', e?.message ?? e))
process.on('uncaughtException', (e) => log.err('Excepción sin capturar:', e))

// ── Arranque ─────────────────────────────────────────────────
banner()
process.title = settings.bot.name
fs.mkdirSync(P.tmp, { recursive: true })
await db.load()
await loadPlugins()
if (settings.hotReload) watchPlugins()

// Compatibilidad con plugins de otros bots (opcional)
global.newsletterJid = settings.channel.jid
global.newsletterName = settings.channel.name
global.getNewsletterCtx = newsletterCtx
global.getBannerThumb = bannerBuffer

try {
  await start()
} catch (e) {
  log.err('Error fatal al iniciar:', e)
  await shutdown(1)
}
