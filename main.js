// ═══════════════════════════════════════════════════════════════
//  💙 HATSUNE MIKU · main.js — cerebro de los mensajes
//  Prefijo → plugin → permisos → límites → ejecución
//  Powered by AJ
// ═══════════════════════════════════════════════════════════════
import settings from './settings.js'
import db from './core/database.js'
import { findCommand } from './core/plugins.js'
import { serialize } from './core/message.js'
import { botIds, getGroup, groupRole, isPN, userOf } from './core/identity.js'
import { TTLCache } from './core/utils.js'
import { log } from './core/ui.js'

const { behavior: B, limits: L, text: T } = settings
const owners = new Set(settings.owners)
const perMinute = new TTLCache({ ttl: 60_000, max: 3000 })
const cooldowns = new TTLCache({ ttl: 60_000, max: 5000 })
let active = 0

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

// "#menu algo" → { prefix: '#', cmd: 'menu', text: 'algo', args: ['algo'] }
function parse(body) {
  const text = body.trimStart()
  const prefix = settings.prefixes.find((p) => text.startsWith(p))
  if (!prefix) return null
  const hit = /^(\S+)\s*([\s\S]*)$/.exec(text.slice(prefix.length))
  if (!hit) return null
  const rest = hit[2].trim()
  return { prefix, cmd: plain(hit[1]), text: rest, args: rest ? rest.split(/\s+/) : [] }
}

// Dueño = la propia cuenta del bot o un número de settings.owners (el LID se resuelve a número)
const isOwner = (m) => m.fromMe || m.senderIds.some((id) => isPN(id) && owners.has(userOf(id)))

export default async function main(sock, raw) {
  if (active >= L.maxConcurrent) return
  active++
  try {
    await handle(sock, raw)
  } finally {
    active--
  }
}

async function handle(sock, raw) {
  const m = await serialize(sock, raw)
  if (!m) return
  const parsed = parse(m.text)
  if (!parsed) return

  const owner = isOwner(m)
  if (settings.mode === 'self' && !owner) return

  const plugin = findCommand(parsed.cmd)
  if (!plugin) {
    // En grupos no respondemos a comandos desconocidos (evita ruido y reportes)
    if (!m.isGroup && B.replyUnknown && /^[a-z0-9_-]{2,}$/.test(parsed.cmd)) {
      await m.reply(T.unknown(parsed.prefix, parsed.cmd))
    }
    return
  }

  // 1 · Anti-spam por usuario
  if (!owner) {
    const n = perMinute.incr(m.sender, 60_000)
    if (n > L.perMinute) return n === L.perMinute + 1 ? m.reply(T.spam) : undefined
  }

  // 2 · Permisos
  if (plugin.owner && !owner) return m.reply(T.ownerOnly)
  if (plugin.group && !m.isGroup) return m.reply(T.groupOnly)
  if (plugin.private && m.isGroup) return m.reply(T.privateOnly)
  if (m.isGroup && (plugin.admin || plugin.botAdmin)) {
    const meta = await getGroup(sock, m.chat)
    if (!meta) return m.reply(T.error)
    if (plugin.admin && !owner && !groupRole(meta, m.senderIds)) return m.reply(T.adminOnly)
    if (plugin.botAdmin && !groupRole(meta, botIds(sock))) return m.reply(T.botAdmin)
  }

  // 3 · Cooldown del comando
  if (!owner) {
    const key = m.sender + ':' + plugin.name
    const left = cooldowns.ttlLeft(key)
    if (left > 0) return m.reply(T.cooldown(Math.ceil(left / 1000)))
    cooldowns.set(key, 1, (plugin.cooldown ?? L.cooldownSec) * 1000)
  }

  // 4 · Ejecutar
  log.cmd(parsed.prefix + parsed.cmd, m.pushName || m.senderNumber, m.isGroup ? 'grupo' : 'privado')
  const user = db.user(m.sender)
  user.cmds++
  user.last = Date.now()
  if (m.pushName) user.name = m.pushName
  db.data.stats.commands++
  db.touch()

  if (B.autoRead && !m.fromMe) sock.readMessages([m.key]).catch(() => {})
  if (B.typing) sock.sendPresenceUpdate('composing', m.chat).catch(() => {})

  const ctx = {
    sock,
    m,
    plugin,
    db,
    settings,
    prefix: parsed.prefix,
    cmd: parsed.cmd,
    text: parsed.text,
    args: parsed.args,
    isOwner: owner,
    group: () => getGroup(sock, m.chat), // metadatos del grupo bajo demanda
  }

  let timer
  try {
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Tiempo agotado')), L.commandTimeoutMs)
    })
    await Promise.race([plugin.run(ctx), limit])
  } catch (e) {
    log.err(plugin.name + ':', e)
    if (B.reactOnError) m.react('❌').catch(() => {})
    await m.reply(owner ? T.error + '\n> ' + (e?.message ?? e) : T.error).catch(() => {})
  } finally {
    clearTimeout(timer)
    if (B.typing) sock.sendPresenceUpdate('paused', m.chat).catch(() => {})
  }
}
