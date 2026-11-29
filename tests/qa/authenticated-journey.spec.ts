import { expect, test, type Page } from '@playwright/test'
import { io, type Socket } from 'socket.io-client'
import {
  dismissOnboardingWizard,
} from '../support/auth'

const backendUrl = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:3001'
const mailpitUrl = process.env.PLAYWRIGHT_MAILPIT_URL || 'http://127.0.0.1:8025'
const realtimeUrl = process.env.PLAYWRIGHT_REALTIME_URL || 'http://127.0.0.1:3001'

function once<T>(socket: Socket, event: string, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, onEvent)
      reject(new Error(`Délai dépassé pour l'événement Socket.IO ${event}`))
    }, timeoutMs)
    const onEvent = (payload: T) => {
      clearTimeout(timeout)
      resolve(payload)
    }
    socket.once(event, onEvent)
  })
}

async function connectRealtime(accessToken: string) {
  const transports: string[] = []
  const socket = io(realtimeUrl, {
    auth: { token: accessToken },
    autoConnect: false,
    transports: ['polling', 'websocket'],
    reconnection: true,
    reconnectionDelay: 100,
  })

  socket.io.on('open', () => {
    transports.push(socket.io.engine.transport.name)
    socket.io.engine.once('upgrade', (transport) => transports.push(transport.name))
  })
  const connected = once(socket, 'connect')
  const connectionError = new Promise<never>((_, reject) => {
    socket.once('connect_error', (error) => {
      reject(new Error(`Handshake Socket.IO refusé: ${error.message}`))
    })
  })
  socket.connect()
  await Promise.race([connected, connectionError])
  await expect.poll(() => transports).toContain('websocket')
  expect(transports[0]).toBe('polling')
  return socket
}

async function dismissAuthModal(page: Page) {
  const closeButton = page.getByRole('button', { name: /^Fermer$/i })
  if (await closeButton.count()) {
    await closeButton.first().click()
    await expect(page.getByText(/Connexion rapide|On vous remet au bon endroit/i)).toHaveCount(0)
  }
}

async function publishSale(page: Page, title: string) {
  await page.goto('/deposer?type=sale')
  await dismissAuthModal(page)

  await expect(page.getByRole('heading', { name: /Décrivez votre objet/i })).toBeVisible()
  await page.getByLabel(/^Titre$/i).fill(title)
  await page.getByLabel(/^Catégorie principale$/i).selectOption({ label: 'Sports & Loisirs' })
  await page.getByLabel(/Description/i).fill('Annonce QA éphémère créée pour valider le parcours métier complet.')
  await page.getByRole('button', { name: /Continuer/i }).click()

  await expect(page.getByRole('heading', { name: /Ajoutez des photos.*recommandé/i })).toBeVisible()
  await expect(page.getByText(/Recommandé, mais facultatif/i)).toBeVisible()
  await expect(page.locator('input[type="file"]')).toHaveValue('')
  await page.getByRole('button', { name: /Continuer/i }).click()

  await expect(page.getByRole('heading', { name: /Fixez votre prix/i })).toBeVisible()
  await page.getByRole('spinbutton', { name: /Prix/i }).fill('19500')
  await page.getByRole('button', { name: /Continuer/i }).click()

  await expect(page.getByRole('heading', { name: /Où se fait la remise/i })).toBeVisible()
  await page.getByLabel(/Commune/i).selectOption({ index: 1 })
  await page.getByRole('button', { name: /Continuer/i }).click()

  await expect(page.getByRole('heading', { name: /Vérifiez et publiez/i })).toBeVisible()
  await page.getByRole('button', { name: /Publier maintenant/i }).click()
  await expect(page.getByRole('heading', { name: /Votre annonce est en ligne/i })).toBeVisible({ timeout: 20_000 })
  await page.getByRole('link', { name: /Voir la publication/i }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
}

async function waitForRegistrationEmails(request: import('@playwright/test').APIRequestContext, email: string) {
  await expect.poll(async () => {
    const response = await request.get(`${mailpitUrl}/api/v1/search`, {
      params: { query: `to:${email}` },
    })
    if (!response.ok()) return 0
    const payload = await response.json() as { total?: number; messages?: unknown[] }
    return Number(payload.total ?? payload.messages?.length ?? 0)
  }, {
    message: `les emails d'inscription destinés à ${email} doivent rester dans Mailpit`,
    timeout: 20_000,
  }).toBeGreaterThanOrEqual(2)
}

async function registerAccount(
  request: import('@playwright/test').APIRequestContext,
  email: string,
  prenom: string,
): Promise<string> {
  const registration = await request.post(`${backendUrl}/api/auth/register`, {
    data: {
      email,
      password: 'QaJourney123!',
      prenom,
      nom: 'QA',
      account_type: 'personal',
    },
  })
  const responseBody = await registration.text()
  expect(registration.status(), responseBody).toBe(201)
  const payload = JSON.parse(responseBody) as { data?: { access_token?: string; user?: unknown } }
  expect(payload.data?.access_token).toBeTruthy()
  expect(payload.data?.user).toBeTruthy()
  return payload.data?.access_token as string
}

test('inscription, publication, recherche et premier contact restent opérationnels', async ({ browser, page, request }) => {
  const suffix = `${Date.now()}-${test.info().retry}`
  const sellerEmail = `qa-seller-${suffix}@example.com`
  const buyerEmail = `qa-buyer-${suffix}@example.com`
  const title = `Vélo QA ${suffix}`
  const contactMessage = `Bonjour, test de contact QA ${suffix}`

  const buyerContext = await browser.newContext()
  const buyerPage = await buyerContext.newPage()

  const sellerAccessToken = await registerAccount(page.context().request, sellerEmail, 'Camille')
  const buyerAccessToken = await registerAccount(buyerContext.request, buyerEmail, 'Alex')
  const sellerSocket = await connectRealtime(sellerAccessToken)
  const buyerSocket = await connectRealtime(buyerAccessToken)
  await waitForRegistrationEmails(request, sellerEmail)
  await waitForRegistrationEmails(request, buyerEmail)

  await page.goto('/')
  await dismissOnboardingWizard(page)

  await publishSale(page, title)

  let conversationId = ''
  try {
    await buyerPage.goto('/')
    await dismissOnboardingWizard(buyerPage)

    await buyerPage.goto(`/annonces?q=${encodeURIComponent(title)}`)
    const result = buyerPage.getByRole('link').filter({ hasText: title }).first()
    await expect(result).toBeVisible({ timeout: 20_000 })
    await result.click()
    await expect(buyerPage.getByRole('heading', { name: title })).toBeVisible()

    await buyerPage.getByRole('button', { name: /Contacter le vendeur/i }).click()
    const contactDialog = buyerPage.getByRole('dialog', { name: /Contacter le vendeur/i })
    await contactDialog.getByRole('textbox', { name: /Votre message/i }).fill(contactMessage)
    const notificationPromise = once<{ type?: string }>(sellerSocket, 'notification')
    await contactDialog.getByRole('button', { name: /^Envoyer$/i }).click()
    await expect(buyerPage).toHaveURL(/\/messages\?conv=\d+/, { timeout: 20_000 })
    conversationId = new URL(buyerPage.url()).searchParams.get('conv') ?? ''
    expect(conversationId).toMatch(/^\d+$/)
    await expect(buyerPage.getByText(contactMessage).first()).toBeVisible()
    expect((await notificationPromise).type).toBe('new_message')

    const joinedPromise = once<{ convId?: number }>(sellerSocket, 'joined_conversation')
    sellerSocket.emit('join_conversation', conversationId)
    expect((await joinedPromise).convId).toBe(Number(conversationId))

    const liveMessage = 'Message temps réel QA reçu immédiatement'
    const liveMessagePromise = once<{ content?: string }>(sellerSocket, 'new_message')
    const sent = await buyerContext.request.post(`${backendUrl}/api/messages/conversations/${conversationId}`, {
      headers: { Authorization: `Bearer ${buyerAccessToken}` },
      data: { type: 'text', content: liveMessage },
    })
    expect(sent.status(), await sent.text()).toBe(201)
    expect((await liveMessagePromise).content).toBe(liveMessage)

    const previousSocketId = sellerSocket.id
    const reconnectPromise = once(sellerSocket, 'connect')
    sellerSocket.io.engine.close()
    await reconnectPromise
    expect(sellerSocket.id).toBeTruthy()
    expect(sellerSocket.id).not.toBe(previousSocketId)
  } finally {
    sellerSocket.disconnect()
    buyerSocket.disconnect()
    await buyerContext.close()
  }

  await page.goto(`/messages?conv=${conversationId}`)
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(contactMessage).first()).toBeVisible({ timeout: 20_000 })
})
