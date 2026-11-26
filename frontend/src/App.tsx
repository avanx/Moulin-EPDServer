import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Database, FileUp, Globe2, KeyRound, LayoutDashboard, LogOut, Monitor, Package, Pencil, Plus, RefreshCw, Save, Server, Settings2, Trash2, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link, Redirect, Route, Switch, useLocation } from 'wouter'
import { api, login, logout, restoreSession } from './api'
import type { AuthUser, ColorMode, ManagedUser, PanelLayout, Screen, ScreenDocument } from './api'
import DataSourcesPage from './components/data-sources/DataSourcesPage'
import EditorPage from './components/editor/EditorPage'
import PluginMarketplacePage from './components/plugins/PluginMarketplacePage'
import ColorModeBadge from './components/ColorModeBadge'
import { colorModeOptions, layoutAllowed, panelLayoutOptions, screenPresets } from './screen-modes'
import { sha256Hex } from './sha256'
import './App.css'

const queryClient = new QueryClient()

const AuthContext = createContext<AuthUser>({ username: '', role: 'user' })

function useAuth(): AuthUser {
  return useContext(AuthContext)
}

/** Clipboard API needs a secure context; fall back for plain HTTP LAN access. */
async function copyText(value: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // continue to legacy fallback
    }
  }
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(textarea)
  if (!ok) throw new Error('Copy failed')
}

function Button({ children, variant = 'default', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'outline' | 'danger' }) {
  return <button className={`button ${variant}`} {...props}>{children}</button>
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small className="field-hint">{hint}</small>}</label>
}

function LoginPage({ onLogin }: { onLogin: (user: AuthUser) => void }) {
  const { t } = useTranslation()
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    try {
      onLogin(await login(String(form.get('username')), String(form.get('password'))))
    } catch (reason) { setError(String(reason)) }
  }
  return <main className="login-page"><form className="card login-card" onSubmit={submit}>
    <div className="brand-mark"><img src="/logo.png" alt="" /></div>
    <h1>{t('appName')}</h1><p className="muted">Fastify · ESP32 · E-Paper</p>
    <Field label={t('username')}><input name="username" defaultValue="admin" autoComplete="username" /></Field>
    <Field label={t('password')}><input name="password" type="password" autoComplete="current-password" /></Field>
    {error && <p className="error">{error}</p>}
    <Button type="submit">{t('login')}</Button>
  </form></main>
}

function Shell({ children }: { children: React.ReactNode }) {
  const { t, i18n } = useTranslation()
  const [, navigate] = useLocation()
  const { role } = useAuth()
  const links: Array<readonly [string, string, typeof Server]> = [
    ['/system', t('systemInfo'), Server],
    ['/', t('screens'), LayoutDashboard],
    ...(role === 'admin' ? [['/plugins', t('pluginMarketplace'), Package] as const] : []),
    ['/simulator', t('simulator'), Monitor],
    ['/data-sources', t('dataSources'), Database],
    ['/secrets', t('secrets'), KeyRound],
    ...(role === 'admin' ? [['/system/users', t('users'), Users] as const] : []),
  ]
  return <div className="app-shell">
    <aside><div className="sidebar-brand"><span className="brand-mark"><img src="/logo.png" alt="" /></span><b>{t('appName')}</b></div>
      <nav>{links.map(([href, label, Icon]) => <Link key={href} href={href}><Icon size={17} />{label}</Link>)}</nav>
      <div className="sidebar-bottom">
        <label className="language-select">
          <Globe2 size={17} aria-hidden="true" />
          <span className="sr-only">{t('language')}</span>
          <select
            aria-label={t('language')}
            value={i18n.resolvedLanguage || i18n.language}
            onChange={event => {
              const language = event.target.value
              void i18n.changeLanguage(language)
              localStorage.setItem('epd-language', language)
            }}
          >
            <option value="zh-CN">简体中文</option>
            <option value="en">English</option>
          </select>
        </label>
        <Button variant="outline" onClick={async () => { await logout(); navigate('/login'); location.reload() }}><LogOut size={16} />{t('logout')}</Button>
      </div>
    </aside><section className="content">{children}</section>
  </div>
}

function ScreenForm({ close }: { close: () => void }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const create = useMutation({
    mutationFn: (body: object) => api<Screen>('/api/v1/admin/screens', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => { client.invalidateQueries({ queryKey: ['screens'] }); close() },
  })
  const [frame, setFrame] = useState<{ width: number; height: number; color_mode: ColorMode; panel_layout: PanelLayout | '' }>({ width: 800, height: 480, color_mode: 'bw', panel_layout: '' })
  const preset = screenPresets.find(item => item.width === frame.width && item.height === frame.height && item.color_mode === frame.color_mode && item.panel_layout === frame.panel_layout)?.id ?? ''
  function applyPreset(id: string) {
    const item = screenPresets.find(value => value.id === id)
    if (item) setFrame({ width: item.width, height: item.height, color_mode: item.color_mode, panel_layout: item.panel_layout })
  }
  function setColorMode(color_mode: ColorMode) {
    setFrame(value => ({ ...value, color_mode, panel_layout: value.panel_layout && !layoutAllowed(color_mode, value.panel_layout) ? '' : value.panel_layout }))
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const f = new FormData(event.currentTarget)
    create.mutate({ name: f.get('name'), ...frame, refresh_seconds: Number(f.get('interval')), panel_latency_seconds: Number(f.get('panel_latency')), enabled: true })
  }
  return <div className="dialog-backdrop"><form className="card dialog" onSubmit={submit}><h2>{t('createScreen')}</h2>
    <Field label={t('name')}><input name="name" required defaultValue="EPD Display" /></Field>
    <Field label={t('screenPreset')} hint={t('screenPresetHint')}><select value={preset} onChange={event => applyPreset(event.target.value)}><option value="">{t('screenPresetCustom')}</option>{screenPresets.map(item => <option key={item.id} value={item.id}>{t(item.labelKey)}</option>)}</select></Field>
    <div className="grid-2"><Field label="Width"><input name="width" type="number" min="16" max="4096" required value={frame.width} onChange={event => setFrame(value => ({ ...value, width: Number(event.target.value) }))} /></Field><Field label="Height"><input name="height" type="number" min="16" max="4096" required value={frame.height} onChange={event => setFrame(value => ({ ...value, height: Number(event.target.value) }))} /></Field></div>
    <Field label={t('color')}><select name="color" value={frame.color_mode} onChange={event => setColorMode(event.target.value as ColorMode)}>{colorModeOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
    <Field label={t('panelLayout')} hint={frame.color_mode === 'bwr' ? t('panelLayoutBwrHint') : undefined}><select name="panel_layout" required value={frame.panel_layout} onChange={event => setFrame(value => ({ ...value, panel_layout: event.target.value as PanelLayout }))}><option value="" disabled>{t('selectPanelLayout')}</option>{panelLayoutOptions.filter(item => layoutAllowed(frame.color_mode, item.value)).map(item => <option key={item.value} value={item.value}>{t(item.labelKey)}</option>)}</select></Field>
    <Field label={t('interval')}><input name="interval" type="number" min="2" defaultValue="900" /></Field>
    <Field label={t('panelLatency')} hint={t('panelLatencyHint')}><input name="panel_latency" type="number" min="0" max="86400" defaultValue="0" /></Field>
    {create.error && <p className="error">{String(create.error)}</p>}
    <div className="dialog-actions"><Button type="button" variant="outline" onClick={close}>{t('cancel')}</Button><Button type="submit">{t('save')}</Button></div>
  </form></div>
}

function ScreenThumb({ screen }: { screen: Screen }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState('')
  const snapshotId = screen.current_snapshot_id
  const showFrame = Boolean(snapshotId) && failed !== snapshotId
  return <div className={`screen-thumb ${showFrame ? 'has-frame' : 'empty-frame'}`}>
    {showFrame
      ? <img className="screen-thumb-frame" src={`/api/v1/admin/screens/${screen.id}/preview?mode=device&v=${snapshotId}`} alt={screen.name} loading="lazy" onError={() => setFailed(snapshotId ?? '')} />
      : <div className="screen-thumb-placeholder" title={t('noSnapshotYet')}><span className="brand-mark"><img src="/logo.png" alt="" /></span></div>}
    <ColorModeBadge mode={screen.color_mode} className="screen-thumb-badge" />
  </div>
}

function ScreensPage() {
  const { t } = useTranslation()
  const [, navigate] = useLocation()
  const isAdmin = useAuth().role === 'admin'
  const [open, setOpen] = useState(false)
  const [shownKey, setShownKey] = useState('')
  const [keyCopied, setKeyCopied] = useState(false)
  const [importError, setImportError] = useState('')
  const [copiedScreenId, setCopiedScreenId] = useState('')
  const importRef = useRef<HTMLInputElement>(null)
  const copyTimer = useRef<number>(undefined)
  const client = useQueryClient()
  const { data = [], isLoading } = useQuery({ queryKey: ['screens'], queryFn: () => api<Screen[]>('/api/v1/admin/screens') })
  useEffect(() => () => window.clearTimeout(copyTimer.current), [])
  async function copyScreenId(id: string) {
    try {
      await copyText(id)
      setCopiedScreenId(id)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopiedScreenId(''), 2000)
    } catch {
      // keep silent if both clipboard paths fail
    }
  }
  async function generateKey(id: string) {
    const result = await api<{ api_key: string }>(`/api/v1/admin/screens/${id}/keys`, { method: 'POST' })
    setShownKey(result.api_key)
    try {
      await copyText(result.api_key)
      setKeyCopied(true)
    } catch {
      setKeyCopied(false)
    }
  }
  async function importScreen(file: File) {
    setImportError('')
    try {
      const document = JSON.parse(await file.text()) as ScreenDocument
      const created = await api<Screen>('/api/v1/admin/screens/import', {
        method: 'POST',
        body: JSON.stringify(document),
      })
      await client.invalidateQueries({ queryKey: ['screens'] })
      navigate(`/screens/${created.id}`)
    } catch (reason) {
      setImportError(String(reason))
    } finally {
      if (importRef.current) importRef.current.value = ''
    }
  }
  return <><header className="page-header"><div><h1>{t('screens')}</h1><p className="muted">Manage display profiles and immutable render snapshots.</p></div><div className="screen-actions"><input ref={importRef} className="sr-only" type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (file) void importScreen(file) }} /><Button variant="outline" onClick={() => importRef.current?.click()}><FileUp size={16} />{t('importScreen')}</Button><Button onClick={() => setOpen(true)}><Plus size={16} />{t('createScreen')}</Button></div></header>
    {importError && <p className="error">{importError}</p>}
    {shownKey && <div className="notice"><b>{t(keyCopied ? 'keyCopiedAutomatically' : 'copyKeyNow')}</b><code>{shownKey}</code><Button variant="outline" onClick={async () => { try { await copyText(shownKey); setKeyCopied(true) } catch { setKeyCopied(false) } }}><Copy size={16} />{t('copy')}</Button></div>}
    <div className="screen-grid">{!isLoading && !data.length && <div className="empty card">{t('noScreens')}</div>}{data.map(screen => <article className="card screen-card" key={screen.id}>
      <ScreenThumb screen={screen} />
      <div><h3>{screen.name}</h3><p className="muted">{screen.width} × {screen.height} · {screen.refresh_seconds}s{screen.silent_enabled ? ` · ${t('silentTime')} ${screen.silent_schedule ? t('silentWeeklyBadge') : `${screen.silent_start}–${screen.silent_end}`}` : ''}{isAdmin && screen.owner_username ? ` · ${t('owner')}: ${screen.owner_username}` : ''}</p><button className="screen-id-copy" type="button" onClick={() => void copyScreenId(screen.id)} title={t('copyScreenId')}><span>{t('screenId')}</span><code>{screen.id}</code><Copy size={13} /></button></div>
      <div className="screen-actions"><Link className="button default" href={`/screens/${screen.id}`}><Settings2 size={16} />{t('editor')}</Link><Button variant="outline" onClick={() => generateKey(screen.id)}><KeyRound size={16} />{t('createKey')}</Button></div>
    </article>)}</div>{copiedScreenId && <div className="toast">{t('screenIdCopied')}</div>}{open && <ScreenForm close={() => setOpen(false)} />}</>
}

type StoredSecret = { id: string; name: string; purpose: string; updated_at: string; disabled_reason?: string | null }

function extractCursorSessionToken(input: string) {
  const match = input.match(/\bWorkosCursorSessionToken\s*=\s*([^;\s'"\\]+)/i)
  if (!match?.[1]) return ''
  return match[1].replace(/\^%\^/g, '%').replace(/\^%/g, '%')
}

function purposeLabelKey(purpose: string): string {
  if (purpose === 'cursor_session') return 'purposeCursorSession'
  if (purpose === 'qweather_jwt') return 'purposeQweatherJwt'
  if (purpose === 'claude_oauth') return 'purposeClaudeOauth'
  if (purpose === 'antigravity_oauth') return 'purposeAntigravityOauth'
  return 'purposeGeneralKey'
}

const defaultSecretNames = new Set(['general-key', 'cursor-session', 'qweather-ed25519', 'claude-oauth', 'antigravity-oauth'])

function defaultSecretName(purpose: string): string {
  if (purpose === 'qweather_jwt') return 'qweather-ed25519'
  if (purpose === 'cursor_session') return 'cursor-session'
  if (purpose === 'claude_oauth') return 'claude-oauth'
  if (purpose === 'antigravity_oauth') return 'antigravity-oauth'
  return 'general-key'
}

function expiredSecretMessageKey(purpose: string): string {
  if (purpose === 'claude_oauth') return 'claudeSessionExpired'
  if (purpose === 'antigravity_oauth') return 'antigravitySessionExpired'
  return 'cursorSessionExpired'
}

function CurlTokenImport({ onToken }: { onToken: (token: string) => void }) {
  const { t } = useTranslation()
  const [curl, setCurl] = useState('')
  const [found, setFound] = useState(false)

  function parse(value: string) {
    setCurl(value)
    const token = extractCursorSessionToken(value)
    setFound(Boolean(token))
    if (token) onToken(token)
  }

  return <div className="curl-import">
    <Field label={t('curlImportLabel')}>
      <textarea
        rows={5}
        value={curl}
        onChange={event => parse(event.target.value)}
        placeholder={t('curlImportPlaceholder')}
        spellCheck={false}
      />
    </Field>
    {curl && <small className={found ? 'success' : 'error'}>
      {t(found ? 'curlTokenFound' : 'curlTokenNotFound')}
    </small>}
  </div>
}

function QWeatherKeyPairPanel({
  onPrivateKey,
  publicKey,
  onPublicKey,
}: {
  onPrivateKey: (value: string) => void
  publicKey: string
  onPublicKey: (value: string) => void
}) {
  const { t } = useTranslation()
  const [error, setError] = useState('')
  const [copyNotice, setCopyNotice] = useState(false)
  const generate = useMutation({
    mutationFn: () => api<{ privateKey: string; publicKey: string }>('/api/v1/admin/secrets/qweather/keypair', { method: 'POST' }),
    onSuccess: (data) => {
      setError('')
      onPrivateKey(data.privateKey)
      onPublicKey(data.publicKey)
    },
    onError: (reason) => setError(String(reason)),
  })

  return <div className="curl-import qweather-keypair">
    <p className="muted">{t('qweatherKeyHint')}</p>
    <Button type="button" variant="outline" disabled={generate.isPending} onClick={() => generate.mutate()}>
      <KeyRound size={16} />{generate.isPending ? t('generatingQWeatherKey') : t('generateQWeatherKey')}
    </Button>
    {error && <p className="error">{error}</p>}
    {publicKey && <>
      <small className="success">{t('qweatherPrivateKeyReady')}</small>
      <Field label={t('qweatherPublicKey')}>
        <textarea rows={5} readOnly value={publicKey} spellCheck={false} />
      </Field>
      <Button type="button" variant="outline" onClick={async () => {
        try {
          await copyText(publicKey)
          setCopyNotice(true)
          window.setTimeout(() => setCopyNotice(false), 2000)
        } catch {
          setCopyNotice(false)
        }
      }}><Copy size={16} />{copyNotice ? t('qweatherPublicKeyCopied') : t('copy')}</Button>
    </>}
  </div>
}

function OAuthSecretPanel({
  provider,
  onCredentials,
}: {
  provider: 'claude' | 'antigravity'
  onCredentials: (value: string) => void
}) {
  const { t } = useTranslation()
  const [authorizationUrl, setAuthorizationUrl] = useState('')
  const [state, setAuthState] = useState('')
  const [callbackUrl, setCallbackUrl] = useState('')
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [copied, setCopied] = useState(false)
  const hintKey = provider === 'antigravity' ? 'antigravityOAuthHint' : 'claudeOAuthHint'
  const callbackPlaceholderKey = provider === 'antigravity' ? 'antigravityCallbackPlaceholder' : 'claudeCallbackPlaceholder'
  const authorize = useMutation({
    mutationFn: () => api<{ authorizationUrl: string; state: string }>(`/api/v1/admin/secrets/${provider}/authorize`, { method: 'POST' }),
    onSuccess: (data) => {
      setError('')
      setReady(false)
      setCopied(false)
      setCallbackUrl('')
      setAuthorizationUrl(data.authorizationUrl)
      setAuthState(data.state)
    },
    onError: (reason) => setError(String(reason)),
  })
  const exchange = useMutation({
    mutationFn: () => api<{ value: string }>(`/api/v1/admin/secrets/${provider}/token`, {
      method: 'POST',
      body: JSON.stringify({ callbackUrl, state }),
    }),
    onSuccess: (data) => {
      setError('')
      setReady(true)
      onCredentials(data.value)
    },
    onError: (reason) => {
      setReady(false)
      setError(String(reason))
    },
  })

  return <div className="curl-import">
    <p className="muted">{t(hintKey)}</p>
    <Button type="button" variant="outline" disabled={authorize.isPending} onClick={() => authorize.mutate()}>
      <KeyRound size={16} />{authorize.isPending ? t('claudeStartingAuth') : t('claudeStartAuth')}
    </Button>
    {authorizationUrl && <>
      <Field label={t('claudeAuthUrl')}>
        <textarea rows={4} readOnly value={authorizationUrl} spellCheck={false} />
      </Field>
      <Button type="button" variant="outline" onClick={async () => {
        try {
          await copyText(authorizationUrl)
          setCopied(true)
          window.setTimeout(() => setCopied(false), 2000)
        } catch {
          setCopied(false)
        }
      }}><Copy size={16} />{copied ? t('claudeAuthUrlCopied') : t('claudeCopyAuthUrl')}</Button>
      <Button type="button" variant="outline" onClick={() => window.open(authorizationUrl, '_blank', 'noopener,noreferrer')}>
        {t('claudeOpenAuth')}
      </Button>
      <Field label={t('claudeCallbackLabel')}>
        <textarea
          rows={3}
          value={callbackUrl}
          onChange={event => setCallbackUrl(event.target.value)}
          placeholder={t(callbackPlaceholderKey)}
          spellCheck={false}
        />
      </Field>
      <Button type="button" variant="outline" disabled={!callbackUrl.trim() || !state || exchange.isPending} onClick={() => exchange.mutate()}>
        {exchange.isPending ? t('claudeExchanging') : t('claudeExchange')}
      </Button>
    </>}
    {ready && <small className="success">{t('claudeCredentialsReady')}</small>}
    {error && <p className="error">{error}</p>}
  </div>
}

function QWeatherPublicKeyDialog({ secret, close }: { secret: StoredSecret; close: () => void }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const query = useQuery({
    queryKey: ['secret-public-key', secret.id],
    queryFn: () => api<{ publicKey: string }>(`/api/v1/admin/secrets/${secret.id}/public-key`),
  })
  return <div className="dialog-backdrop" onClick={close}>
    <div className="card dialog" onClick={event => event.stopPropagation()}>
      <h2>{t('qweatherPublicKeyTitle')}</h2>
      <p className="muted">{secret.name}</p>
      {query.isLoading && <p className="muted">{t('loadingPublicKey')}</p>}
      {query.error && <p className="error">{String(query.error)}</p>}
      {query.data && <>
        <Field label={t('qweatherPublicKey')}>
          <textarea rows={6} readOnly value={query.data.publicKey} spellCheck={false} />
        </Field>
        <div className="dialog-actions">
          <Button type="button" variant="outline" onClick={close}>{t('close')}</Button>
          <Button type="button" onClick={async () => {
            try {
              await copyText(query.data.publicKey)
              setCopied(true)
              window.setTimeout(() => setCopied(false), 2000)
            } catch {
              setCopied(false)
            }
          }}><Copy size={16} />{copied ? t('qweatherPublicKeyCopied') : t('copy')}</Button>
        </div>
      </>}
      {!query.data && !query.isLoading && <div className="dialog-actions"><Button type="button" variant="outline" onClick={close}>{t('close')}</Button></div>}
    </div>
  </div>
}

function SecretUpdateDialog({ secret, close }: { secret: StoredSecret; close: () => void }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [value, setValue] = useState('')
  const [publicKey, setPublicKey] = useState('')
  const update = useMutation({
    mutationFn: (value: string) => api('/api/v1/admin/secrets', {
      method: 'POST',
      body: JSON.stringify({ name: secret.name, purpose: secret.purpose, value }),
    }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['secrets'] })
      client.invalidateQueries({ queryKey: ['provider-status'] })
      client.invalidateQueries({ queryKey: ['secret-public-key', secret.id] })
      close()
    },
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    update.mutate(value)
  }
  return <div className="dialog-backdrop"><form className="card dialog" onSubmit={submit}>
    <h2>{t('updateSecret')}</h2>
    <p className="muted">{secret.name}</p>
    {secret.purpose === 'cursor_session' && <CurlTokenImport onToken={setValue} />}
    {secret.purpose === 'qweather_jwt' && <QWeatherKeyPairPanel onPrivateKey={setValue} publicKey={publicKey} onPublicKey={setPublicKey} />}
    {secret.purpose === 'claude_oauth' && <OAuthSecretPanel provider="claude" onCredentials={setValue} />}
    {secret.purpose === 'antigravity_oauth' && <OAuthSecretPanel provider="antigravity" onCredentials={setValue} />}
    <Field label={t('newSecretValue')}><textarea name="value" rows={7} autoFocus required value={value} onChange={event => setValue(event.target.value)} placeholder={t('pasteNewSecret')} /></Field>
    {update.error && <p className="error">{String(update.error)}</p>}
    <div className="dialog-actions"><Button type="button" variant="outline" onClick={close}>{t('cancel')}</Button><Button type="submit" disabled={update.isPending}><Save size={16} />{update.isPending ? t('updating') : t('update')}</Button></div>
  </form></div>
}

function SecretsPage() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [editingSecret, setEditingSecret] = useState<StoredSecret>()
  const [publicKeySecret, setPublicKeySecret] = useState<StoredSecret>()
  const [copyNotice, setCopyNotice] = useState('')
  const copyNoticeTimer = useRef<number | undefined>(undefined)
  const [purpose, setPurpose] = useState('general_key')
  const [name, setName] = useState('general-key')
  const [secretValue, setSecretValue] = useState('')
  const [publicKey, setPublicKey] = useState('')
  const [importReset, setImportReset] = useState(0)
  const { data = [] } = useQuery({ queryKey: ['secrets'], queryFn: () => api<StoredSecret[]>('/api/v1/admin/secrets') })
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/v1/admin/secrets/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['secrets'] })
      client.invalidateQueries({ queryKey: ['provider-status'] })
    },
  })
  useEffect(() => () => window.clearTimeout(copyNoticeTimer.current), [])
  function changePurpose(next: string) {
    setPurpose(next)
    setSecretValue('')
    setPublicKey('')
    setImportReset(value => value + 1)
    if (defaultSecretNames.has(name)) setName(defaultSecretName(next))
  }
  async function copySecret(value: string, message: string) {
    try {
      await copyText(value)
      setCopyNotice(message)
      window.clearTimeout(copyNoticeTimer.current)
      copyNoticeTimer.current = window.setTimeout(() => setCopyNotice(''), 2000)
    } catch {
      // keep silent if both clipboard paths fail
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await api('/api/v1/admin/secrets', { method: 'POST', body: JSON.stringify({ name, purpose, value: secretValue }) })
    setPurpose('general_key')
    setName('general-key')
    setSecretValue('')
    setPublicKey('')
    setImportReset(value => value + 1)
    await client.invalidateQueries({ queryKey: ['secrets'] })
  }
  return <>
    <header className="page-header"><div><h1>{t('secrets')}</h1><p className="muted">{t('tokenHint')}</p></div></header>
    <div className="two-column">
      <form className="card form-card" onSubmit={submit}>
        <Field label={t('name')}><input name="name" value={name} onChange={event => setName(event.target.value)} required /></Field>
        <Field label={t('purpose')}>
          <select name="purpose" value={purpose} onChange={event => changePurpose(event.target.value)}>
            <option value="general_key">{t('purposeGeneralKey')}</option>
            <option value="cursor_session">{t('purposeCursorSession')}</option>
            <option value="qweather_jwt">{t('purposeQweatherJwt')}</option>
            <option value="claude_oauth">{t('purposeClaudeOauth')}</option>
            <option value="antigravity_oauth">{t('purposeAntigravityOauth')}</option>
          </select>
        </Field>
        {purpose === 'cursor_session' && <CurlTokenImport key={importReset} onToken={setSecretValue} />}
        {purpose === 'qweather_jwt' && <QWeatherKeyPairPanel key={importReset} onPrivateKey={setSecretValue} publicKey={publicKey} onPublicKey={setPublicKey} />}
        {purpose === 'claude_oauth' && <OAuthSecretPanel key={`claude-${importReset}`} provider="claude" onCredentials={setSecretValue} />}
        {purpose === 'antigravity_oauth' && <OAuthSecretPanel key={`antigravity-${importReset}`} provider="antigravity" onCredentials={setSecretValue} />}
        <Field label={t('secretValue')}>
          <textarea name="value" rows={5} required value={secretValue} onChange={event => setSecretValue(event.target.value)} spellCheck={false} />
        </Field>
        <Button type="submit"><Save size={16} />{t('save')}</Button>
      </form>
      <div className="card">
        <h3>{t('storedSecrets')}</h3>
        {data.map(secret => <div className="secret-row stored-secret-row" key={secret.id}>
          <KeyRound size={16} />
          <div className="secret-details">
            <button type="button" className="secret-copy" title={t('copySecretName')} onClick={() => void copySecret(secret.name, t('secretNameCopied'))}><b>{secret.name}</b></button>
            <p>{t(purposeLabelKey(secret.purpose))} · ID: <button type="button" className="secret-copy secret-id" title={t('copySecretId')} onClick={() => void copySecret(secret.id, t('secretIdCopied'))}>{secret.id}</button> · {new Date(secret.updated_at).toLocaleString()}</p>
            {secret.disabled_reason === 'token_expired' && <p className="error">{t(expiredSecretMessageKey(secret.purpose))}</p>}
          </div>
          <div className="secret-actions">
            {secret.purpose === 'qweather_jwt' && <Button type="button" variant="outline" onClick={() => setPublicKeySecret(secret)}><KeyRound size={15} />{t('viewPublicKey')}</Button>}
            <Button type="button" variant="outline" onClick={() => setEditingSecret(secret)}><Pencil size={15} />{t('update')}</Button>
            <Button type="button" variant="danger" disabled={remove.isPending} onClick={() => { if (window.confirm(t('deleteSecretConfirm', { name: secret.name }))) remove.mutate(secret.id) }}><Trash2 size={15} />{t('delete')}</Button>
          </div>
        </div>)}
        {remove.error && <p className="error">{String(remove.error)}</p>}
      </div>
    </div>
    {copyNotice && <div className="toast" role="status">{copyNotice}</div>}
    {editingSecret && <SecretUpdateDialog secret={editingSecret} close={() => setEditingSecret(undefined)} />}
    {publicKeySecret && <QWeatherPublicKeyDialog secret={publicKeySecret} close={() => setPublicKeySecret(undefined)} />}
  </>
}

type ProviderState = { cacheKey: string; lastSuccessAt?: string; lastError?: string }
type SystemHealth = { status: string; database: string; scheduler: boolean; version: string; gitSha?: string; buildTime?: string }
type SecurityInfo = { adminUsername: string; role: AuthUser['role']; masterKeyConfigured: boolean }

function formatBuildVersion(health: SystemHealth): string {
  const parts = [health.version]
  if (health.gitSha) parts.push(health.gitSha)
  if (health.buildTime) parts.push(health.buildTime)
  return parts.join(' · ')
}

function SystemInfoPage() {
  const { t } = useTranslation()
  const [, navigate] = useLocation()
  const isAdmin = useAuth().role === 'admin'
  const health = useQuery({ queryKey: ['system-health'], queryFn: () => api<SystemHealth>('/health') })
  const providers = useQuery({
    queryKey: ['provider-status'],
    queryFn: () => api<ProviderState[]>('/api/v1/admin/providers/status'),
    enabled: isAdmin,
  })

  return <><header className="page-header"><div><h1>{t('systemInfo')}</h1><p className="muted">{t('systemInfoHint')}</p></div><Button variant="outline" onClick={() => { void health.refetch(); void providers.refetch() }}><RefreshCw size={16} />{t('refresh')}</Button></header>
    <div className="two-column">
      <section className="card"><h3>{t('serviceStatus')}</h3>{health.error && <p className="error">{String(health.error)}</p>}{health.data && <>
        <div className="secret-row"><Server size={16} /><div><b>{t('buildVersion')}</b><p>{formatBuildVersion(health.data)}</p></div></div>
        <div className="secret-row"><Server size={16} /><div><b>{t('server')}</b><p>{health.data.status}</p></div></div>
        <div className="secret-row"><Server size={16} /><div><b>{t('database')}</b><p>{health.data.database}</p></div></div>
        <div className="secret-row"><RefreshCw size={16} /><div><b>{t('scheduler')}</b><p>{health.data.scheduler ? t('running') : t('stopped')}</p></div></div>
      </>}</section>
      {isAdmin && <section className="card"><h3>{t('providerStatus')}</h3>{providers.error && <p className="error">{String(providers.error)}</p>}{providers.data?.map(state => <div className="secret-row" key={state.cacheKey}><RefreshCw size={16} /><div><b>{state.cacheKey}</b><p>{state.lastError ? `${t('providerError')}: ${state.lastError}` : `${t('lastSuccess')}: ${state.lastSuccessAt ? new Date(state.lastSuccessAt).toLocaleString() : t('never')}`}</p></div></div>)}</section>}
    </div>
    <section className="card" style={{ marginTop: 16 }}>
      <h3>{t('accountSecurity')}</h3>
      <p className="muted">{t(isAdmin ? 'accountSecurityHint' : 'accountPasswordHint')}</p>
      <Button variant="outline" onClick={() => navigate('/system/account')}><Settings2 size={16} />{t(isAdmin ? 'editAccount' : 'editPassword')}</Button>
    </section>
    {isAdmin && <section className="card" style={{ marginTop: 16 }}>
      <h3>{t('users')}</h3>
      <p className="muted">{t('usersHint')}</p>
      <Button variant="outline" onClick={() => navigate('/system/users')}><Users size={16} />{t('manageUsers')}</Button>
    </section>}
  </>
}

function AccountSecurityPage() {
  const { t } = useTranslation()
  const [, navigate] = useLocation()
  const queryClient = useQueryClient()
  const isAdmin = useAuth().role === 'admin'
  const security = useQuery({ queryKey: ['security'], queryFn: () => api<SecurityInfo>('/api/v1/admin/security') })
  const [currentPassword, setCurrentPassword] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [securityMessage, setSecurityMessage] = useState('')
  const [securityError, setSecurityError] = useState('')

  useEffect(() => {
    if (security.data?.adminUsername) setNewUsername(security.data.adminUsername)
  }, [security.data?.adminUsername])

  const saveAccount = useMutation({
    mutationFn: () => api<SecurityInfo>('/api/v1/admin/security', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword,
        ...(isAdmin ? { adminUsername: newUsername } : {}),
        ...(newPassword ? { newPassword, confirmPassword } : {}),
      }),
    }),
    onSuccess: (data) => {
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setSecurityError('')
      setSecurityMessage(t('accountUpdated'))
      setNewUsername(data.adminUsername)
      void queryClient.invalidateQueries({ queryKey: ['security'] })
    },
    onError: (reason) => {
      setSecurityMessage('')
      setSecurityError(String(reason))
    },
  })

  return <>
    <header className="page-header">
      <div>
        <h1>{t('accountSecurity')}</h1>
        <p className="muted">{t(isAdmin ? 'accountSecurityHint' : 'accountPasswordHint')}</p>
      </div>
      <Button variant="outline" onClick={() => navigate('/system')}>{t('backToSystem')}</Button>
    </header>
    <section className="card form-card">
      {security.error && <p className="error">{String(security.error)}</p>}
      <form onSubmit={event => { event.preventDefault(); setSecurityMessage(''); setSecurityError(''); saveAccount.mutate() }}>
        <Field label={t('currentPassword')}><input type="password" autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} required /></Field>
        {isAdmin && <Field label={t('newUsername')}><input autoComplete="username" value={newUsername} onChange={e => setNewUsername(e.target.value)} required /></Field>}
        <Field label={t('newPassword')}><input type="password" autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder={t('passwordOptionalHint')} /></Field>
        <Field label={t('confirmPassword')}><input type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} /></Field>
        {securityMessage && <p className="muted">{securityMessage}</p>}
        {securityError && <p className="error">{securityError}</p>}
        <Button type="submit" disabled={saveAccount.isPending}><Save size={16} />{t('saveAccount')}</Button>
      </form>
    </section>
  </>
}

function UserForm({ close }: { close: () => void }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: () => api<ManagedUser>('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['users'] }); close() },
    onError: reason => setError(String(reason)),
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (password !== confirmPassword) { setError(t('passwordMismatch')); return }
    create.mutate()
  }
  return <div className="dialog-backdrop"><form className="card dialog" onSubmit={submit}>
    <h2>{t('createUser')}</h2>
    <p className="muted">{t('createUserHint')}</p>
    <Field label={t('username')}><input autoComplete="off" value={username} onChange={event => setUsername(event.target.value)} required /></Field>
    <Field label={t('password')}><input type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} required /></Field>
    <Field label={t('confirmPassword')}><input type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} required /></Field>
    {error && <p className="error">{error}</p>}
    <div className="dialog-actions">
      <Button type="button" variant="outline" onClick={close}>{t('cancel')}</Button>
      <Button type="submit" disabled={create.isPending}><Save size={16} />{t('save')}</Button>
    </div>
  </form></div>
}

function UsersPage() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { username } = useAuth()
  const [open, setOpen] = useState(false)
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<ManagedUser[]>('/api/v1/admin/users') })
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/v1/admin/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['users'] })
      void client.invalidateQueries({ queryKey: ['screens'] })
    },
  })
  return <>
    <header className="page-header">
      <div><h1>{t('users')}</h1><p className="muted">{t('usersHint')}</p></div>
      <Button onClick={() => setOpen(true)}><Plus size={16} />{t('createUser')}</Button>
    </header>
    <section className="card">
      {users.error && <p className="error">{String(users.error)}</p>}
      {users.data?.map(user => <div className="secret-row" key={user.id}>
        <Users size={16} />
        <div className="secret-details">
          <b>{user.username}{user.username === username ? ` · ${t('currentAccount')}` : ''}</b>
          <p>{t(user.role === 'admin' ? 'roleAdmin' : 'roleUser')} · {t('screenCount', { count: user.screen_count })} · {new Date(user.created_at).toLocaleString()}</p>
        </div>
        <div className="secret-actions">
          <Button
            type="button"
            variant="danger"
            disabled={user.role === 'admin' || remove.isPending}
            onClick={() => { if (window.confirm(t('deleteUserConfirm', { name: user.username }))) remove.mutate(user.id) }}
          ><Trash2 size={15} />{t('delete')}</Button>
        </div>
      </div>)}
      {remove.error && <p className="error">{String(remove.error)}</p>}
    </section>
    {open && <UserForm close={() => setOpen(false)} />}
  </>
}

type Manifest = { snapshot_id: string; update_type: 'full' | 'partial'; width: number; height: number; color_mode: ColorMode; panel_layout: Screen['panel_layout']; encoding: string; frame_url: string; sha256: string; regions: Array<{ x: number; y: number; width: number; height: number; stride?: number; plane_byte_size?: number; url: string; sha256: string }> }

function SimulatorPage() {
  const { t } = useTranslation(); const canvasRef = useRef<HTMLCanvasElement>(null)
  const { data: screens = [] } = useQuery({ queryKey: ['screens'], queryFn: () => api<Screen[]>('/api/v1/admin/screens') })
  const [screenId, setScreenId] = useState(''); const [key, setKey] = useState(''); const [base, setBase] = useState(''); const [log, setLog] = useState<string[]>([])
  const [lastManifest, setLastManifest] = useState<Manifest>(); const [lastFrame, setLastFrame] = useState<Blob>()
  useEffect(() => { if (!screenId && screens[0]) setScreenId(screens[0].id) }, [screens, screenId])
  function decode(data: Uint8Array, manifest: Manifest, region?: Manifest['regions'][number]) {
    const canvas = canvasRef.current!; if (!region) { canvas.width = manifest.width; canvas.height = manifest.height }
    const context = canvas.getContext('2d')!; const image = region ? context.getImageData(0, 0, canvas.width, canvas.height) : context.createImageData(canvas.width, canvas.height)
    const colors = [[255,255,255], [255,220,0], [220,0,0], [0,0,0]]
    const target = region || { x: 0, y: 0, width: manifest.width, height: manifest.height }
    const stride = Math.ceil(target.width / 8), bwrPlane = stride * target.height
    const bit = (byte: number, x: number) => (byte >> (7 - x % 8)) & 1
    for (let y = 0; y < target.height; y++) for (let x = 0; x < target.width; x++) {
      let value: number
      const byteIndex = y * stride + Math.floor(x / 8)
      if (manifest.color_mode === 'bw') value = bit(data[byteIndex], x) ? 3 : 0
      else if (manifest.color_mode === 'bwr') value = bit(data[bwrPlane + byteIndex], x) ? 2 : bit(data[byteIndex], x) ? 0 : 3
      else {
        const panelWidth = manifest.width / 2
        const dualPanel = manifest.panel_layout === 'dual-panel-left-right'
        const panel = dualPanel && x >= panelWidth ? 1 : 0
        const streamIndex = dualPanel
          ? y * panelWidth + x - panel * panelWidth
          : y * manifest.width + x
        const byteOffset = dualPanel ? panel * Math.ceil(panelWidth * manifest.height / 4) : 0
        value = (data[byteOffset + Math.floor(streamIndex / 4)] >> (6 - 2 * (streamIndex % 4))) & 3
      }
      const color = colors[value]
      const offset = ((target.y + y) * manifest.width + target.x + x) * 4
      image.data.set([...color, 255], offset)
    }
    context.putImageData(image, 0, 0)
  }
  async function pull() {
    try {
      const started = performance.now()
      // Avoid browser HTTP cache injecting If-None-Match; only 304 via base_snapshot_id is intentional.
      const deviceFetch = (url: string) => fetch(url, { headers: { 'X-API-Key': key }, cache: 'no-store' })
      const response = await deviceFetch(`/api/v1/device/screens/${screenId}/manifest${base ? `?base_snapshot_id=${base}` : ''}`)
      if (response.status === 304) { setLog(v => [`304 unchanged · ${new Date().toLocaleTimeString()}`, ...v]); return }
      if (!response.ok) throw new Error(await response.text())
      const manifest = await response.json() as Manifest
      setLastManifest(manifest)
      if (manifest.update_type === 'full') {
        const frameResponse = await deviceFetch(manifest.frame_url)
        if (!frameResponse.ok) throw new Error(await frameResponse.text())
        const bin = new Uint8Array(await frameResponse.arrayBuffer())
        if (await sha256Hex(bin) !== manifest.sha256) throw new Error('Frame SHA-256 mismatch')
        setLastFrame(new Blob([bin.buffer as ArrayBuffer], { type: 'application/octet-stream' }))
        decode(bin, manifest)
      } else {
        setLastFrame(undefined)
        for (const region of manifest.regions) {
          const regionResponse = await deviceFetch(region.url)
          if (!regionResponse.ok) throw new Error(await regionResponse.text())
          const bin = new Uint8Array(await regionResponse.arrayBuffer())
          if (await sha256Hex(bin) !== region.sha256) throw new Error(`Region ${region.x},${region.y} SHA-256 mismatch`)
          const plane = region.plane_byte_size ?? Math.ceil(region.width / 8) * region.height
          decode(bin.subarray(plane, plane * 2), manifest, region)
        }
      }
      const elapsed = Math.round(performance.now() - started)
      setBase(manifest.snapshot_id); setLog(v => [`${manifest.update_type} · ${manifest.regions.length} regions · ${elapsed}ms · ${manifest.snapshot_id} · ${manifest.encoding}`, ...v])
    } catch (reason) { setLog(v => [`ERROR · ${String(reason)}`, ...v]) }
  }
  function download(content: Blob, name: string) { const url = URL.createObjectURL(content); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); URL.revokeObjectURL(url) }
  return <><header className="page-header"><div><h1>{t('simulator')}</h1><p className="muted">Exercise the exact ESP32 manifest and binary pull flow without hardware.</p></div><Button onClick={pull}><RefreshCw size={16} />{t('pull')}</Button></header><div className="sim-grid"><aside className="card form-card"><Field label={t('screens')}><select value={screenId} onChange={e => { setScreenId(e.target.value); setBase('') }}>{screens.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></Field><Field label={t('apiKey')}><textarea value={key} rows={4} onChange={e => setKey(e.target.value)} /></Field><p className="muted">Base snapshot: {base || 'none'}</p>{lastManifest && <Button variant="outline" onClick={() => download(new Blob([JSON.stringify(lastManifest, null, 2)], { type: 'application/json' }), `${lastManifest.snapshot_id}.json`)}>Download manifest</Button>}{lastFrame && lastManifest && <Button variant="outline" onClick={() => download(lastFrame, `${lastManifest.snapshot_id}.bin`)}>Download frame</Button>}</aside><section><div className="card simulator-canvas"><canvas ref={canvasRef} /></div><div className="card log">{log.map((line, index) => <code key={index}>{line}</code>)}</div></section></div></>
}

function AuthenticatedApp() {
  const isAdmin = useAuth().role === 'admin'
  return <Shell><Switch><Route path="/"><ScreensPage /></Route><Route path="/system/account"><AccountSecurityPage /></Route><Route path="/system/users">{isAdmin ? <UsersPage /> : <Redirect to="/" />}</Route><Route path="/system"><SystemInfoPage /></Route><Route path="/screens/:id"><EditorPage /></Route><Route path="/plugins">{isAdmin ? <PluginMarketplacePage /> : <Redirect to="/" />}</Route><Route path="/data-sources"><DataSourcesPage /></Route><Route path="/secrets"><SecretsPage /></Route><Route path="/simulator"><SimulatorPage /></Route><Route><Redirect to="/" /></Route></Switch></Shell>
}

function App() {
  const [auth, setAuth] = useState<'loading' | 'yes' | 'no'>('loading')
  const [user, setUser] = useState<AuthUser>({ username: '', role: 'user' })
  function accept(value: AuthUser) { setUser(value); setAuth('yes') }
  useEffect(() => { restoreSession().then(accept).catch(() => setAuth('no')) }, [])
  if (auth === 'loading') return <div className="loading">Loading…</div>
  return <QueryClientProvider client={queryClient}><AuthContext.Provider value={user}><Switch><Route path="/login">{auth === 'yes' ? <Redirect to="/" /> : <LoginPage onLogin={accept} />}</Route><Route>{auth === 'yes' ? <AuthenticatedApp /> : <Redirect to="/login" />}</Route></Switch></AuthContext.Provider></QueryClientProvider>
}

export default App
