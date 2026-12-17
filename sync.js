(() => {
  const cfg = window.KASSEN_CONFIG || {};
  const hasConfig = /^https:\/\//.test(cfg.supabaseUrl || '') && !!cfg.supabaseAnonKey;
  const client = hasConfig && window.supabase?.createClient
    ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } })
    : null;
  const $ = (s) => document.querySelector(s);
  let user = null, channel = null, queue = Promise.resolve(), remoteUpdateTimer = null;
  const signButton = $('#syncButton'), dialog = $('#authDialog'), form = $('#authForm');
  const uid = () => user?.id;
  const defaultState = () => ({ selected: null, accounts: [] });
  function updateStatus(text, label, online=false) {
    window.kassenApp.setStatus(text, label, online);
    signButton.textContent = user ? 'Abmelden' : (client ? 'Anmelden' : 'Einrichten');
  }
  function errorText(error) { return error?.message || 'Es ist ein Fehler aufgetreten. Bitte versuche es erneut.'; }
  async function fetchCloudState() {
    const [aRes, tRes] = await Promise.all([
      client.from('cash_books').select('id,name,created_at').eq('owner_id', uid()).order('created_at'),
      client.from('cash_entries').select('id,account_id,entry_date,description,kind,amount,created_at').eq('owner_id', uid()).order('entry_date')
    ]);
    if (aRes.error) throw aRes.error;
    if (tRes.error) throw tRes.error;
    const books = aRes.data || [], entries = tRes.data || [];
    return { selected: books[0]?.id || null, accounts: books.map(b => ({ id:b.id, name:b.name, entries:entries.filter(e=>e.account_id===b.id).map(e=>({ id:e.id, date:e.entry_date, description:e.description, income:e.kind==='income'?Number(e.amount):0, expense:e.kind==='expense'?Number(e.amount):0 })) })) };
  }
  function hasLocalData(s) { return (s?.accounts||[]).some(a => (a.entries||[]).length) || (s?.accounts||[]).length > 1; }
  async function seedCloud(local) {
    const accountRows = (local.accounts||[]).map(a => ({ id:a.id, owner_id:uid(), name:a.name }));
    if (accountRows.length) {
      const {error}=await client.from('cash_books').upsert(accountRows);
      if(error) throw error;
    }
    const entryRows=[];
    for (const a of local.accounts||[]) for (const e of a.entries||[]) entryRows.push({id:e.id,owner_id:uid(),account_id:a.id,entry_date:e.date,description:e.description,kind:e.income?'income':'expense',amount:e.income||e.expense});
    if (entryRows.length) { const {error}=await client.from('cash_entries').upsert(entryRows); if(error) throw error; }
  }
  async function loadCloud({allowImport=true}={}) {
    let cloud=await fetchCloudState();
    if (!cloud.accounts.length) {
      const local=window.kassenApp.getState();
      let useLocal=!hasLocalData(local);
      if (hasLocalData(local) && allowImport) {
        useLocal=confirm('Auf diesem Handy gibt es bereits '+local.accounts.reduce((n,a)=>n+(a.entries||[]).length,0)+' Buchungen. Sollen die bisherigen Kassen und Buchungen in dein geschütztes Supabase-Konto übertragen werden, damit du sie auch auf anderen Handys siehst?');
      }
      if (useLocal && local.accounts?.length) await seedCloud(local);
      else if (!useLocal && hasLocalData(local)) localStorage.setItem('ea-kassen-local-backup-v1',JSON.stringify(local));
      if (!useLocal || !local.accounts?.length) {
        const first={id:crypto.randomUUID(),owner_id:uid(),name:'Haushalt'};
        const {error}=await client.from('cash_books').insert(first); if(error) throw error;
      }
      cloud=await fetchCloudState();
    }
    if (!cloud.accounts.length) throw new Error('Es konnte keine Kasse geladen werden.');
    window.kassenApp.applyRemote(cloud);
    updateStatus('Kassen werden zwischen deinen angemeldeten Geräten synchronisiert',user.email||'Verbunden',true);
  }
  async function syncChange(change) {
    if(!user||!change?.previous||!change?.next) return;
    const before=change.previous, after=change.next, oldBooks=new Map((before.accounts||[]).map(a=>[a.id,a])), newBooks=new Map((after.accounts||[]).map(a=>[a.id,a]));
    const removedBooks=[...oldBooks.keys()].filter(id=>!newBooks.has(id));
    if(removedBooks.length){const {error}=await client.from('cash_books').delete().eq('owner_id',uid()).in('id',removedBooks);if(error)throw error;}
    for(const [id,a] of newBooks){const old=oldBooks.get(id);if(!old){const {error}=await client.from('cash_books').upsert({id,owner_id:uid(),name:a.name});if(error)throw error;}else if(old.name!==a.name){const {error}=await client.from('cash_books').update({name:a.name}).eq('id',id).eq('owner_id',uid());if(error)throw error;}}
    const priorEntries=new Map((before.accounts||[]).flatMap(a=>(a.entries||[]).map(e=>[e.id,{...e,account_id:a.id}])));
    const nextEntries=new Map((after.accounts||[]).flatMap(a=>(a.entries||[]).map(e=>[e.id,{...e,account_id:a.id}])));
    const removedEntries=[...priorEntries.keys()].filter(id=>!nextEntries.has(id));
    if(removedEntries.length){const {error}=await client.from('cash_entries').delete().eq('owner_id',uid()).in('id',removedEntries);if(error)throw error;}
    for(const [id,e] of nextEntries){const old=priorEntries.get(id);if(!old||old.account_id!==e.account_id||old.description!==e.description||old.date!==e.date||old.income!==e.income||old.expense!==e.expense){const {error}=await client.from('cash_entries').upsert({id,owner_id:uid(),account_id:e.account_id,entry_date:e.date,description:e.description,kind:e.income?'income':'expense',amount:e.income||e.expense});if(error)throw error;}}
    updateStatus('Änderungen werden synchronisiert …','Speichert',true);
    updateStatus('Kassen werden zwischen deinen angemeldeten Geräten synchronisiert',user.email||'Verbunden',true);
  }
  function enqueue(change){if(!user)return;queue=queue.then(()=>syncChange(change)).catch(err=>{updateStatus('Synchronisierung fehlgeschlagen: '+errorText(err),'Fehler',false)});}
  async function refreshFromRealtime(){if(!user)return;try{const cloud=await fetchCloudState();if(cloud.accounts.length)window.kassenApp.applyRemote(cloud);updateStatus('Kassen werden zwischen deinen angemeldeten Geräten synchronisiert',user.email||'Verbunden',true);}catch(err){updateStatus('Synchronisierung fehlgeschlagen: '+errorText(err),'Fehler',false)}}
  function watchRealtime(){if(channel)client.removeChannel(channel);channel=client.channel('cash-books-'+uid()).on('postgres_changes',{event:'*',schema:'public',table:'cash_books',filter:'owner_id=eq.'+uid()},()=>{clearTimeout(remoteUpdateTimer);remoteUpdateTimer=setTimeout(()=>{queue=queue.then(refreshFromRealtime)},350)}).on('postgres_changes',{event:'*',schema:'public',table:'cash_entries',filter:'owner_id=eq.'+uid()},()=>{clearTimeout(remoteUpdateTimer);remoteUpdateTimer=setTimeout(()=>{queue=queue.then(refreshFromRealtime)},350)}).subscribe();}
  async function activateSession(session){user=session?.user||null;if(!user){if(channel){client.removeChannel(channel);channel=null}updateStatus(client?'Bitte melde dich an, um Kassen zu synchronisieren':'Synchronisierung braucht noch eine Datenbankverbindung',client?'Nicht angemeldet':'Nicht eingerichtet',false);window.kassenApp.setAccountLabel(null);return;}window.kassenApp.setAccountLabel(user.email);updateStatus('Kassen werden geladen …','Verbinden',true);try{await loadCloud();watchRealtime();signButton.textContent='Abmelden';}catch(err){updateStatus('Verbindung fehlgeschlagen: '+errorText(err),'Fehler',false);}}
  if(client){client.auth.getSession().then(({data,error})=>{if(error)throw error;return activateSession(data.session)}).catch(e=>updateStatus(errorText(e),'Fehler',false));client.auth.onAuthStateChange((_event,session)=>{setTimeout(()=>activateSession(session),0)});}else updateStatus('Synchronisierung noch nicht eingerichtet','Nicht eingerichtet',false);
  signButton.addEventListener('click',async()=>{if(!client){alert('Für die Synchronisierung muss zuerst die Supabase-Projekt-URL und der öffentliche anon/publishable Schlüssel in config.js eingetragen werden. Die Datenbank-Zugriffsregeln stehen in supabase-setup.sql.');return;}if(user){const {error}=await client.auth.signOut();if(error)updateStatus(errorText(error),'Fehler',false);else{window.kassenApp.applyRemote(defaultState());window.kassenApp.setAccountLabel(null);updateStatus('Nur auf diesem Gerät gespeichert','Abgemeldet',false);}return;}$('#authError').textContent='';dialog.showModal();});
  $('#cancelAuth').addEventListener('click',()=>dialog.close());
  $('#signupButton').addEventListener('click',async()=>{if(!client)return;const email=$('#authEmail').value.trim(),password=$('#authPassword').value;if(!email||password.length<8){$('#authError').textContent='Bitte E-Mail und ein Passwort mit mindestens 8 Zeichen eingeben.';return;}const {data,error}=await client.auth.signUp({email,password});$('#authError').textContent=error?errorText(error):(data.session?'Konto erstellt und angemeldet.':'Konto erstellt. Bitte bestätige die E-Mail und melde dich danach an.');});
  form.addEventListener('submit',async e=>{e.preventDefault();if(!client)return;const button=$('#loginButton');button.disabled=true;button.textContent='Anmeldung …';$('#authError').textContent='';const {error}=await client.auth.signInWithPassword({email:$('#authEmail').value.trim(),password:$('#authPassword').value});button.disabled=false;button.textContent='Anmelden';if(error)$('#authError').textContent=errorText(error);else dialog.close();});
  window.addEventListener('kassen:change',e=>enqueue(e.detail));
})();

