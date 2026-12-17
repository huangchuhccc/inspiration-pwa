'use strict';
const platforms = {douyin:'抖音', bilibili:'B站', twitter:'推特X', youtube:'YouTube', xiaohongshu:'小红书', web:'网页', note:'笔记'};
const statusLabels = {todo:'⚪ 暂未进行', doing:'🔵 已进行', star:'⭐ 常备标杆', done:'🟢 已完结', archived:'🗑️ 弃用/归档'};
const lines = {screen:'🎬 大片线', private:'🔒 私人线'};
const defaults = {screen:['分镜与运镜','角色与演出','声场与配乐','世界观与美术'], private:['镜头与氛围','角色与设定','动作与构图']};
const sites = {douyin:['douyin.com','iesdouyin.com'], bilibili:['bilibili.com','b23.tv'],
  twitter:['x.com','twitter.com','fxtwitter.com','vxtwitter.com','fixupx.com'],
  youtube:['youtube.com','youtu.be'], xiaohongshu:['xiaohongshu.com','xhslink.com']};
const tracking = new Set('spm_id_from vd_source share_source share_medium share_plat share_session_id share_tag share_from timestamp unique_id sec_uid'.split(' '));
function detect_platform(url) {
  const {hostname}=new URL(url);
  return Object.keys(sites).find(p=>sites[p].some(h=>hostname===h || hostname.endsWith('.'+h))) || 'web';
}
function clean_single_url(match) {
  const url=match.replace(/[，。！？、）】》,;)]+$/u,''), u=new URL(url);
  const host=url.split('/')[2].split(/[?#]/)[0];
  if (!host || /[@\\]/.test(host) || u.username || u.password) throw Error('链接地址无效或含账号信息');
  const platform=detect_platform(url);
  for (const name of [...u.searchParams.keys()]) {
    const k=name.toLowerCase();
    if (k.startsWith('utm_') || tracking.has(k) ||
        (platform==='twitter' && u.pathname.includes('/status/') && ['s','t'].includes(k))) u.searchParams.delete(name);
  }
  const query=u.searchParams.toString().replaceAll('%7E','~').replaceAll('*','%2A');
  return [url.split(/[?#]/)[0]+(query?'?'+query:'')+(url.match(/#.+$/)?.[0]||''),platform];
}
function sanitize_share_input(raw, explicit='') {
  const regex = /https?:\/\/[^\s"'<>]+/ig;
  if (Array.isArray(explicit)) explicit=explicit.join('\n');
  const source=(explicit.trim() || raw).replace(/([，。！？、）】》,;)])(?=https?:\/\/)/ig,'$1 ');
  const links=new Map((source.match(regex)||[]).map(clean_single_url));
  const urls=[...links.keys()], url=urls[0]||'', source_platform=links.get(url)||'note';
  const title = raw.match(/【([^】]+)】/)?.[1] ?? raw.trim().replace(/^\d+\.\d+\s*复制打开抖音.*?看看/,'')
    .replace(regex,'').replace(/\s+[0-9]{2}\/[0-9]{2}\s+\S+@\S+.*$/,'');
  return {url,urls,source_platform,extracted_title:title.trim()};
}

const itemUrls=r=>r.urls?.length ? r.urls : (r.url ? [r.url] : []);
const keys = {folders:'name', items:'item_id', synonyms:'group_id'};
function merge_vault_payload(local, remote) {
  const domains = {};
  for (const domain of Object.keys(lines)) {
    const maps = {};
    for (const [table,key] of Object.entries(keys)) {
      const rows = maps[table] = new Map((local.domains[domain]?.[table] || []).map(r=>[r[key],r]));
      for (const row of remote.domains[domain]?.[table] || []) {
        const old = rows.get(row[key]);
        if (!old || row.updated_at > old.updated_at || (table==='folders' && row.updated_at===old.updated_at))
          rows.set(row[key],row);
      }
    }
    for (const [id,item] of maps.items) {
      const urls=itemUrls(item);
      maps.items.set(id,{...item,urls,url:urls[0]||''});
      if (item.deleted_at) continue;
      const name = item.folder_name, folder = maps.folders.get(name);
      if (!folder || folder.deleted_at) {
        const when = [item.updated_at,folder?.updated_at || ''].sort().pop();
        maps.folders.set(name,{name,sort_order:0,created_at:item.created_at || when,updated_at:when,deleted_at:''});
      }
    }
    domains[domain] = Object.fromEntries(Object.entries(maps).map(([k,m])=>[k,[...m.keys()].sort().map(id=>m.get(id))]));
  }
  return {v:1,updated_at:[local.updated_at,remote.updated_at].sort().pop(),domains};
}
const encode = obj => new TextEncoder().encode(JSON.stringify(obj));
const decode = bytes => JSON.parse(new TextDecoder().decode(bytes));
function b64(bytes) {
  let str='';
  for (let i=0;i<bytes.length;i+=8192) str+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(str).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
const unb64 = str => Uint8Array.from(atob(str.replaceAll('-','+').replaceAll('_','/')), c=>c.charCodeAt(0));
const iso = () => new Date().toISOString();
async function crypt(config, value, encrypt) {
  const key = await crypto.subtle.importKey('raw',unb64(config.k),'AES-GCM',false,['decrypt','encrypt']);
  if (!encrypt && (value.v!==1 || value.alg!=='AES-256-GCM')) throw Error('密文版本错误');
  const iv = encrypt ? crypto.getRandomValues(new Uint8Array(12)) : unb64(value.iv);
  const params = {name:'AES-GCM',iv};
  if (!encrypt) return decode(await crypto.subtle.decrypt(params,key,unb64(value.ct)));
  const ct = await crypto.subtle.encrypt(params,key,encode(value));
  return {v:1,alg:'AES-256-GCM',iv:b64(iv),ct:b64(new Uint8Array(ct)),updated_at:iso()};
}

async function mailbox({p,g,t}, envelope) {
  const name='mobile_inspiration_vault.enc.json', kv=p==='custom_kv', gitee=p==='gitee_gist';
  let url=kv ? g : (gitee ? 'https://gitee.com/api/v5/gists/' : 'https://api.github.com/gists/')+encodeURIComponent(g);
  const headers={}, options={method:envelope ? (kv?'PUT':'PATCH') : 'GET',headers,cache:'no-store',referrerPolicy:'no-referrer',redirect:'error'};
  if (!gitee && t) headers.Authorization=(kv?'Bearer ':'token ')+t;
  if (envelope) {
    const body=kv ? envelope : {files:{[name]:{content:JSON.stringify(envelope)}}};
    if (gitee) body.access_token=t;
    headers['Content-Type']='application/json';
    options.body=JSON.stringify(body);
  } else if (gitee) url+='?access_token='+encodeURIComponent(t);
  const response=await fetch(url,options);
  if (!response.ok) throw Error('邮箱连接失败');
  if (envelope) return;
  const data=await response.json();
  return kv ? [data] : Object.entries(data.files).filter(([key])=>key.endsWith('_inspiration_vault.enc.json'))
    .map(([,file])=>JSON.parse(file.content));
}

function fresh() {
  const domains={}, epoch='1970-01-01T00:00:00.000Z';
  for (const [domain,names] of Object.entries(defaults)) domains[domain]={
    folders:names.map((name,sort_order)=>({name,sort_order,created_at:epoch,updated_at:epoch,deleted_at:''})),
    items:[],synonyms:[]};
  return {v:1,updated_at:epoch,domains};
}

async function mobile() {
  const $=id=>document.getElementById(id);
  const share=new URLSearchParams(location.search);
  const fragment=location.hash.startsWith('#pair=') ? location.hash.slice(6) : '';
  if (location.hash || location.search) history.replaceState(null,'',location.pathname);
  const db=await new Promise((resolve,reject)=>{
    const r=indexedDB.open('studio-inspiration-v1',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('vault');
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
  let state, config=JSON.parse(localStorage.getItem('vaultPair')||'null'), locked=localStorage.vaultLock!=='0';
  let domain='screen', selected='', tab='entry', candidate='', ignored='', busy=false;
  const notice=text=>$('notice').textContent=text;
  const pending=()=>Object.entries(state.domains).reduce((n,[d,data])=>n+(locked && d==='private'?0:
    [...data.items,...data.folders].filter(r=>r.pending_sync).length),0);
  const stored=()=>notice('📱 已存本机（待同步 '+pending()+' 条）');
  // Every write reads the latest committed snapshot in the same IndexedDB transaction.
  function transact(edit) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('vault','readwrite'), store=tx.objectStore('vault'), read=store.get('data');
      let next;
      read.onsuccess=()=>{
        next=read.result || fresh();
        if (edit) { next=edit(next); store.put(next,'data'); }
      };
      tx.oncomplete=()=>{state=next;resolve(next);};
      tx.onabort=()=>reject(tx.error);
    });
  }
  const cloud=s=>JSON.parse(JSON.stringify(s,(k,v)=>k==='pending_sync'||k.startsWith('grab_')?undefined:v));
  async function exchange() {
    const payloads=await Promise.all((await mailbox(config)).map(e=>crypt(config,e,false)));
    if (!payloads.length || payloads.some(s=>s.v!==1 || !s.domains)) throw Error('数据版本错误');
    const remote=payloads.reduce(merge_vault_payload,{domains:{},updated_at:''});
    const merged=await transact(s=>merge_vault_payload(s,remote));
    draw();
    const outgoing=cloud(merged);
    if (JSON.stringify(outgoing.domains)!==JSON.stringify(remote.domains)) {
      outgoing.updated_at=iso();
      await mailbox(config,await crypt(config,outgoing,true));
    }
    await transact(s=>{
      for (const d of Object.keys(lines)) for (const [table,key] of Object.entries(keys)) {
        const sent=new Map(outgoing.domains[d][table].map(r=>[r[key],r.updated_at]));
        for (const row of s.domains[d][table]) if (sent.get(row[key])===row.updated_at) delete row.pending_sync;
      }
      return s;
    });
    localStorage.vaultPull=Date.now();
  }
  async function sync() {
    if (!config) return notice('请先在「配对」中连接电脑');
    if (busy) return;
    if (!navigator.onLine) return stored();
    busy=true;
    notice('正在同步…');
    try {
      if (navigator.locks) await navigator.locks.request('inspiration-sync',exchange);
      else await exchange();
      if (pending()) stored(); else notice('✓ 同步完成 · '+new Date().toLocaleTimeString());
    } catch { notice('同步失败，本机记录已保留 · 待同步 '+pending()+' 条'); }
    finally { busy=false;draw(); }
  }
  async function pair(code) {
    if (busy) return notice('请等同步结束');
    try {
      const c=decode(unb64(code.trim().replace(/^VAULTPAIR1:/,'')));
      if (!['gitee_gist','github_gist','custom_kv'].includes(c.p) || !c.g || unb64(c.k).length!==32) throw Error();
      if (c.p==='custom_kv') {
        const {protocol,hostname,username,password,hash}=new URL(c.g);
        if (!hostname || username || password || hash || (protocol!=='https:' &&
            !(protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(hostname)))) throw Error();
      }
      if (config && (config.g!==c.g || config.p!==c.p)) {
        if (!confirm('切换新信箱将清空本机旧缓存并以新信箱数据为准，确认切换？')) return;
        busy=true;
        try { await transact(fresh); } finally { busy=false; }
      }
      localStorage.vaultPair=JSON.stringify(c);
      config=c;$('code').value='';draw();
      await sync();
    } catch { notice('配对码无效'); }
  }
  function chip(text,active,action) {
    const button=document.createElement('button');
    button.textContent=text;
    button.setAttribute('aria-pressed',active);
    button.onclick=action;
    return button;
  }
  function options(select,entries,value) {
    select.replaceChildren(...entries.map(([k,v])=>new Option(v,k)));
    if (entries.some(([k])=>k===value)) select.value=value;
  }
  function draw() {
    $('lock').textContent=locked ? '🔒 展开私人线' : '🙈 隐藏私人线';
    $('paired').textContent=config?'已配对 · '+config.p:'尚未配对';
    $('domains').hidden=tab==='settings';
    $('domains').style.display=tab==='settings'?'none':'flex';
    $('domains').replaceChildren(...Object.keys(lines).filter(d=>!locked||d==='screen').map(d=>
      chip(lines[d],domain===d,()=>{domain=d;selected='';$('folder').value='';draw();})));
    const data=state.domains[domain], used=new Map();
    for (const r of data.items) if (!r.deleted_at && r.created_at>(used.get(r.folder_name)||'')) used.set(r.folder_name,r.created_at);
    const folders=data.folders.filter(f=>!f.deleted_at).sort((a,b)=>
      (used.get(b.name)||'').localeCompare(used.get(a.name)||'') || a.sort_order-b.sort_order).map(f=>f.name);
    if (!folders.includes(selected)) selected=folders[0];
    $('folders').replaceChildren(...folders.map(f=>chip(f,selected===f,()=>{selected=f;draw();})),chip('+ 新建目录',false,addFolder));
    options($('folder'),[['','全部目录'],...folders.map(f=>[f,f])],$('folder').value);
    browse();
  }
  function browse() {
    const data=state.domains[domain], status=$('status').value, folder=$('folder').value, platform=$('platform').value;
    const graph=new Map(), extra=new Set();
    for (const row of data.synonyms) if (row.canonical) {
      const terms=[row.canonical,...row.aliases].map(t=>t.toLowerCase());
      for (const t of terms) graph.set(t,[...(graph.get(t)||[]),...terms]);
    }
    const tests=$('q').value.toLowerCase().split(/\s+/).filter(Boolean).map(word=>{
      if (word.startsWith('#')) return r=>r.tags.some(t=>t.toLowerCase()===word.slice(1));
      if (word.startsWith('date:')) return r=>r.created_at.slice(0,10)===word.slice(5);
      const terms=new Set([word]);
      for (const t of terms) for (const alias of graph.get(t)||[]) {terms.add(alias);if(alias!==word)extra.add(alias);}
      return (r,text)=>[...terms].some(t=>text.includes(t));
    });
    $('expansion').textContent=extra.size?'已联动同义词: '+[...extra].join(' · '):'';
    const list=$('results');
    list.replaceChildren();
    for (const r of [...data.items].sort((a,b)=>b.updated_at.localeCompare(a.updated_at))) {
      if (r.deleted_at || (folder && r.folder_name!==folder) ||
          (status==='active'?r.status==='archived':status!=='all' && status!==r.status)) continue;
      const urls=itemUrls(r);
      const text=[r.note,r.extracted_title,r.folder_name,r.tags,r.characters,r.project_id,...urls,r.raw_share_text].join('\n').toLowerCase();
      if (!tests.every(test=>test(r,text))) continue;
      const sources=urls.map(url=>{
        try { return detect_platform(url); } catch { return ''; }
      });
      if (platform && r.source_platform!==platform && !sources.includes(platform)) continue;
      const card=document.createElement('article'), select=document.createElement('select'), info=document.createElement('small');
      options(select,Object.entries(statusLabels),r.status);
      select.onchange=()=>changeStatus(r.item_id,select.value);
      info.textContent=r.folder_name+' · '+r.created_at.slice(0,10);
      card.append(select,info,[r.note,r.extracted_title,...r.characters,...r.tags.map(t=>'#'+t)].filter(Boolean).join('\n'));
      for (const [i,url] of urls.entries()) {
        if (!sources[i] || !/^https?:\/\//i.test(url)) continue;
        const link=document.createElement('a');
        link.href=url;link.textContent=platforms[sources[i]]+(urls.length>1?' #'+(i+1):'')+' ↗';
        link.target='_blank';link.rel='noreferrer';
        card.append(document.createElement('br'),link);
      }
      list.append(card);
    }
    if (!list.childElementCount) list.textContent='还没有匹配的灵感';
  }
  async function save(edit) {
    const d=domain;
    await transact(s=>{edit(s.domains[d]);s.updated_at=iso();return s;});
    draw();stored();
  }
  async function addFolder() {
    const name=prompt('新建目录')?.trim();
    if (!name) return;
    const now=iso();
    await save(data=>{
      const f=data.folders.find(f=>f.name===name);
      if (!f) data.folders.push({name,sort_order:100,created_at:now,updated_at:now,deleted_at:'',pending_sync:true});
      else if (f.deleted_at) Object.assign(f,{updated_at:now,deleted_at:'',pending_sync:true});
    });
    selected=name;draw();
  }
  async function changeStatus(id,status) {
    await save(data=>{
      const r=data.items.find(r=>r.item_id===id);
      r.updated_at=new Date(Math.max(Date.now(),Date.parse(r.updated_at)+1)).toISOString();
      r.status=status;r.pending_sync=true;
    });
    if (config && navigator.onLine) await sync();
  }
  function preview() {
    try {
      const r=sanitize_share_input($('raw').value);
      $('clean').textContent=r.urls.length>1 ? '已识别 '+r.urls.length+' 条链接 · '+[r.extracted_title,...r.urls].filter(Boolean).join('\n')
        : [r.extracted_title,r.url].filter(Boolean).join(' · ');
      const filled=!!$('raw').value.trim();
      $('append').hidden=!filled;
      $('accept').textContent=filled?'替换为新内容':'是，带入录入';
    } catch { $('clean').textContent='链接格式错误'; }
  }
  async function clipboard(manual=false) {
    try {
      const text=await navigator.clipboard.readText();
      $('banner').hidden=true;
      if ((!manual && (text===ignored || tab!=='entry')) || text.includes('VAULTPAIR1:') || text.includes('#pair=')) return;
      const r=sanitize_share_input(text), currentRawUrls=sanitize_share_input($('raw').value).urls;
      const alreadyInVault=u=>Object.entries(state.domains).some(([d,data])=>(!locked||d==='screen') &&
        data.items.some(i=>!i.deleted_at && itemUrls(i).includes(u)));
      const newUrls=r.urls.filter(u=>!currentRawUrls.includes(u) && (manual || !alreadyInVault(u)));
      if (!newUrls.length) {
        if (manual) notice(r.urls.length?'剪贴板链接已在当前输入框或库中':'未发现新链接');
        return;
      }
      candidate=text;
      $('detected').textContent='✨ 检测到剪贴板 '+(newUrls.length>1?newUrls.length+' 条链接':'链接')+'（'+platforms[r.source_platform]+'）';
      $('candidate').textContent=[r.extracted_title,...newUrls].filter(Boolean).join('\n');
      preview();
      $('banner').hidden=false;
    } catch { if (manual) notice('请在分享口令框中长按粘贴'); }
  }
  function switchTab(name) {
    tab=name;
    for (const button of document.querySelectorAll('[data-tab]')) {
      const active=button.dataset.tab===tab;
      button.setAttribute('aria-pressed',active);
      $(button.dataset.tab).hidden=!active;
    }
    $('capture').hidden=tab!=='entry';
    draw();
  }
  await transact();
  options($('status'),[['active','活跃全部'],['all','全部状态'],...Object.entries(statusLabels)]);
  options($('platform'),[['','全部平台'],...Object.entries(platforms)]);
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>switchTab(b.dataset.tab));
  $('lock').onclick=()=>{
    locked=!locked;localStorage.vaultLock=locked?'1':'0';
    if (locked) {
      if (domain==='private') for (const id of ['note','tags','raw','q']) $(id).value='';
      domain='screen';selected='';$('banner').hidden=true;preview();
    }
    draw();stored();
  };
  $('q').oninput=$('folder').onchange=$('status').onchange=$('platform').onchange=browse;
  $('raw').oninput=preview;
  $('read').onclick=()=>clipboard(true);
  $('dismiss').onclick=()=>{ignored=candidate;$('banner').hidden=true;};
  $('accept').onclick=()=>{$('raw').value=candidate;$('dismiss').click();preview();};
  $('append').onclick=()=>{$('raw').value+='\n'+candidate;$('dismiss').click();preview();};
  $('sync').onclick=sync;
  $('pair').onclick=()=>pair($('code').value);
  $('save').onclick=async()=>{
    const raw=$('raw').value.trim(), note=$('note').value.trim();
    if (!selected || (!note && !raw)) return notice('请选择目录并填写亮点或链接');
    $('save').disabled=true;
    try {
      const now=iso(), tags=[], characters=[];
      for (const t of $('tags').value.split(/[\s,，/]+/).filter(Boolean)) {
        if (t.startsWith('#')) tags.push(t.slice(1)); else characters.push(t);
      }
      const item={item_id:crypto.randomUUID(),folder_name:selected,raw_share_text:raw,...sanitize_share_input(raw),note,
        tags,characters,project_id:'',status:'todo',created_at:now,updated_at:now,deleted_at:'',pending_sync:true};
      await save(data=>data.items.push(item));
      for (const id of ['note','tags','raw']) $(id).value='';
      $('banner').hidden=true;preview();
      if (config && navigator.onLine) await sync();
    } catch {notice('未能保存，请检查链接和本机存储');}
    finally { $('save').disabled=false; }
  };
  $('raw').value=['title','text','url'].map(k=>share.get(k)).filter(Boolean).join('\n');
  preview();switchTab('entry');stored();
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) clipboard();});
  if (fragment) await pair(fragment);
  else {
    clipboard();
    if (config && Date.now()-Number(localStorage.vaultPull||0)>=30000) await sync();
  }
}
if (typeof document!=='undefined' && document.querySelector('#capture')) {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(()=>{});
  mobile().catch(()=>document.getElementById('notice').textContent='无法打开本机数据库');
}
