// ═══════════════════════════════════════════════════════════════
//  💙 HATSUNE MIKU · settings.js
//  Configuración central — todo lo que puedes tocar está aquí.
//  Powered by AJ
// ═══════════════════════════════════════════════════════════════
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const at = (...p) => path.join(ROOT, ...p)
const env = process.env
const digits = (v = '') => String(v).split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean)

// ── TU Numero Creador codigo AJ 💙 aqui tienes un ejemplo para ponerte owner
// Código de país + número, sin "+" ni espacios. Ej: '573001234567'
// (También puedes usar la variable OWNER_NUMBERS="573001234567,521...")
const OWNERS = [573001597727]

const freeze = (o) => {
  Object.values(o).forEach((v) => v && typeof v === 'object' && freeze(v))
  return Object.freeze(o)
}

export default freeze({
  // ── Identidad ──────────────────────────────────────────────
  bot: {
    name: 'Hatsune Miku',
    short: 'Miku',
    version: '1.0.0',
    credit: 'Powered by AJ',
  },

  // ── Acceso ─────────────────────────────────────────────────
  owners: [...new Set([...OWNERS, ...digits(env.OWNER_NUMBERS)])], // la cuenta del bot siempre es owner
  mode: env.BOT_MODE === 'self' ? 'self' : 'public',               // 'public' = todos · 'self' = solo owners
  prefixes: ['#', '.', '!'],
  phone: env.BOT_NUMBER || '',          // para vincular con código de 8 dígitos (sin "+")
  hotReload: false,                     // recarga plugins al guardarlos (solo para desarrollar)

  // ── Región ─────────────────────────────────────────────────
  timezone: 'America/Bogota',
  locale: 'es-CO',

  // ── Comportamiento ─────────────────────────────────────────
  behavior: {
    autoRead: true,           // marca como leídos los comandos
    typing: true,             // muestra "escribiendo…" mientras procesa
    markOnline: false,        // false = sigues recibiendo notificaciones en tu teléfono
    antiCall: true,           // rechaza llamadas automáticamente
    selfCommands: true,       // el dueño puede usar comandos desde la cuenta del bot
    replyUnknown: true,       // avisa de comandos inexistentes (solo en privado)
    reactOnError: true,       // reacciona con ❌ si un comando falla
    ignoreOlderThanSec: 60,   // ignora mensajes viejos que llegan al reconectar
  },

  // ── Límites y anti-baneo ───────────────────────────────────
  limits: {
    cooldownSec: 3,           // espera por defecto entre usos del mismo comando
    perMinute: 20,            // comandos máximos por usuario por minuto
    maxConcurrent: 15,        // comandos corriendo a la vez
    commandTimeoutMs: 60_000, // tiempo máximo por comando
    sendGapMs: 350,           // pausa mínima entre mensajes enviados
    maxReconnects: 20,        // intentos seguidos antes de rendirse
  },

  // ── Mantenimiento ──────────────────────────────────────────
  maintenance: {
    everyMin: 10,             // cada cuánto limpiar
    tmpMaxAgeMin: 30,         // borra de /tmp lo más viejo que esto
    memWarnMB: 450,           // avisa si la RAM supera este valor
    gc: true,                 // libera memoria (con: npm run optimized)
  },

  // ── Canal de WhatsApp (opcional) ───────────────────────────
  channel: {
    jid: env.NEWSLETTER_JID || '',    // ej: '120363...@newsletter'
    name: env.NEWSLETTER_NAME || '',
  },

  // ── Rutas ──────────────────────────────────────────────────
  paths: {
    session: at('session'),
    database: at('database', 'miku.json'),
    tmp: at('tmp'),
    banner: at('assets', 'miku.jpg'),  // imagen del menú (opcional)
  },

  // ── Textos ─────────────────────────────────────────────────
  text: {
    ownerOnly: '💙 Ese comando es solo para mi creador.',
    groupOnly: '💙 Ese comando solo funciona en grupos.',
    privateOnly: '💙 Ese comando solo funciona en privado.',
    adminOnly: '💙 Necesitas ser admin del grupo para usar eso.',
    botAdmin: '💙 Necesito ser admin del grupo para hacer eso.',
    spam: '⏳ Vas muy rápido, cantante. Respira un momento.',
    error: '💥 Algo desafinó… inténtalo de nuevo.',
    cooldown: (s) => '🎤 Descansa la voz, espera *' + s + 's* para repetir ese comando.',
    unknown: (prefix, cmd) => '🎶 No conozco *' + prefix + cmd + '*. Usa *' + prefix + 'menu*.',
  },
})
