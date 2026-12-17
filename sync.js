(() => {
  const cfg = window.KASSEN_CONFIG || {};
  const base = String(cfg.supabaseUrl || '').replace(/\/$/, '');
  const apiKey = cfg.supabaseAnonKey || '';
  const clientReady = /^https:\/\//.test(base) && !!apiKey;
  const $ = (s) => document.querySelector(s);
  const signButton = $('#syncButton'), dialog = $('#authDialog'), form = $('#authForm');
  const SESSION_KEY = 'ea-kassen-supabase-session-v1';
  const defaultState = () => ({ selected: null, accounts: [] });
  let session = null, user = null, queue = Promise.resolve(), pollTimer = null, refreshing = null, lastRemoteSignature = '';

  function setStatus(text, label, online = false) {
    window.kassenApp.setStatus(text, label, online);
    signButton.textContent = user ? 'Abmelden' : (clientReady ? 'Anmelden' : 'Einrichten');
  }
  function errorText(error) { return error?.message || 'Es ist ein Fehler aufgetreten. Bitte versuche es erneut.'; }
  function saveSession(value) {
    session = value;
    if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else localStorage.removeItem(SESSION_KEY);
  }
  async function request(path, { method = 'GET', body, token, prefer } = {}) {
    const headers = { apikey: apiKey, Authorization: `Bearer ${token || session?.access_token || apiKey}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    let response;
    try { response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch { throw new Error('Keine Verbindung zu Supabase. Prüfe Internetverbindung und Projektadresse.'); }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) throw new Error(data?.msg || data?.message || data?.error_description || data?.hint || data?.details || `Serverfehler (${response.status})`);
    return data;
  }
  async function restoreSession() {
    try {
      const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!saved?.refresh_token) return null;
      if (saved.expires_at && Date.now() < saved.expires_at - 60000) return saved;
      const refreshed = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: saved.refresh_token }, token: apiKey });
      return { ...refreshed, expires_at: Date.now() + (refreshed.expires_in || 3600) * 1000 };
    } catch { saveSession(null); return null; }
  }
  async function auth(path, body) {
    const data = await request(path, { method: 'POST', body, token: apiKey });
    if (data?.access_token) saveSession({ ...data, expires_at: Date.now() + (data.expires_in || 3600) * 1000 });
    return data;
  }
  async function api(table, { method = 'GET', query = '', body, prefer = 'return=representation' } = {}) {
    return request(`/rest/v1/${table}${query ? `?${query}` : ''}`, { method, body, prefer, token: session?.access_token });
  }
  async function fetchCloudState() {
    const owner = encodeURIComponent(user.id);
    const [books, entries] = await Promise.all([
      api('cash_books', { query: `select=id,name,created_at&owner_id=eq.${owner}&order=created_at.asc` }),
      api('cash_entries', { query: `select=id,account_id,entry_date,description,kind,amount,created_at&owner_id=eq.${owner}&order=entry_date.asc` })
    ]);
    const currentSelected = localStorage.getItem('ea-kassen-selected-v1') || window.kassenApp.getState().selected;
    const selected = books.some(b => b.id === currentSelected) ? currentSelected : (books[0]?.id || null);
    const localOrder = new Map((window.kassenApp.getState().accounts || []).map((a,i)=>[a.id,i]));
    books.sort((a,b)=>(localOrder.get(a.id)??Number.MAX_SAFE_INTEGER)-(localOrder.get(b.id)??Number.MAX_SAFE_INTEGER));
    return { selected, accounts: books.map(b => ({ id: b.id, name: b.name, entries: entries.filter(e => e.account_id === b.id).map(e => ({ id:e.id, date:e.entry_date, description:e.description, income:e.kind === 'income' ? Number(e.amount) : 0, expense:e.kind === 'expense' ? Number(e.amount) : 0 })) })) };
  }
  function hasLocalData(s) { return (s?.accounts || []).some(a => (a.entries || []).length) || (s?.accounts || []).length > 1; }
  async function seedCloud(local) {
    const accountRows = (local.accounts || []).map(a => ({ id:a.id, owner_id:user.id, name:a.name }));
    if (accountRows.length) await api('cash_books', { method:'POST', body:accountRows, prefer:'resolution=merge-duplicates,return=minimal' });
    const entryRows = [];
    for (const a of local.accounts || []) for (const e of a.entries || []) entryRows.push({ id:e.id, owner_id:user.id, account_id:a.id, entry_date:e.date, description:e.description, kind:e.income ? 'income' : 'expense', amount:e.income || e.expense });
    if (entryRows.length) await api('cash_entries', { method:'POST', body:entryRows, prefer:'resolution=merge-duplicates,return=minimal' });
  }
  async function loadCloud({ allowImport = true } = {}) {
    let cloud = await fetchCloudState();
    if (!cloud.accounts.length) {
      const local = window.kassenApp.getState();
      let useLocal = !hasLocalData(local);
      if (hasLocalData(local) && allowImport) useLocal = confirm(`Auf diesem Handy gibt es bereits ${local.accounts.reduce((n,a)=>n+(a.entries||[]).length,0)} Buchungen. Sollen die bisherigen Kassen und Buchungen in dein geschütztes Konto übertragen werden, damit du sie auch auf anderen Handys siehst?`);
      if (useLocal && local.accounts?.length) await seedCloud(local);
      else if (!useLocal && hasLocalData(local)) localStorage.setItem('ea-kassen-local-backup-v1', JSON.stringify(local));
      if (!useLocal || !local.accounts?.length) await api('cash_books', { method:'POST', body:{ id:crypto.randomUUID(), owner_id:user.id, name:'Haushalt' }, prefer:'return=minimal' });
      cloud = await fetchCloudState();
    }
    if (!cloud.accounts.length) throw new Error('Es konnte keine Kasse geladen werden.');
    applyCloud(cloud);
    setStatus('Kassen werden zwischen deinen angemeldeten Geräten synchronisiert', 'Verbunden', true);
  }
  function signature(s) { return JSON.stringify(s); }
  function applyCloud(s) { const sig=signature(s); if(sig!==lastRemoteSignature){lastRemoteSignature=s;window.kassenApp.applyRemote(s);} }
  async function syncChange(change) {
    if (!user || !change?.previous || !change?.next) return;
    const before=change.previous, after=change.next;
    const oldBooks=new Map((before.accounts||[]).map(a=>[a.id,a])), newBooks=new Map((after.accounts||[]).map(a=>[a.id,a]));
    const removedBooks=[...oldBooks.keys()].filter(id=>!newBooks.has(id));
    if(removedBooks.length) await api('cash_books',{method:'DELETE',query:`owner_id=eq.${encodeURIComponent(user.id)}&id=in.(${removedBooks.map(encodeURIComponent).join(',')})`,prefer:'return=minimal'});
    for(const [id,a] of newBooks){const old=oldBooks.get(id);if(!old)await api('cash_books',{method:'POST',body:{id,owner_id:user.id,name:a.name},prefer:'resolution=merge-duplicates,return=minimal'});else if(old.name!==a.name)await api('cash_books',{method:'PATCH',query:`id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(user.id)}`,body:{name:a.name},prefer:'return=minimal'});}
    const prior=new Map((before.accounts||[]).flatMap(a=>(a.entries||[]).map(e=>[e.id,{...e,account_id:a.id}])));
    const next=new Map((after.accounts||[]).flatMap(a=>(a.entries||[]).map(e=>[e.id,{...e,account_id:a.id}])));
    const removed=[...prior.keys()].filter(id=>!next.has(id));
    if(removed.length)await api('cash_entries',{method:'DELETE',query:`owner_id=eq.${encodeURIComponent(user.id)}&id=in.(${removed.map(encodeURIComponent).join(',')})`,prefer:'return=minimal'});
    for(const [id,e] of next){const old=prior.get(id);if(!old||old.account_id!==e.account_id||old.description!==e.description||old.date!==e.date||old.income!==e.income||old.expense!==e.expense)await api('cash_entries',{method:'POST',body:{id,owner_id:user.id,account_id:e.account_id,entry_date:e.date,description:e.description,kind:e.income?'income':'expense',amount:e.income||e.expense},prefer:'resolution=merge-duplicates,return=minimal'});}
    lastRemoteSignature=signature(after);
    setStatus('Kassen werden zwischen deinen angemeldeten Geräten synchronisiert','Verbunden',true);
  }
  function enqueue(change) { if(!user)return; queue=queue.then(()=>syncChange(change)).catch(err=>setStatus('Synchronisierung fehlgeschlagen: '+errorText(err),'Fehler',false)); }
  async function pollRemote() { if(!user)return; try { const cloud=await fetchCloudState(); if(cloud.accounts.length)applyCloud(cloud); } catch(err) { setStatus('Synchronisierung fehlgeschlagen: '+errorText(err),'Fehler',false); } }
  function startPolling() { clearInterval(pollTimer); pollTimer=setInterval(()=>{queue=queue.then(pollRemote)},3000); }
  async function activate(value) {
    session=value; user=value?.user||null;
    if(!user){setStatus(clientReady?'Bitte melde dich an, um Kassen zu synchronisieren':'Verbindung nicht eingerichtet','Nicht angemeldet',false);window.kassenApp.setAccountLabel(null);return;}
    window.kassenApp.setAccountLabel(user.email);setStatus('Kassen werden geladen …','Verbinden',true);
    try{await loadCloud();startPolling();}catch(err){setStatus('Verbindung fehlgeschlagen: '+errorText(err),'Fehler',false);}
  }
  if(clientReady) restoreSession().then(activate); else setStatus('Synchronisierung noch nicht eingerichtet','Nicht eingerichtet',false);

  signButton.addEventListener('click', async () => {
    if(!clientReady){alert('Die Verbindungseinstellungen fehlen. Bitte öffne die aktuelle App-Version mit Internetverbindung.');return;}
    if(user){clearInterval(pollTimer);saveSession(null);user=null;window.kassenApp.applyRemote(defaultState());window.kassenApp.setAccountLabel(null);setStatus('Nur auf diesem Gerät gespeichert','Abgemeldet',false);return;}
    $('#authError').textContent='';dialog.showModal();
  });
  $('#cancelAuth').addEventListener('click',()=>dialog.close());
  $('#signupButton').addEventListener('click',async()=>{
    const email=$('#authEmail').value.trim(),password=$('#authPassword').value;
    if(!email||password.length<8){$('#authError').textContent='Bitte E-Mail und ein Passwort mit mindestens 8 Zeichen eingeben.';return;}
    const button=$('#signupButton');button.disabled=true;button.textContent='Konto wird erstellt …';
    try{const data=await auth('/auth/v1/signup',{email,password});if(data.access_token){await activate(data);dialog.close();}else $('#authError').textContent='Konto erstellt. Bitte bestätige die E-Mail und melde dich danach an.';}
    catch(err){$('#authError').textContent=errorText(err);}finally{button.disabled=false;button.textContent='Konto erstellen';}
  });
  form.addEventListener('submit',async e=>{
    e.preventDefault();const button=$('#loginButton');button.disabled=true;button.textContent='Anmeldung …';$('#authError').textContent='';
    try{const data=await auth('/auth/v1/token?grant_type=password',{email:$('#authEmail').value.trim(),password:$('#authPassword').value});await activate(data);dialog.close();}
    catch(err){$('#authError').textContent=errorText(err);}finally{button.disabled=false;button.textContent='Anmelden';}
  });
  window.addEventListener('kassen:change',e=>enqueue(e.detail));
})();