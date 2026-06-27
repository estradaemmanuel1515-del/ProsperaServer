import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import jwt from 'jsonwebtoken'
import { Client } from '@notionhq/client'

const app = express()
app.use(cors())
app.use(express.json())

const notion = new Client({ auth: process.env.NOTION_API_KEY })
const INVESTORS_DB_ID = process.env.NOTION_INVESTORS_DB_ID
const REPORTS_DB_ID = process.env.NOTION_REPORTS_DB_ID
const JWT_SECRET = process.env.JWT_SECRET

// --- Helpers para leer propiedades de Notion ---

function getText(prop) {
  if (!prop) return ''
  if (prop.type === 'title') return prop.title.map((t) => t.plain_text).join('')
  if (prop.type === 'rich_text') return prop.rich_text.map((t) => t.plain_text).join('')
  if (prop.type === 'select') return prop.select?.name || ''
  if (prop.type === 'number') return prop.number
  return ''
}

async function getAllInvestors() {
  const results = []
  let cursor
  do {
    const res = await notion.databases.query({
      database_id: INVESTORS_DB_ID,
      start_cursor: cursor
    })
    results.push(...res.results)
    cursor = res.has_more ? res.next_cursor : undefined
  } while (cursor)
  return results
}

async function getLatestReport() {
  const res = await notion.databases.query({
    database_id: REPORTS_DB_ID,
    sorts: [{ property: 'Fecha', direction: 'descending' }],
    page_size: 10
  })
  // Busca el primer reporte que sí tenga capital registrado
  for (const page of res.results) {
    const capital = getText(page.properties['Dinero total del fondo'])
    if (capital) return page
  }
  return res.results[0]
}

// --- Rutas públicas ---

app.get('/api/public-summary', async (req, res) => {
  try {
    const report = await getLatestReport()
    const investors = await getAllInvestors()

    const capitalTotal = Number(getText(report?.properties['Dinero total del fondo'])) || 0

    res.json({
      capitalTotal,
      inversores: investors.length,
      crecimientoSemanal: 2.5, // TODO: calcular real cuando haya 2+ reportes con cifras
      mesesOperando: 6, // TODO: calcular real desde la fecha de inicio de Prospera
      tradingMensual: [
        { mes: 'Ene', porcentaje: -1.4 },
        { mes: 'Feb', porcentaje: -3.8 },
        { mes: 'Mar', porcentaje: 2.9 },
        { mes: 'Abr', porcentaje: -2.2 },
        { mes: 'May', porcentaje: 8.2 }
      ]
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Error al consultar Notion' })
  }
})

// --- Login ---

app.post('/api/login', async (req, res) => {
  try {
    const { cedula, clave } = req.body
    const investors = await getAllInvestors()

    const match = investors.find((page) => {
      const dbCedula = getText(page.properties['Cédula'])
      const dbClave = getText(page.properties['Clave de acceso web'])
      return dbCedula === cedula && dbClave === clave
    })

    if (!match) {
      return res.status(401).json({ error: 'Cédula o clave incorrecta' })
    }

    const token = jwt.sign({ pageId: match.id }, JWT_SECRET, { expiresIn: '30d' })
    res.json({ token })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Error al validar el acceso' })
  }
})

// --- Middleware de autenticación ---

function requireAuth(req, res, next) {
  const header = req.headers.authorization
  if (!header) return res.status(401).json({ error: 'No autenticado' })
  try {
    const token = header.replace('Bearer ', '')
    req.user = jwt.verify(token, JWT_SECRET)
    next()
  } catch {
    res.status(401).json({ error: 'Sesión inválida, vuelve a entrar' })
  }
}

// --- Portafolio privado ---

app.get('/api/portfolio', requireAuth, async (req, res) => {
  try {
    const page = await notion.pages.retrieve({ page_id: req.user.pageId })
    const investors = await getAllInvestors()
    const report = await getLatestReport()

    const nombre = getText(page.properties['Nombre'])
    const aportadoTotal = Number(getText(page.properties['Préstamos/Deudas'])) || 0
    const honor = getText(page.properties['Honor'])

    // Portafolio proporcional: (aporte de este inversionista / aporte total) * capital total
    const totalAportado = investors.reduce((sum, inv) => {
      return sum + (Number(getText(inv.properties['Préstamos/Deudas'])) || 0)
    }, 0)
    const capitalTotal = Number(getText(report?.properties['Dinero total del fondo'])) || 0
    const portafolio = totalAportado > 0 ? (aportadoTotal / totalAportado) * capitalTotal : 0

    res.json({
      nombre,
      portafolio,
      aportadoTotal,
      honor,
      crecimientoSemanal: 2.5, // TODO: calcular real cuando haya histórico suficiente
      movimientos: [
        // TODO: conectar con el historial real de aportes semanales cuando exista esa base
        { fecha: '15-21 jun', tipo: 'Aporte semanal', monto: 5000 },
        { fecha: '8-14 jun', tipo: 'Aporte semanal', monto: 5000 }
      ]
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Error al cargar tu portafolio' })
  }
})

// --- Solicitud de préstamo ---

app.post('/api/request-loan', requireAuth, async (req, res) => {
  try {
    const { amount, reason } = req.body
    const page = await notion.pages.retrieve({ page_id: req.user.pageId })
    const nombre = getText(page.properties['Nombre'])

    // TODO: aquí se debe disparar la notificación real a WhatsApp (vía Zapia o
    // la API de WhatsApp Business). Por ahora, queda registrado en la consola
    // del servidor para que tú lo veas en los logs de Render/Railway.
    console.log(`SOLICITUD DE PRÉSTAMO — ${nombre} pide ${amount} COP. Motivo: ${reason}`)

    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Error al enviar la solicitud' })
  }
})

const PORT = process.env.PORT || 3001
app.listen(PORT, () => console.log(`Servidor de Prospera corriendo en puerto ${PORT}`))
