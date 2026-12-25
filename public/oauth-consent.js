// Behaviour of the page in mcp-consent-page.mjs. The decision is sent with fetch because the content security
// policy does not let a form submission end on another site.
const errors = JSON.parse(document.body.dataset.errors);
const post = (path, data) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

function bind(form, send) {
 const message = form.querySelector('.error'), buttons = form.querySelectorAll('button');
 form.addEventListener('submit', async event => {
  event.preventDefault();
  message.hidden = true;
  for (const button of buttons) button.disabled = true;
  let reason = 'other';
  try { reason = await send(event.submitter); } catch {}
  if (!reason) return;
  message.textContent = errors[reason] || errors.other;
  message.hidden = false;
  for (const button of buttons) button.disabled = false;
 });
}

const login = document.querySelector('#login');
if (login) bind(login, async () => {
 const response = await post('/auth/email/login', { email: login.elements.email.value, password: login.elements.password.value });
 if (response.ok) return location.reload();
 return { 400: 'credentials', 401: 'credentials', 429: 'attempts' }[response.status] || 'other';
});

const consent = document.querySelector('#consent');
if (consent) {
 bind(consent, async submitter => {
  const response = await post('/oauth/authorize', { query: location.search, account: consent.dataset.account, access: submitter?.value === 'deny' ? 'deny' : consent.elements.access.value });
  const result = await response.json();
  if (!response.ok) return result.error;
  consent.hidden = true;
  document.querySelector('#done').hidden = false;
  location.replace(result.redirect);
 });
 document.querySelector('#switch').addEventListener('click', async () => {
  await post('/auth/logout', {});
  location.reload();
 });
}
