/**
 * Barra de cuenta: sesion, acceso y salida.
 */

import type { ServerConfigResult } from '../../../../shared/contracts/index.js';
import { clear, el } from '../../../core/dom.js';
import { closeAllDropdowns, dropdownClosed, type DropdownCloseReason } from '../../../core/dropdowns.js';
import { askText } from '../../../core/prompt-dialog.js';
import { expanded, folderTreeReads, folderTreeRevisions, folderTrees, pendingReads, viewCache } from './cache.js';
import { accountActions, accountAvatar, accountDot, accountMenu, accountText, accountTrigger, barNode, emailInput, loginBtn, loginError, loginScreen, loginServerHint, passwordInput, workspaceNode } from './dom-refs.js';
import { reportError } from './actions.js';
import { load } from './lifecycle.js';
import { goRoot } from './navigate.js';
import { account, server, setAccount, setAccountCheckedAt, setCurrentListing, setServer } from './state.js';
import { setWebBaseUrl } from './urls.js';

// -------------------------------------------------------------------------
// Barra de cuenta
// -------------------------------------------------------------------------

function setDot(state: 'off' | 'warn' | 'on'): void {
  accountDot.className = `account-dot dot-${state}`;
}

export function renderAccount(): void {
  clear(accountActions);

  if (!account.loggedIn) {
    setDot('off');
    accountText.textContent = 'Sin conexión a FreeFrame';
    accountAvatar.textContent = '?';
    barNode.hidden = true;
    closeAccountMenu();
    showLoginScreen(true);
    return;
  }

  const current = account.session;
  setDot(account.offline ? 'warn' : 'on');

  const who = current?.userName || current?.email || 'Conectado';
  accountAvatar.textContent = String(who).trim().charAt(0).toUpperCase() || 'P';
  accountText.textContent = account.offline
    ? `${who} · sin respuesta del servidor`
    : `${who} · FreeFrame`;

  // La sesion solo se guarda si el sistema ofrece cifrado. Si no, hay que
  // avisarlo: al cerrar la app habra que entrar de nuevo.
  if (!account.canPersist) accountText.textContent += ' · sesión temporal';

  const logoutBtn = el('button', 'shell-menu-item account-logout', 'Cerrar sesión');
  logoutBtn.type = 'button';
  logoutBtn.setAttribute('role', 'menuitem');
  logoutBtn.addEventListener('click', doLogout);
  accountActions.appendChild(logoutBtn);

  showLoginScreen(false);
  barNode.hidden = false;
}

/**
 * Sin sesion la aplicacion abre directamente en la pantalla de acceso.
 *
 * La clase en `<body>` retira de la barra superior lo que no sirve sin
 * cuenta (buscador, avatar, Papelera); Convertir y Logs siguen disponibles
 * porque funcionan sin conexion.
 */
export function showLoginScreen(show: boolean): void {
  const wasHidden = loginScreen.hidden;
  document.body.classList.toggle('is-signed-out', show);
  loginScreen.hidden = !show;
  workspaceNode.hidden = show;
  renderServerHint();
  if (!show) return;
  closeAllDropdowns('modal');
  if (wasHidden) {
    loginError.hidden = true;
    if (server) emailInput.focus();
  }
}

/**
 * Sin servidor elegido no hay a donde enviar el correo y la contraseña: el
 * formulario queda inactivo con una sola linea que dice donde configurarlo.
 * Con servidor no se muestra nada; la direccion no es asunto del login.
 */
function renderServerHint(): void {
  // Mientras no se sabe (primer arranque) no se bloquea nada.
  const missing = server === null;
  loginServerHint.hidden = !missing;
  emailInput.disabled = missing;
  passwordInput.disabled = missing;
  loginBtn.disabled = missing;
}

function clearLibraryCaches(): void {
  folderTrees.clear();
  folderTreeRevisions.clear();
  folderTreeReads.clear();
  expanded.clear();
  viewCache.clear();
  pendingReads.clear();
  setCurrentListing(null);
  setAccountCheckedAt(0);
}

/** Herramientas → Configurar servidor. */
export async function configureServer(): Promise<void> {
  let result: ServerConfigResult | null = null;
  const address = await askText({
    title: 'Configurar servidor',
    message: 'Escribe la dirección de la API de FreeFrame. Se comprueba antes de guardarla.',
    label: 'Dirección del servidor',
    value: server?.apiUrl || '',
    placeholder: 'https://api.tu-dominio.com',
    confirmLabel: 'Probar y guardar',
    maxLength: 2048,
    validate: async (text) => {
      const response = await window.api.freeframe.configureServer(text);
      if (!response.ok || !response.data) return response.error || 'No se pudo guardar el servidor.';
      result = response.data;
      return null;
    }
  });
  const saved = result as ServerConfigResult | null;
  if (!address || !saved) return;

  setServer(saved.server);
  setWebBaseUrl(saved.server.webUrl);
  if (saved.signedOut || !account.loggedIn) {
    setAccount({ loggedIn: false, canPersist: account.canPersist, offline: false, session: null });
    clearLibraryCaches();
    goRoot();
    renderAccount();
    await load();
  } else {
    renderServerHint();
  }
}

export function closeAccountMenu(reason: DropdownCloseReason = 'switch'): void {
  accountMenu.hidden = true;
  accountTrigger.setAttribute('aria-expanded', 'false');
  dropdownClosed('account');
  if (reason === 'escape') accountTrigger.focus();
}

function showLoginError(message: string): void {
  loginError.textContent = message;
  loginError.hidden = false;
}

export async function doLogin(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  loginError.hidden = true;
  loginBtn.disabled = true;
  loginBtn.textContent = 'Conectando…';

  try {
    const response = await window.api.freeframe.login({
      email: emailInput.value.trim(),
      password: passwordInput.value
    });

    if (!response || !response.ok || !response.data) {
      showLoginError((response && response.error) || 'No se pudo conectar.');
      return;
    }

    // La contraseña no tiene por que quedar en el formulario despues de entrar.
    passwordInput.value = '';

    setAccount({
      loggedIn: true,
      canPersist: !!(response.data.session && response.data.session.persisted),
      offline: false,
      session: response.data.session
    });

    renderAccount();

    goRoot();
    await load();

    // Sin el modulo de ingesta el servidor recodificaria todo, que es
    // justamente lo que se quiere evitar. Conviene saberlo ahora; la pantalla
    // de acceso ya se cerro, asi que el aviso aparece sobre la biblioteca.
    if (!response.data.ingestAvailable) {
      reportError(
        'Conectado, pero el servicio de subida no respondió. ' +
        (response.data.ingestReason || '') +
        ' Las subidas fallarán hasta que esté disponible.',
        { level: 'warning' }
      );
    }
  } finally {
    loginBtn.disabled = server === null;
    loginBtn.textContent = 'Iniciar sesión';
  }
}

async function doLogout(): Promise<void> {
  closeAccountMenu();
  await window.api.freeframe.logout();
  setAccount({ loggedIn: false, canPersist: account.canPersist, offline: false, session: null });
  clearLibraryCaches();
  goRoot();
  renderAccount();
  await load();
}
