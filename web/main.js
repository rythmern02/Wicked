const $ = (s) => document.querySelector(s);
const escape = (v) => String(v).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = (v) => Number(v).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2});
// The SDK bridge is a local Vite plugin, not a deployed serverless API.
const sdkEnabled = import.meta.env.DEV;
let side = 'buy', owner = '', preview, pending = false, auditAvailable = false, withdrawalAvailable = false;
const payload = () => ({ side, lots: $('#lots').value, limit: $('#limit').value });
function notify(text, kind = '') { $('#notice').textContent = text; $('#notice').className = kind; }
async function api(route, data) {
  if (!sdkEnabled) throw new Error('SDK execution is available in the local app. This hosted build is an interface preview.');
  const response = await fetch(`/api/${route}`, data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {});
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || 'The local SDK could not complete this action.');
  return value;
}
function controls() {
  $('#simulate').disabled = !sdkEnabled || pending || !preview?.executable;
  $('#audit').disabled = !sdkEnabled || pending || !auditAvailable;
  $('#withdraw').disabled = !sdkEnabled || pending || !withdrawalAvailable;
  for (const element of document.querySelectorAll('#preview-button,#rfq,#lots,#limit,#buy,#sell')) element.disabled = !sdkEnabled || pending;
}
async function action(label, fn) {
  if (pending) return;
  pending = true; controls(); notify(label);
  try { await fn(); } catch (error) { notify(error.message, 'error'); }
  finally { pending = false; controls(); }
}
function view(name) {
  if (!['trade','vault','audit','sdk'].includes(name)) name = 'trade';
  document.querySelectorAll('.view').forEach((node) => node.classList.toggle('active', node.id === `${name}-view`));
  document.querySelectorAll('[data-view]').forEach((node) => node.classList.toggle('active', node.dataset.view === name));
  $('#view-name').textContent = {trade:'Execution desk',vault:'Shielded vault',audit:'Audit journal',sdk:'Developer kit'}[name];
  history.replaceState(null,'',`#${name}`);
}
document.querySelectorAll('[data-view]').forEach((node) => node.addEventListener('click', () => view(node.dataset.view)));
window.addEventListener('hashchange', () => view(location.hash.slice(1)));
view(location.hash.slice(1));
const values = [150,156,142,154,148,166,159,178,169,174,160,155,168,149,153,138,141,152,135,144,127,135,119,125,109,118,111,131,122,134,118,127,109,116,102,110,93,112,96,103,82,91,86,104,99,116,108,122,115,132,125,130];
const path = values.map((v,i) => `${i?'L':'M'}${i*820/(values.length-1)} ${v}`).join(' ');
$('#chart-line').setAttribute('d',path); $('#chart-area').setAttribute('d',`${path} L820 235 L0 235Z`);
function invalidate() { preview = undefined; $('#commitment').textContent = 'Seal this updated order to generate a new commitment.'; controls(); }
for (const direction of ['buy','sell']) $(`#${direction}`).addEventListener('click', () => {
  side = direction; for (const name of ['buy','sell']) { $(`#${name}`).classList.toggle('selected', name === side); $(`#${name}`).setAttribute('aria-pressed', String(name === side)); }
  $('#limit').value = direction === 'buy' ? '105' : '95'; invalidate();
});
$('#lots').addEventListener('input',invalidate); $('#limit').addEventListener('input',invalidate);
$('#order-form').addEventListener('submit',(event) => {
  event.preventDefault(); action('Sealing the order and signing its exact settlement intent…', async () => {
    preview = await api('preview',payload());
    $('#commitment').textContent = preview.commitment;
    $('#notional').textContent = `${money(preview.notional)} USDG`; $('#fee').textContent = `${money(preview.fee)} USDG`;
    $('#total-label').textContent = side === 'buy' ? 'You give' : 'You receive';
    $('#total').textContent = `${money(side === 'buy' ? preview.buyerGive : preview.sellerTake)} USDG`;
    notify(preview.executable ? 'Order sealed. A real Schnorr intent was signed locally. Ready to simulate.' : 'Order sealed, but the limit does not cross the reference midpoint. Adjust the limit to simulate.', preview.executable ? 'success' : 'error');
  });
});
$('#simulate').addEventListener('click',() => action('Running compliance, deposits, matching and atomic settlement in the compiled contract…', async () => {
  const result = await api('settle',payload());
  $('#quote-balance').innerHTML = `${money(result.quoteBalance)} <small>USDG</small>`;
  $('#equity-balance').innerHTML = `${escape(result.equityBalance)} <small>tNVDA</small>`;
  $('#coin-movement').textContent = result.vaultUnchanged ? 'ZERO' : 'Changed';
  if ($('#activity-body .empty')) $('#activity-body').replaceChildren();
  $('#activity-body').insertAdjacentHTML('afterbegin',`<tr><td>${escape(new Date(result.timestamp).toLocaleTimeString('en-GB'))}</td><td>tNVDA / USDG</td><td>${escape(result.side.toUpperCase())}</td><td>${escape(result.lots)}</td><td>${money(result.notional)}</td><td><span class="pill">Simulated</span></td></tr>`);
  $('#vault-notes').innerHTML = result.outputs.map((commitment,i) => `<div class="note"><span>${i === 4 ? 'Treasury fee' : `Trader note ${i+1}`}</span><code>${escape(commitment)}</code></div>`).join('');
  document.querySelectorAll('.lifecycle span').forEach((node,i) => node.classList.toggle('done',i<4));
  auditAvailable = true; withdrawalAvailable = true;
  $('#audit-result').innerHTML = '<span class="muted">Settlement recorded. Verify its exact-scope encrypted export and test omission detection.</span>';
  $('#withdraw-result').hidden = true;
  notify(`Simulation settled ${result.lots} lots. Two notes consumed; five output notes created. Backing coins unchanged.`, 'success');
}));
$('#audit').addEventListener('click',() => action('Encrypting the trade, opening its scoped export and checking the contract journal…',async () => {
  const result = await api('audit',{});
  $('#audit-result').innerHTML = `<strong>${result.complete && result.decrypted ? 'Journal verified' : 'Verification failed'}</strong><br>Scoped record decrypted: ${result.decrypted ? 'PASS' : 'FAIL'}<br>Complete disclosed log: ${result.complete ? 'PASS' : 'FAIL'}<br>Omitted trade detected: ${result.omissionDetected ? 'PASS' : 'FAIL'}<br><br><span class="overline">AUTHENTICATED JOURNAL HEAD</span><br><code>${escape(result.journalHead)}</code>`;
  document.querySelectorAll('.lifecycle span')[4].classList.add('done');
  notify('The full record matches its journal. Removing the trade correctly fails completeness.', 'success');
}));
$('#withdraw').addEventListener('click',() => action('Checking ownership, note membership and the withdrawal signature…',async () => {
  const result = await api('withdraw',{});
  $('#withdraw-result').hidden = false;
  $('#withdraw-result').innerHTML = `<strong>Simulator withdrawal complete</strong><br>${escape(result.amount)} ${escape(result.asset)} paid to a fresh synthetic recipient.<br>Spent note count: ${escape(result.spentNotes)} · Vault change preserved: ${result.changePreserved ? 'PASS' : 'FAIL'}<br><span class="muted">No chain transaction or real funds moved.</span>`;
  if (result.asset === 'tNVDA') $('#equity-balance').innerHTML = '0 <small>tNVDA</small>';
  else $('#quote-balance').innerHTML = '0 <small>USDG</small>';
  withdrawalAvailable = false; document.querySelectorAll('.lifecycle span')[5].classList.add('done');
  notify('Withdrawal authorized and executed in the compiled-contract simulator. Vault change is retained.', 'success');
}));
$('#rfq').addEventListener('click',() => action('Requesting two-sided quotes from two synthetic makers and verifying their signatures…',async () => {
  const result = await api('rfq',payload());
  $('#rfq-result').hidden = false;
  $('#rfq-result').innerHTML = `<strong>${result.quotesVerified} signed quotes verified</strong><br>Size bucket: ${escape(result.request.terms.sizeBucket)} · Selected price: ${result.selectedPrice ? `${escape(result.selectedPrice)} USDG` : 'No quote within limit'}<br>Maker envelope: pair, bucket, venue, expiry and commitment. Exact size and direction are excluded.<br><span class="muted">${escape(result.status)}</span>`;
  notify('Blind quote discovery complete. No funded RFQ execution is implemented.', 'success');
}));
$('#copy-owner').addEventListener('click',async () => {
  if (!owner) return;
  try { await navigator.clipboard.writeText(owner); notify('Public demo owner tag copied. No secret key was copied.', 'success'); }
  catch { notify(`Public demo owner tag: ${owner}`); }
});
if (sdkEnabled) api('info').then((info) => {
  owner = info.owner; $('#owner').textContent = `${owner.slice(0,5)}…${owner.slice(-4)}`;
  $('#connection').textContent = 'Local SDK ready'; $('#deployment-address').textContent = info.deployment.contractAddress;
}).catch(() => { $('#connection').textContent = 'SDK unavailable'; notify('Start the local SDK bridge with npm run dev. Reload to retry.', 'error'); });
else {
  controls();
  $('#connection').textContent = 'Interface preview';
  $('#copy-owner').disabled = true;
  $('#copy-owner').firstChild.textContent = 'No SDK session ';
  $('#owner').textContent = '—';
  document.querySelector('.mode-label').firstChild.textContent = 'INTERFACE PREVIEW ';
  document.querySelector('footer').lastElementChild.textContent = 'Interface preview · SDK backend not deployed · No live funds';
  document.querySelectorAll('a[href="/api/readme"]').forEach((link) => { link.href = '/README.md'; });
  notify('Public interface preview. SDK actions require the local Node bridge: run npm run dev for the working simulation.');
  fetch('/deployment.json').then((response) => { if (!response.ok) throw new Error('Metadata unavailable'); return response.json(); })
    .then((deployment) => { $('#deployment-address').textContent = deployment.contractAddress; })
    .catch(() => { $('#deployment-address').textContent = 'Historical deployment metadata unavailable.'; });
}
