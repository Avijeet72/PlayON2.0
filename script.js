'use strict';
const STORAGE_KEY = 'playon2_playlists_v1';
const FAVORITES_KEY = 'playon2_favorite_channels_v1';
const sidebar = document.getElementById('sidebar');
const menuToggle = document.getElementById('menuToggle');
const currentPage = document.getElementById('currentPage');
const toast = document.getElementById('toast');
const modal = document.getElementById('playlistModal');
const modalStatus = document.getElementById('modalStatus');
let toastTimer = 0;
let selectedFileText = null;
let loadedChannels = [];
let activeCategory = 'All';
let channelRenderLimit = 240;

/* ==========================================
   STAGE 5 Â· PLAYBACK + MULTI-SERVER SYSTEM
   Existing playlist/favorites storage is untouched.
========================================== */
const playerVideo = document.getElementById('playonVideo');
let playerHls = null;
let playerSession = 0;
let playingChannelIndex = -1;
let currentChannelKey = '';
let currentServerIndex = 0;
let fallbackTimer = 0;
let triedServers = new Set();
const SERVER_STORAGE_KEY = 'playon2_channel_servers_v1';
let serverModalChannel = null;
let editingServerId = null;
let lastVolume = 1;

function readServerConfigs() {
  try { const v = JSON.parse(localStorage.getItem(SERVER_STORAGE_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch { return {}; }
}
function writeServerConfigs(data) {
  try { localStorage.setItem(SERVER_STORAGE_KEY, JSON.stringify(data)); return true; }
  catch { showToast('Could not save server settings. Browser storage may be full.'); return false; }
}
function channelStorageKey(channel) { return `${channel.playlistId}::${channel.index}::${channel.name}`; }
function getServers(channel) {
  const key = channelStorageKey(channel), config = readServerConfigs()[key];
  if (config && Array.isArray(config.servers) && config.servers.length) {
    const servers = config.servers.filter(s => s && typeof s.url === 'string' && s.url.trim());
    if (servers.length) return servers.map((s,i) => ({id:s.id || `srv_${i}`,name:s.name || `Server ${i+1}`,url:s.url,role:s.role || (i===0?'main':'backup')}));
  }
  return [{id:'legacy-main',name:'Main Server',url:channel.url,role:'main'}];
}
function saveServers(channel, servers) {
  const data = readServerConfigs();
  data[channelStorageKey(channel)] = {version:1,servers,updatedAt:Date.now()};
  return writeServerConfigs(data);
}
function setPlayerState(state, message) {
  const pill = document.getElementById('playerConnection'); pill.dataset.state = state;
  document.getElementById('connectionText').textContent = message;
}
function setPlayerLoading(loading) {
  document.getElementById('playerLoading').hidden = !loading;
  if (loading) document.getElementById('playerPlaceholder').hidden = true;
}
function showPlayerError(message) {
  clearTimeout(fallbackTimer); setPlayerLoading(false);
  document.getElementById('playerError').textContent = message;
  document.getElementById('playerError').hidden = false;
  document.getElementById('playerPlaceholder').hidden = true;
  setPlayerState('error', 'Playback error');
}
function clearPlayerError() { const e=document.getElementById('playerError'); e.hidden=true; e.textContent=''; }
function destroyCurrentStream() {
  clearTimeout(fallbackTimer); fallbackTimer=0;
  if (playerHls) { playerHls.destroy(); playerHls=null; }
  playerVideo.pause(); playerVideo.removeAttribute('src'); playerVideo.load();
}
function isHlsUrl(url) { return /\.m3u8(?:$|[?#])/i.test(url); }
function isBrowserUnsupportedProtocol(url) { return /^(rtmp|rtsp):/i.test(url); }
function updatePlayerChannel(channel,index) {
  document.getElementById('playerChannelName').textContent=channel.name;
  document.getElementById('playerMetaName').textContent=channel.name;
  document.getElementById('playerMetaGroup').textContent=channel.group || 'Live channel';
  const logo=document.getElementById('playerChannelLogo');
  if(channel.logo){logo.src=channel.logo;logo.hidden=false;logo.onerror=()=>{logo.hidden=true;};}else{logo.removeAttribute('src');logo.hidden=true;}
  document.getElementById('playerPlaceholder').hidden=true;
  document.getElementById('playerError').hidden=true;
  document.getElementById('manageCurrentServers').disabled=false;
  playingChannelIndex=index;
}
function updateActiveServerLabel(server) {
  document.getElementById('activeServerLabel').textContent = server ? `Server: ${server.name}` : 'Server: â€”';
  document.getElementById('playerFormat').textContent = server ? `${isHlsUrl(server.url)?'HLS Â· M3U8':'Direct media'} Â· ${server.role==='main'?'Main':'Backup'}` : 'Waiting for a stream';
}
function scheduleFallback(session, reason) {
  if (session !== playerSession || fallbackTimer) return;
  const channel=loadedChannels[playingChannelIndex]; if(!channel) return;
  const servers=getServers(channel);
  const next=servers.findIndex((s,i)=>i>currentServerIndex && !triedServers.has(s.id));
  const wrap=next<0 ? servers.findIndex((s,i)=>!triedServers.has(s.id)) : next;
  if(wrap<0){showPlayerError(`All ${servers.length} server(s) failed. ${reason || 'The stream is unavailable.'} Check the URLs or network access.`);return;}
  setPlayerState('connecting','Trying backup server');
  fallbackTimer=setTimeout(()=>{fallbackTimer=0;if(session!==playerSession)return;tryServer(wrap,session,reason);},650);
}
function serverFailed(session, reason) {
  if(session!==playerSession) return;
  clearTimeout(fallbackTimer); fallbackTimer=0;
  const channel=loadedChannels[playingChannelIndex]; if(!channel)return;
  const servers=getServers(channel); const current=servers[currentServerIndex];
  if(current) triedServers.add(current.id);
  scheduleFallback(session,reason);
}
function tryServer(serverIndex,session,priorReason='') {
  if(session!==playerSession)return;
  const channel=loadedChannels[playingChannelIndex]; if(!channel)return;
  const servers=getServers(channel); const server=servers[serverIndex];
  if(!server || triedServers.has(server.id)){scheduleFallback(session,priorReason);return;}
  currentServerIndex=serverIndex; triedServers.add(server.id);
  destroyCurrentStream(); clearPlayerError(); setPlayerLoading(true);
  setPlayerState('connecting',`Connecting Â· ${server.name}`); updateActiveServerLabel(server);
  if(isBrowserUnsupportedProtocol(server.url)){serverFailed(session,'This browser cannot play RTMP/RTSP directly.');return;}
  const startPlayback=()=>{
    if(session!==playerSession)return;
    playerVideo.play().then(()=>{if(session===playerSession){setPlayerLoading(false);setPlayerState('playing',`Playing Â· ${server.name}`);}}).catch(err=>{
      if(session!==playerSession)return;
      if(err && err.name==='NotAllowedError'){
        setPlayerLoading(false); document.getElementById('playerPlaceholder').hidden=false;
        document.getElementById('playerMessage').textContent='Tap Play to start (browser autoplay policy).';
        setPlayerState('ready',`Tap to play Â· ${server.name}`);
      } else serverFailed(session,'The browser could not start playback.');
    });
  };
  // A short connection watchdog advances to the next source without adding latency tuning.
  fallbackTimer=setTimeout(()=>{fallbackTimer=0;if(session===playerSession && playerVideo.readyState<2)serverFailed(session,'Connection timed out.');},6000);
  if(isHlsUrl(server.url)){
    if(appSettings.playbackMode!=='hlsjs' && playerVideo.canPlayType('application/vnd.apple.mpegurl')){playerVideo.src=server.url;playerVideo.load();return;}
    if(appSettings.playbackMode!=='native' && window.Hls && window.Hls.isSupported()){
      const instance=new Hls({enableWorker:true,lowLatencyMode:false,maxBufferLength:20,backBufferLength:10,manifestLoadingMaxRetry:1,levelLoadingMaxRetry:1,fragLoadingMaxRetry:1});
      playerHls=instance;
      let mediaRecovery=false;
      instance.on(Hls.Events.MEDIA_ATTACHED,()=>{if(session===playerSession)instance.loadSource(server.url);});
      instance.on(Hls.Events.MANIFEST_PARSED,()=>{if(session===playerSession)startPlayback();});
      instance.on(Hls.Events.ERROR,(_e,data)=>{
        if(session!==playerSession || !data.fatal)return;
        if(data.type===Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovery){mediaRecovery=true;instance.recoverMediaError();}
        else serverFailed(session,'HLS network or media error.');
      });
      instance.attachMedia(playerVideo);return;
    }
    serverFailed(session,'HLS is not supported in this browser.');return;
  }
  playerVideo.src=server.url; playerVideo.load();
}
function playSelectedChannel(index) {
  const channel=loadedChannels[index]; if(!channel)return;
  playerSession++; const session=playerSession;
  destroyCurrentStream(); clearPlayerError(); triedServers=new Set(); currentServerIndex=0;
  currentChannelKey=channelStorageKey(channel); updatePlayerChannel(channel,index);
  renderChannels();
  document.getElementById('playerSection').scrollIntoView({behavior:'smooth',block:'start'});
  const servers=getServers(channel);
  // The Main Server is always attempted first; then backups in saved order.
  const mainIndex=Math.max(0,servers.findIndex(s=>s.role==='main'));
  tryServer(mainIndex,session);
}
playerVideo.addEventListener('loadedmetadata',()=>{
  if(playingChannelIndex<0)return;
  clearTimeout(fallbackTimer);fallbackTimer=0;
  if(playerVideo.paused)playerVideo.play().catch(err=>{if(err && err.name==='NotAllowedError'){setPlayerLoading(false);document.getElementById('playerPlaceholder').hidden=false;document.getElementById('playerMessage').textContent='Tap Play to start (browser autoplay policy).';setPlayerState('ready','Tap to play');}});
});
playerVideo.addEventListener('loadstart',()=>{if(playingChannelIndex>=0){setPlayerLoading(true);setPlayerState('connecting','Connecting');}});
playerVideo.addEventListener('waiting',()=>{if(playingChannelIndex>=0)setPlayerState('buffering','Buffering');});
playerVideo.addEventListener('playing',()=>{clearTimeout(fallbackTimer);fallbackTimer=0;setPlayerLoading(false);clearPlayerError();setPlayerState('playing',`Playing Â· ${getServers(loadedChannels[playingChannelIndex])[currentServerIndex]?.name || 'Server'}`);document.getElementById('playerPlaceholder').hidden=true;});
playerVideo.addEventListener('canplay',()=>{setPlayerLoading(false);});
playerVideo.addEventListener('pause',()=>{document.getElementById('playerPlayPause').textContent='â–¶';});
playerVideo.addEventListener('play',()=>{document.getElementById('playerPlayPause').textContent='â…¡';});
playerVideo.addEventListener('error',()=>{
  if(playingChannelIndex<0)return;
  const code=playerVideo.error && playerVideo.error.code;
  const detail=code===4?'Unsupported format or codec.':code===2?'Network error or CORS restriction.':'The stream may be offline or unavailable.';
  serverFailed(playerSession,detail);
});
function stepChannel(direction){if(!loadedChannels.length)return;const next=playingChannelIndex+direction;if(next<0||next>=loadedChannels.length)return;playSelectedChannel(next);}
document.getElementById('playerPlayPause').addEventListener('click',()=>{
  if(playingChannelIndex<0)return;
  if(playerVideo.paused){if(!playerVideo.currentSrc && !playerVideo.src)playSelectedChannel(playingChannelIndex);else playerVideo.play().catch(()=>{});}else playerVideo.pause();
});
document.getElementById('playerPrevious').addEventListener('click',()=>stepChannel(-1));
document.getElementById('playerNext').addEventListener('click',()=>stepChannel(1));
document.getElementById('playerMute').addEventListener('click',()=>{playerVideo.muted=!playerVideo.muted;document.getElementById('playerMute').textContent=playerVideo.muted?'ðŸ”‡':'ðŸ”Š';});
document.getElementById('playerVolume').addEventListener('input',e=>{playerVideo.volume=Number(e.target.value);playerVideo.muted=playerVideo.volume===0;document.getElementById('playerMute').textContent=playerVideo.muted?'ðŸ”‡':'ðŸ”Š';});
document.getElementById('playerFullscreen').addEventListener('click',async()=>{const screen=document.getElementById('playerScreen');try{if(document.fullscreenElement)await document.exitFullscreen();else if(screen.requestFullscreen)await screen.requestFullscreen();else if(playerVideo.webkitEnterFullscreen)playerVideo.webkitEnterFullscreen();else showToast('Fullscreen is not supported by this browser.');}catch{showToast('Could not enter fullscreen. Tap the fullscreen button directly on the TV/PC first if required.');}});
document.getElementById('backToChannelList').addEventListener('click',()=>document.getElementById('channelsSection').scrollIntoView({behavior:'smooth',block:'start'}));

/* Per-channel server editor */
function openServerModal(channel){serverModalChannel=channel;editingServerId=null;document.getElementById('serverChannelName').textContent=channel.name;document.getElementById('serverModal').classList.add('open');document.getElementById('serverModal').setAttribute('aria-hidden','false');resetServerEditor();renderServerList();}
function closeServerModal(){document.getElementById('serverModal').classList.remove('open');document.getElementById('serverModal').setAttribute('aria-hidden','true');serverModalChannel=null;}
function resetServerEditor(){editingServerId=null;document.getElementById('serverEditorTitle').textContent='Add server';document.getElementById('serverName').value='';document.getElementById('serverUrl').value='';document.getElementById('serverModalStatus').textContent='';document.getElementById('saveServer').textContent='Save server';}
function renderServerList(){
  const wrap=document.getElementById('serverList');wrap.replaceChildren();if(!serverModalChannel)return;
  const servers=getServers(serverModalChannel);
  servers.forEach(server=>{
    const row=document.createElement('div');row.className='server-row';
    const info=document.createElement('div');info.className='server-row-info';
    const title=document.createElement('strong');title.textContent=server.name;
    const url=document.createElement('small');url.textContent=server.url;
    const role=document.createElement('span');role.className='server-role';role.textContent=server.role==='main'?'MAIN SERVER':'BACKUP SERVER';
    info.append(title,url,role);
    const actions=document.createElement('div');actions.className='server-row-actions';
    const edit=document.createElement('button');edit.type='button';edit.textContent='Edit';edit.addEventListener('click',()=>{editingServerId=server.id;document.getElementById('serverEditorTitle').textContent='Edit server';document.getElementById('serverName').value=server.name;document.getElementById('serverUrl').value=server.url;document.getElementById('saveServer').textContent='Update server';});
    const main=document.createElement('button');main.type='button';main.textContent=server.role==='main'?'Main âœ“':'Set Main';main.disabled=server.role==='main';main.addEventListener('click',()=>{const list=getServers(serverModalChannel).map(s=>({...s,role:s.id===server.id?'main':'backup'}));if(saveServers(serverModalChannel,list))renderServerList();});
    const del=document.createElement('button');del.type='button';del.textContent='Delete';del.disabled=servers.length<=1;del.addEventListener('click',()=>{if(!confirm(`Delete ${server.name}?`))return;let list=getServers(serverModalChannel).filter(s=>s.id!==server.id);if(!list.some(s=>s.role==='main'))list[0].role='main';saveServers(serverModalChannel,list);renderServerList();resetServerEditor();});
    actions.append(edit,main,del);row.append(info,actions);wrap.append(row);
  });
}
document.getElementById('saveServer').addEventListener('click',()=>{
  if(!serverModalChannel)return;
  const name=document.getElementById('serverName').value.trim();const url=document.getElementById('serverUrl').value.trim();
  if(!name)return document.getElementById('serverModalStatus').textContent='Enter a server name.';
  let parsed;try{parsed=new URL(url);}catch{return document.getElementById('serverModalStatus').textContent='Enter a valid stream URL.';}
  if(!['http:','https:','rtmp:','rtsp:'].includes(parsed.protocol))return document.getElementById('serverModalStatus').textContent='Only HTTP(S), RTMP or RTSP URLs are accepted.';
  let servers=getServers(serverModalChannel);
  if(editingServerId){servers=servers.map(s=>s.id===editingServerId?{...s,name,url}:s);}
  else servers.push({id:`srv_${makeId()}`,name,url,role:servers.length?'backup':'main'});
  if(saveServers(serverModalChannel,servers)){renderServerList();resetServerEditor();showToast('Server configuration saved.');}
});
document.getElementById('cancelServerEdit').addEventListener('click',resetServerEditor);
document.getElementById('closeServerModal').addEventListener('click',closeServerModal);
document.getElementById('manageCurrentServers').addEventListener('click',()=>{if(playingChannelIndex>=0)openServerModal(loadedChannels[playingChannelIndex]);});
document.getElementById('serverModal').addEventListener('click',e=>{if(e.target.id==='serverModal')closeServerModal();});

function readPlaylists() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); }
  catch { return []; }
}
function writePlaylists(items) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); return true; }
  catch { showToast('Storage is full. Try a smaller playlist file.'); return false; }
}
function readFavorites() {
  try { return JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]'); }
  catch { return []; }
}
function writeFavorites(items) {
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(items)); return true; }
  catch { showToast('Could not save favorites on this device.'); return false; }
}
function showToast(message) {
  toast.textContent = message; toast.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}
function countChannels(text) { return (text.match(/^#EXTINF:/gim) || []).length; }
function playlistNameFromText(text, fallback) {
  const match = text.match(/^#PLAYLIST:(.*)$/im);
  return match && match[1].trim() ? match[1].trim() : fallback;
}
function makeId() { return `${Date.now()}_${Math.random().toString(36).slice(2,8)}`; }

function renderPlaylists() {
  const items = readPlaylists();
  document.getElementById('playlistCount').textContent = items.length;
  const list = document.getElementById('playlistList');
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('div'); empty.className = 'empty-state playlist-empty';
    empty.innerHTML = '<div class="empty-icon">â–§</div><div><strong>No playlists added yet</strong><p>Add an M3U URL or upload a playlist file to get started.</p></div>';
    list.append(empty); updatePlaylistSelect(); return;
  }
  items.forEach(item => {
    const card = document.createElement('div'); card.className = 'playlist-card';
    const symbol = document.createElement('div'); symbol.className = 'playlist-symbol'; symbol.textContent = 'â–§';
    const info = document.createElement('div'); info.className = 'playlist-info';
    const name = document.createElement('strong'); name.textContent = item.name;
    const detail = document.createElement('small'); detail.textContent = item.sourceLabel;
    info.append(name, detail);
    const meta = document.createElement('div'); meta.className = 'playlist-meta';
    const total = document.createElement('strong'); total.textContent = `${item.channelCount} channels`;
    const kind = document.createElement('span'); kind.textContent = item.type === 'file' ? 'LOCAL FILE' : 'URL SOURCE';
    meta.append(total, kind);
    const open = document.createElement('button'); open.className = 'open-playlist-button'; open.type = 'button'; open.textContent = 'Open';
    open.addEventListener('click', () => openPlaylist(item.id));
    const del = document.createElement('button'); del.className = 'delete-button'; del.type = 'button'; del.textContent = 'Ã—'; del.setAttribute('aria-label', `Delete ${item.name}`);
    del.addEventListener('click', () => {
      if (!confirm(`Delete playlist "${item.name}"?`)) return;
      writePlaylists(readPlaylists().filter(p => p.id !== item.id));
      if (document.getElementById('activePlaylistSelect').value === item.id) clearChannelView();
      renderPlaylists(); showToast('Playlist deleted.');
    });
    card.append(symbol, info, meta, open, del); list.append(card);
  });
  updatePlaylistSelect();
}
function updatePlaylistSelect(selectedId = '') {
  const select = document.getElementById('activePlaylistSelect');
  const previous = selectedId || select.value;
  select.replaceChildren();
  const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Select a playlist'; select.append(placeholder);
  readPlaylists().forEach(p => {
    const option = document.createElement('option'); option.value = p.id; option.textContent = p.name; select.append(option);
  });
  if (readPlaylists().some(p => p.id === previous)) select.value = previous;
}
function parseM3U(text) {
  // Single-pass line scanner avoids allocating a second full array of lines for large playlists.
  const source = String(text || '').replace(/^\uFEFF/, '');
  const channels = [];
  let current = null;
  let offset = 0;
  while (offset < source.length) {
    let end = source.indexOf('\n', offset);
    if (end < 0) end = source.length;
    const line = source.slice(offset, end).trim();
    offset = end + 1;
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const comma = line.indexOf(',');
      const meta = comma >= 0 ? line.slice(0, comma) : line;
      const displayName = comma >= 0 ? line.slice(comma + 1).trim() : '';
      const attrs = {};
      const attrRegex = /([\w-]+)="([^"]*)"/g;
      let match;
      while ((match = attrRegex.exec(meta)) !== null) attrs[match[1].toLowerCase()] = match[2];
      current = {
        id: makeId(),
        name: displayName || attrs['tvg-name'] || 'Unknown Channel',
        logo: './icons/playon-channel-logo.jpg',
        group: attrs['group-title'] || 'Uncategorized',
        tvgId: attrs['tvg-id'] || '',
        url: ''
      };
    } else if (line.startsWith('#')) {
      continue;
    } else if (current && (/^https?:\/\//i.test(line) || line.startsWith('rtmp://') || line.startsWith('rtsp://'))) {
      current.url = line;
      channels.push(current);
      current = null;
    }
  }
  return channels;
}
function openPlaylist(id) {
  channelRenderLimit = 240;
  const playlist = readPlaylists().find(p => p.id === id);
  if (!playlist) return showToast('Playlist could not be found.');
  const parsed = parseM3U(playlist.content || '');
  loadedChannels = parsed.map((ch, index) => ({...ch, playlistId:id, playlistName:playlist.name, index}));
  activeCategory = 'All';
  updatePlaylistSelect(id);
  document.getElementById('channelSearch').value = '';
  renderChannelFilters();
  renderChannels();
  document.getElementById('channelsSection').scrollIntoView({behavior:'smooth'});
  currentPage.textContent = 'LIVE TV';
  document.querySelectorAll('.nav-item').forEach(nav => nav.classList.toggle('active', nav.dataset.page === 'Live TV'));
  showToast(`${parsed.length} channels loaded.`);
  if(remoteSocket && remoteSocket.readyState===WebSocket.OPEN) remoteSend({type:'catalog',channels:remoteCatalog(),currentIndex:playingChannelIndex});
}
function clearChannelView() {
  loadedChannels = [];
  renderChannelFilters(); renderChannels();
}
function renderChannelFilters() {
  const filters = document.getElementById('channelFilters');
  filters.replaceChildren();
  const categories = ['All', ...new Set(loadedChannels.map(ch => ch.group || 'Uncategorized'))];
  if (readFavorites().length) categories.push('Favorites');
  categories.forEach(category => {
    const button = document.createElement('button');
    button.className = `filter-chip${activeCategory === category ? ' active' : ''}`;
    button.dataset.category = category; button.textContent = category;
    button.addEventListener('click', () => { activeCategory = category; renderChannelFilters(); renderChannels(); });
    filters.append(button);
  });
}
function renderChannels() {
  const grid = document.getElementById('channelGrid');
  const search = document.getElementById('channelSearch').value.trim().toLowerCase();
  const favorites = readFavorites();
  const filtered = loadedChannels.filter(ch => {
    const key = `${ch.playlistId}::${ch.name}::${ch.url}`;
    const matchesCategory = activeCategory === 'All' ||
      (activeCategory === 'Favorites' ? favorites.includes(key) : ch.group === activeCategory);
    const matchesSearch = !search || `${ch.name} ${ch.group} ${ch.tvgId}`.toLowerCase().includes(search);
    return matchesCategory && matchesSearch;
  });
  document.getElementById('visibleChannelCount').textContent = filtered.length;
  grid.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('div'); empty.className = 'empty-state channel-empty';
    const icon = document.createElement('div'); icon.className = 'empty-icon'; icon.textContent = 'â–£';
    const copy = document.createElement('div');
    const strong = document.createElement('strong'); strong.textContent = loadedChannels.length ? 'No matching channels' : 'No channels to show';
    const p = document.createElement('p'); p.textContent = loadedChannels.length ? 'Try another category or search term.' : 'Add a playlist and open it to browse channels.';
    copy.append(strong,p); empty.append(icon,copy); grid.append(empty); return;
  }
  filtered.slice(0, channelRenderLimit).forEach(ch => {
    const key = `${ch.playlistId}::${ch.name}::${ch.url}`;
    const card = document.createElement('article'); card.className = `channel-card${loadedChannels.indexOf(ch) === playingChannelIndex ? ' is-active' : ''}`; card.tabIndex = 0; card.setAttribute('role', 'group'); card.setAttribute('aria-label', `Channel ${ch.name}`);
    const logo = document.createElement('div'); logo.className = 'channel-logo';
    if (ch.logo) {
      const img = document.createElement('img'); img.src = ch.logo; img.alt = ''; img.loading = 'lazy';
      img.onerror = () => { logo.textContent = (ch.name || 'TV').slice(0,2).toUpperCase(); };
      logo.append(img);
    } else logo.textContent = (ch.name || 'TV').slice(0,2).toUpperCase();
    const info = document.createElement('div'); info.className = 'channel-info';
    const name = document.createElement('strong'); name.textContent = ch.name;
    const group = document.createElement('small'); group.textContent = ch.group;
    info.append(name, group);
    const fav = document.createElement('button'); fav.type = 'button'; fav.className = `channel-fav${favorites.includes(key) ? ' is-fav' : ''}`;
    fav.textContent = favorites.includes(key) ? 'â™¥' : 'â™¡'; fav.setAttribute('aria-label', 'Toggle favorite');
    fav.addEventListener('click', () => {
      const current = readFavorites(); const index = current.indexOf(key);
      if (index >= 0) current.splice(index,1); else current.push(key);
      writeFavorites(current); renderChannelFilters(); renderChannels();
    });
    const play = document.createElement('button'); play.type = 'button'; play.className = 'channel-play'; play.textContent = 'â–¶'; play.setAttribute('aria-label', `Play ${ch.name}`);
    play.addEventListener('click', () => playSelectedChannel(loadedChannels.indexOf(ch)));
    const serversButton = document.createElement('button'); serversButton.type='button'; serversButton.className='channel-servers'; serversButton.textContent='â‹¯'; serversButton.title='Manage servers'; serversButton.setAttribute('aria-label', `Manage servers for ${ch.name}`); serversButton.addEventListener('click',()=>openServerModal(ch));
    card.addEventListener('click', event => { if (!event.target.closest('button')) playSelectedChannel(loadedChannels.indexOf(ch)); });
    card.addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && event.target === card) { event.preventDefault(); playSelectedChannel(loadedChannels.indexOf(ch)); } });
    card.append(logo,info,play,serversButton,fav); grid.append(card);
  });
  if (filtered.length > channelRenderLimit) {
    const more=document.createElement('button');more.type='button';more.className='load-more-channels';
    more.textContent=`Load next ${Math.min(240,filtered.length-channelRenderLimit)} of ${filtered.length-channelRenderLimit} remaining channels`;
    more.addEventListener('click',()=>{channelRenderLimit+=240;renderChannels();});grid.append(more);
  }
}
function openModal() {
  modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false');
  modalStatus.textContent = ''; modalStatus.className = 'modal-status';
}
function closeModal() { modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true'); }
function setStatus(message, type = '') { modalStatus.textContent = message; modalStatus.className = `modal-status ${type}`; }
function savePlaylist(item) {
  const items = readPlaylists();
  if (items.some(p => p.source === item.source && p.type === item.type)) {
    setStatus('This playlist source is already saved.', 'error'); return false;
  }
  items.unshift(item);
  if (!writePlaylists(items)) return false;
  renderPlaylists(); setStatus('Playlist saved successfully.', 'success');
  showToast('Playlist added to My Playlists.');
  setTimeout(closeModal, 850);
  return true;
}

document.querySelectorAll('[data-page]').forEach(el => el.addEventListener('click', () => {
  const page = el.dataset.page;
  currentPage.textContent = page.toUpperCase();
  document.querySelectorAll('.nav-item').forEach(nav => nav.classList.toggle('active', nav.dataset.page === page));
  sidebar.classList.remove('open');
  if (page === 'Home') window.scrollTo({top:0,behavior:'smooth'});
  else if (page === 'Playlists') document.getElementById('playlistSection').scrollIntoView({behavior:'smooth'});
  else if (page === 'Live TV') {
    if (loadedChannels.length) document.getElementById('channelsSection').scrollIntoView({behavior:'smooth'});
    else { document.getElementById('playlistSection').scrollIntoView({behavior:'smooth'}); showToast('Open a playlist to browse its channels.'); }
  } else if (page === 'Settings') settingsSection('general');
  else showToast(`${page} will be added in a later stage.`);
}));
menuToggle.addEventListener('click', () => sidebar.classList.toggle('open'));
document.getElementById('exploreButton').addEventListener('click', () => document.getElementById('playlistSection').scrollIntoView({behavior:'smooth'}));
document.getElementById('addPlaylistButton').addEventListener('click', openModal);
document.getElementById('addPlaylistTop').addEventListener('click', openModal);
document.getElementById('closeModal').addEventListener('click', closeModal);
document.getElementById('backToPlaylists').addEventListener('click', () => document.getElementById('playlistSection').scrollIntoView({behavior:'smooth'}));
document.getElementById('activePlaylistSelect').addEventListener('change', e => { if (e.target.value) openPlaylist(e.target.value); else clearChannelView(); });
document.getElementById('channelSearch').addEventListener('input', renderChannels);
modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; const remote=document.getElementById('remoteRoomModal'); const servers=document.getElementById('serverModal'); if(remote&&remote.classList.contains('open')){closeRemoteRoom();return;} if(servers&&servers.classList.contains('open')){closeServerModal();return;} if(modal.classList.contains('open'))closeModal(); });
document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === tab));
  document.getElementById('urlPanel').classList.toggle('hidden', tab.dataset.tab !== 'url');
  document.getElementById('filePanel').classList.toggle('hidden', tab.dataset.tab !== 'file');
  setStatus('');
}));
document.getElementById('playlistFile').addEventListener('change', e => {
  selectedFileText = e.target.files[0] || null;
  document.getElementById('selectedFile').textContent = selectedFileText ? selectedFileText.name : 'No file selected';
});
document.getElementById('saveFileButton').addEventListener('click', async () => {
  const file = selectedFileText;
  if (!file) return setStatus('Please choose an M3U or M3U8 file first.', 'error');
  if (file.size > 8 * 1024 * 1024) return setStatus('File is larger than 8 MB. Please use a smaller playlist.', 'error');
  try {
    const text = await file.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return setStatus('This does not look like a valid M3U playlist (#EXTM3U missing).', 'error');
    const name = document.getElementById('filePlaylistName').value.trim() || playlistNameFromText(text, file.name.replace(/\.m3u8?$/i, ''));
    savePlaylist({id:makeId(),name,source:file.name,sourceLabel:`Local file Â· ${file.name}`,type:'file',channelCount:countChannels(text),content:text,createdAt:Date.now()});
  } catch { setStatus('Could not read this file. Please try again.', 'error'); }
});
document.getElementById('saveUrlButton').addEventListener('click', async () => {
  const url = document.getElementById('playlistUrl').value.trim();
  const customName = document.getElementById('playlistName').value.trim();
  if (!url) return setStatus('Please enter a playlist URL.', 'error');
  try { new URL(url); } catch { return setStatus('Please enter a valid URL, including https://', 'error'); }
  if (!/^https?:$/.test(new URL(url).protocol)) return setStatus('Only HTTP or HTTPS playlist URLs are supported.', 'error');
  setStatus('Connecting to playlist sourceâ€¦');
  const button = document.getElementById('saveUrlButton'); button.disabled = true; button.textContent = 'Connectingâ€¦';
  try {
    const response = await fetch(url, {method:'GET'});
    if (!response.ok) throw new Error(`Server returned HTTP ${response.status}`);
    const text = await response.text();
    if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('The URL did not return a valid M3U playlist.');
    const name = customName || playlistNameFromText(text, 'Online Playlist');
    savePlaylist({id:makeId(),name,source:url,sourceLabel:url,type:'url',channelCount:countChannels(text),content:text,createdAt:Date.now()});
  } catch (err) {
    const reason = err && err.message ? err.message : 'Unknown network error';
    setStatus(`Could not fetch this URL. It may block browser access (CORS), require login, or be unreachable. Details: ${reason}`, 'error');
  } finally { button.disabled = false; button.innerHTML = 'Fetch &amp; Save Playlist <span>â†’</span>'; }
});
document.getElementById('searchButton').addEventListener('click', () => {
  document.getElementById('channelSearch').focus();
  document.getElementById('channelsSection').scrollIntoView({behavior:'smooth'});
});
document.addEventListener('click', e => {
  if (window.innerWidth <= 720 && sidebar.classList.contains('open') && !sidebar.contains(e.target) && !menuToggle.contains(e.target)) sidebar.classList.remove('open');
});
/* ==========================================
   STAGE 5 Â· REMOTE HOST BRIDGE
========================================== */
const WORKER_URL_KEY='playon2_remote_worker_url_v1';
let remoteSocket=null,remoteRoom=null,remoteHostToken=null;
function workerBase(){return (localStorage.getItem(WORKER_URL_KEY)||'').trim().replace(/\/$/,'');}
function remoteStatus(text){document.getElementById('remoteHostStatus').textContent=`Remote: ${text}`;}
function remoteSend(payload){if(remoteSocket && remoteSocket.readyState===WebSocket.OPEN)remoteSocket.send(JSON.stringify(payload));}
function remoteCatalog(){return loadedChannels.map((c,i)=>({index:i,name:c.name,group:c.group||'',logo:c.logo||''}));}
function startRemoteHostSocket(roomId,token){
  const base=workerBase();const wsUrl=base.replace(/^http/,'ws')+`/api/rooms/${encodeURIComponent(roomId)}/ws?token=${encodeURIComponent(token)}&role=host`;
  remoteSocket=new WebSocket(wsUrl);
  remoteSocket.addEventListener('open',()=>{remoteStatus('waiting for phone');remoteSend({type:'catalog',channels:remoteCatalog(),currentIndex:playingChannelIndex,playing:!playerVideo.paused,volume:playerVideo.volume,muted:playerVideo.muted});});
  remoteSocket.addEventListener('message',event=>{let msg;try{msg=JSON.parse(event.data);}catch{return;}
    if(msg.type==='paired'){remoteStatus('phone connected');document.getElementById('remoteRoomStatus').textContent='Phone connected.';}
    if(msg.type==='requestCatalog'){remoteSend({type:'catalog',channels:remoteCatalog(),currentIndex:playingChannelIndex,playing:!playerVideo.paused,volume:playerVideo.volume,muted:playerVideo.muted});}
    if(msg.type==='command'){
      const c=msg.command||{};
      if(c.action==='playPause'){if(playerVideo.paused)playerVideo.play().catch(()=>{});else playerVideo.pause();}
      else if(c.action==='play')playerVideo.play().catch(()=>{});
      else if(c.action==='pause')playerVideo.pause();
      else if(c.action==='next')stepChannel(1);
      else if(c.action==='previous')stepChannel(-1);
      else if(c.action==='volume'){playerVideo.volume=Math.max(0,Math.min(1,Number(c.value)||0));document.getElementById('playerVolume').value=playerVideo.volume;}
      else if(c.action==='mute'){playerVideo.muted=!!c.value;document.getElementById('playerMute').textContent=playerVideo.muted?'ðŸ”‡':'ðŸ”Š';}
      else if(c.action==='select' && Number.isInteger(c.index) && loadedChannels[c.index])playSelectedChannel(c.index);
      else if(c.action==='search'){
        document.getElementById('channelSearch').value=String(c.query||'').slice(0,100);renderChannels();
        remoteSend({type:'searchResults',channels:loadedChannels.map((ch,i)=>({index:i,name:ch.name,group:ch.group||''})).filter(ch=>`${ch.name} ${ch.group}`.toLowerCase().includes(String(c.query||'').toLowerCase())).slice(0,80)});
      }
      remoteSend({type:'state',currentIndex:playingChannelIndex,playing:!playerVideo.paused,volume:playerVideo.volume,muted:playerVideo.muted});
    }
  });
  remoteSocket.addEventListener('close',()=>{remoteStatus('disconnected');remoteSocket=null;});
  remoteSocket.addEventListener('error',()=>remoteStatus('connection error'));
}
async function createRemoteRoom(){
  const base=workerBase();if(!base){const entered=prompt('Enter your deployed Worker URL (for example https://playon-remote.example.workers.dev):');if(!entered)return;try{const u=new URL(entered);if(!/^https?:$/.test(u.protocol))throw 0;localStorage.setItem(WORKER_URL_KEY,u.origin);}catch{return showToast('Invalid Worker URL.');}}
  const api=workerBase();
  try{
    const response=await fetch(api+'/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})});
    if(!response.ok)throw new Error(`Worker returned ${response.status}`);
    const data=await response.json();remoteRoom=data.roomId;remoteHostToken=data.hostToken;
    document.getElementById('pairingCode').textContent=data.pairingCode;
    document.getElementById('roomIdText').textContent=`Room ID: ${data.roomId} Â· Expires in 10 minutes`;
    document.getElementById('remoteRoomStatus').textContent='Waiting for phone pairingâ€¦';
    document.getElementById('remoteRoomModal').classList.add('open');document.getElementById('remoteRoomModal').setAttribute('aria-hidden','false');
    startRemoteHostSocket(remoteRoom,remoteHostToken);
  }catch(err){showToast(`Could not create remote room: ${err.message}. Deploy the Worker and set its URL.`);}
}
function closeRemoteRoom(){if(remoteSocket){remoteSocket.close();remoteSocket=null;}remoteRoom=null;remoteHostToken=null;remoteStatus('not connected');document.getElementById('remoteRoomModal').classList.remove('open');document.getElementById('remoteRoomModal').setAttribute('aria-hidden','true');}
document.getElementById('createRemoteRoom').addEventListener('click',createRemoteRoom);
document.getElementById('closeRemoteRoom').addEventListener('click',closeRemoteRoom);
document.getElementById('closeRemoteSession').addEventListener('click',closeRemoteRoom);
document.getElementById('remoteRoomModal').addEventListener('click',e=>{if(e.target.id==='remoteRoomModal')closeRemoteRoom();});

renderPlaylists();
renderChannelFilters();
renderChannels();


/* ==========================================
   STAGE 6 Â· SETTINGS, BACKUP & PERFORMANCE
   New keys are namespaced; Stage 5 keys remain unchanged.
========================================== */
const SETTINGS_KEY = 'playon2_settings_v1';
const LAST_CHANNEL_KEY = 'playon2_last_channel_v1';
const REMOTE_WORKER_KEY = 'playon2_remote_worker_url_v1';
const APP_VERSION = '2.0.7';
const DEFAULT_SETTINGS = Object.freeze({theme:'dark',language:'en',playbackMode:'auto',defaultVolume:100,rememberChannel:true,autoPlayLaunch:false,autoPlayNext:false,showLogo:true,showControls:true,fullscreen:'off',aspect:'original',accent:'#ff5964',density:'comfortable',cardShape:'rounded'});
function normalizeSettings(value){const v=value&&typeof value==='object'?value:{};const oneOf=(x,values,fallback)=>values.includes(x)?x:fallback;const accents=['#ff5964','#ff8a93','#7c9cff','#bd8cff','#ffb86b'];return {theme:oneOf(v.theme,['dark','light','system'],DEFAULT_SETTINGS.theme),language:oneOf(v.language,['en','bn'],DEFAULT_SETTINGS.language),playbackMode:oneOf(v.playbackMode,['auto','native','hlsjs'],DEFAULT_SETTINGS.playbackMode),defaultVolume:Number.isFinite(Number(v.defaultVolume))?Math.max(0,Math.min(100,Number(v.defaultVolume))):DEFAULT_SETTINGS.defaultVolume,rememberChannel:typeof v.rememberChannel==='boolean'?v.rememberChannel:DEFAULT_SETTINGS.rememberChannel,autoPlayLaunch:typeof v.autoPlayLaunch==='boolean'?v.autoPlayLaunch:DEFAULT_SETTINGS.autoPlayLaunch,autoPlayNext:typeof v.autoPlayNext==='boolean'?v.autoPlayNext:DEFAULT_SETTINGS.autoPlayNext,showLogo:typeof v.showLogo==='boolean'?v.showLogo:DEFAULT_SETTINGS.showLogo,showControls:typeof v.showControls==='boolean'?v.showControls:DEFAULT_SETTINGS.showControls,fullscreen:oneOf(v.fullscreen,['off','manual-play'],DEFAULT_SETTINGS.fullscreen),aspect:oneOf(v.aspect,['original','fit','fill'],DEFAULT_SETTINGS.aspect),accent:accents.includes(v.accent)?v.accent:DEFAULT_SETTINGS.accent,density:oneOf(v.density,['comfortable','compact'],DEFAULT_SETTINGS.density),cardShape:oneOf(v.cardShape,['rounded','square'],DEFAULT_SETTINGS.cardShape)};}
function readAppSettings(){try{return normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY)||'{}'));}catch{return {...DEFAULT_SETTINGS};}}
let appSettings=readAppSettings();
function saveAppSettings(){try{localStorage.setItem(SETTINGS_KEY,JSON.stringify(appSettings));return true;}catch{showToast('Could not save settings. Browser storage may be full.');return false;}}
function applyAppSettings(){
  document.body.dataset.theme=appSettings.theme;
  document.documentElement.style.setProperty('--accent',appSettings.accent);
  document.body.classList.toggle('density-compact',appSettings.density==='compact');
  document.body.classList.toggle('card-square',appSettings.cardShape==='square');
  document.body.classList.toggle('hide-player-controls',!appSettings.showControls);
  document.body.classList.toggle('hide-channel-logo',!appSettings.showLogo);
  playerVideo.classList.toggle('aspect-fill',appSettings.aspect==='fill');
  playerVideo.classList.toggle('aspect-fit',appSettings.aspect==='fit');
  playerVideo.classList.toggle('aspect-original',appSettings.aspect==='original');
  playerVideo.volume=Math.max(0,Math.min(1,Number(appSettings.defaultVolume)/100));
  const volume=document.getElementById('playerVolume');if(volume)volume.value=playerVideo.volume;
  const controls={settingTheme:'theme',settingLanguage:'language',settingPlaybackMode:'playbackMode',settingDefaultVolume:'defaultVolume',settingRememberChannel:'rememberChannel',settingAutoLaunch:'autoPlayLaunch',settingAutoNext:'autoPlayNext',settingShowLogo:'showLogo',settingShowControls:'showControls',settingFullscreen:'fullscreen',settingAspect:'aspect',settingDensity:'density',settingCardShape:'cardShape'};
  Object.entries(controls).forEach(([id,key])=>{const el=document.getElementById(id);if(!el)return;if(el.type==='checkbox')el.checked=!!appSettings[key];else el.value=String(appSettings[key]);});
  document.getElementById('defaultVolumeValue').textContent=`${appSettings.defaultVolume}%`;
  document.querySelectorAll('[data-accent]').forEach(b=>{b.classList.toggle('active',b.dataset.accent===appSettings.accent);b.style.setProperty('--swatch',b.dataset.accent);});
}
function settingsSection(tab='general'){
  document.getElementById('settingsSection').scrollIntoView({behavior:'smooth',block:'start'});
  document.querySelectorAll('[data-settings-tab]').forEach(b=>b.classList.toggle('active',b.dataset.settingsTab===tab));
  document.querySelectorAll('[data-settings-panel]').forEach(p=>p.classList.toggle('active',p.dataset.settingsPanel===tab));
  currentPage.textContent='SETTINGS';document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.dataset.page==='Settings'));
  if(tab==='storage')refreshStorageInfo();if(tab==='backup')refreshBackupPlaylistSelect();
}
function downloadBlob(filename,content,type='application/octet-stream'){
  const blob=new Blob([content],{type});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function safeFilename(value){return String(value||'playon').replace(/[^a-z0-9-_]+/gi,'_').replace(/^_+|_+$/g,'').slice(0,64)||'playon';}
function channelMetadataForPlaylist(playlist){
  const lines=String(playlist.content||'').replace(/^\uFEFF/,'').split(/\r?\n/);const result=[];let pending=null;
  for(const raw of lines){const line=raw.trim();if(!line)continue;if(line.startsWith('#EXTINF:')){const comma=line.indexOf(',');const meta=comma>=0?line.slice(0,comma):line;const attrs={};let m;const rx=/([\w-]+)="([^"]*)"/g;while((m=rx.exec(meta)))attrs[m[1].toLowerCase()]=m[2];pending={name:(comma>=0?line.slice(comma+1).trim():'')||attrs['tvg-name']||'Unknown Channel',logo:'./icons/playon-channel-logo.jpg',group:attrs['group-title']||'Uncategorized',tvgId:attrs['tvg-id']||''};}else if(pending&&!line.startsWith('#')&&/^(https?:|rtmp:|rtsp:)/i.test(line)){result.push({...pending,url:line,index:result.length});pending=null;}}
  return result;
}
function countDuplicateChannels(playlist){const seen=new Set();let duplicates=0;for(const ch of channelMetadataForPlaylist(playlist)){const key=`${ch.name.toLowerCase()}::${ch.url}`;if(seen.has(key))duplicates++;else seen.add(key);}return duplicates;}
function createBackupObject(){
  const playlists=readPlaylists();
  return {format:'PlayON-Backup',schemaVersion:1,appVersion:APP_VERSION,createdAt:new Date().toISOString(),data:{playlists,channelMetadata:playlists.map(p=>({playlistId:p.id,channels:channelMetadataForPlaylist(p)})),favorites:readFavorites(),serverConfigs:readServerConfigs(),settings:appSettings,remoteWorkerUrl:localStorage.getItem(REMOTE_WORKER_KEY)||'',legacyRemoteWorkerUrl:localStorage.getItem('playon2_remote_worker_url_v1')||''}};
}
function validateBackup(data){
  if(!data||data.format!=='PlayON-Backup'||!Number.isInteger(data.schemaVersion)||data.schemaVersion<1||data.schemaVersion>1||!data.data||!Array.isArray(data.data.playlists)||!Array.isArray(data.data.favorites)||!data.data.serverConfigs||typeof data.data.serverConfigs!=='object')throw new Error('Unsupported or invalid PlayON backup file.');
  const ids=new Set(),sources=new Set();
  for(const p of data.data.playlists){if(!p||typeof p!=='object'||typeof p.name!=='string'||typeof p.content!=='string'||!p.content.trimStart().startsWith('#EXTM3U')||typeof p.source!=='string'||!['url','file'].includes(p.type))throw new Error('A playlist entry is invalid or its M3U content is missing.');if(p.id&&ids.has(String(p.id)))throw new Error('Duplicate playlist IDs found in backup.');if(p.id)ids.add(String(p.id));const sourceKey=`${p.type}::${p.source}`;if(sources.has(sourceKey))throw new Error('Duplicate playlist sources found in backup.');sources.add(sourceKey);}
  if(data.data.favorites.some(x=>typeof x!=='string'))throw new Error('Favorites data is invalid.');
  if(Array.isArray(data.data.serverConfigs)||Object.values(data.data.serverConfigs).some(v=>!v||typeof v!=='object'||!Array.isArray(v.servers)||v.servers.some(s=>!s||typeof s.url!=='string'||!s.url.trim())))throw new Error('Channel server configuration is invalid.');
  return true;
}
function normalizeRestoredPlaylists(items){const seen=new Set();return items.map((p,i)=>({...p,id:String(p.id||makeId()),name:p.name.trim()||`Playlist ${i+1}`,channelCount:Number.isFinite(Number(p.channelCount))?Number(p.channelCount):countChannels(p.content)})).filter(p=>{const k=`${p.type}::${p.source}`;if(seen.has(k))return false;seen.add(k);return true;});}
function exportFullBackup(){downloadBlob(`PlayON-Backup-${new Date().toISOString().slice(0,10)}.json`,JSON.stringify(createBackupObject(),null,2),'application/json');document.getElementById('backupStatus').textContent='Backup file exported.';}
async function restoreBackupFile(file){if(!file)return;if(file.size>30*1024*1024)throw new Error('Backup is larger than 30 MB.');const parsed=JSON.parse(await file.text());validateBackup(parsed);const oldPlaylists=readPlaylists();const incoming=normalizeRestoredPlaylists(parsed.data.playlists);const oldSources=new Set(oldPlaylists.map(p=>`${p.type}::${p.source}`));const duplicates=incoming.filter(p=>oldSources.has(`${p.type}::${p.source}`)).length;const duplicateChannels=incoming.reduce((n,p)=>n+countDuplicateChannels(p),0);
  const warning=`Restore this PlayON backup?\n\n${incoming.length} playlists, ${parsed.data.favorites.length} favorites and channel server settings will be restored.\n${duplicates} playlist source(s) match entries currently on this device and will be replaced by the backup copy.\n${duplicateChannels} repeated channel entry/entries were detected inside the backup; they will be kept in source order (not merged), so channel-specific server settings remain correctly associated.\n\nCurrent playlists and favorites will be overwritten. Export a backup first if needed.`;
  if(!confirm(warning))return;
  const previous={playlists:localStorage.getItem(STORAGE_KEY),favorites:localStorage.getItem(FAVORITES_KEY),servers:localStorage.getItem(SERVER_STORAGE_KEY),settings:localStorage.getItem(SETTINGS_KEY)};
  try{
    // Restore is transactional: roll back all keys if any write fails.
    localStorage.setItem(STORAGE_KEY,JSON.stringify(incoming));localStorage.setItem(FAVORITES_KEY,JSON.stringify([...new Set(parsed.data.favorites)]));localStorage.setItem(SERVER_STORAGE_KEY,JSON.stringify(parsed.data.serverConfigs));
    if(parsed.data.settings&&typeof parsed.data.settings==='object'){appSettings=normalizeSettings(parsed.data.settings);localStorage.setItem(SETTINGS_KEY,JSON.stringify(appSettings));}
    if(typeof parsed.data.remoteWorkerUrl==='string'){if(parsed.data.remoteWorkerUrl)localStorage.setItem(REMOTE_WORKER_KEY,parsed.data.remoteWorkerUrl);else localStorage.removeItem(REMOTE_WORKER_KEY);}
    renderPlaylists();if(loadedChannels.length){const active=document.getElementById('activePlaylistSelect').value;if(active&&incoming.some(p=>p.id===active))openPlaylist(active);else clearChannelView();}
    applyAppSettings();refreshStorageInfo();document.getElementById('backupStatus').textContent=`Restore complete. ${incoming.length} playlists imported; ${duplicates} existing source match(es) replaced; ${duplicateChannels} repeated channel entry/entries preserved.`;showToast('PlayON backup restored.');
  }catch(err){appSettings=previous.settings?normalizeSettings(JSON.parse(previous.settings)):{...DEFAULT_SETTINGS};[['playlists',STORAGE_KEY],['favorites',FAVORITES_KEY],['servers',SERVER_STORAGE_KEY],['settings',SETTINGS_KEY]].forEach(([k,key])=>{try{if(previous[k]===null)localStorage.removeItem(key);else localStorage.setItem(key,previous[k]);}catch{}});throw new Error(`Restore could not be completed. Existing data was rolled back. ${err.message}`);}
}
function makeM3U(playlist){return String(playlist.content||'').replace(/^\uFEFF/,'');}
function exportPlaylistM3U(id){const p=readPlaylists().find(x=>x.id===id);if(!p){showToast('Select a saved playlist first.');return;}downloadBlob(`${safeFilename(p.name)}.m3u`,makeM3U(p),'audio/x-mpegurl');}
function exportAllM3U(){const all=readPlaylists();if(!all.length)return showToast('No playlists to export.');const lines=['#EXTM3U'];for(const p of all){lines.push(`#PLAYLIST:${p.name}`);lines.push(...makeM3U(p).split(/\r?\n/).filter((line,i)=>!(i===0&&line.trim().startsWith('#EXTM3U'))));}downloadBlob('PlayON-All-Playlists.m3u',lines.join('\n'),'audio/x-mpegurl');}
function exportFavoritesM3U(){const favorites=new Set(readFavorites());const lines=['#EXTM3U'];let count=0;for(const p of readPlaylists()){for(const ch of channelMetadataForPlaylist(p)){const key=`${p.id}::${ch.name}::${ch.url}`;if(!favorites.has(key))continue;lines.push(`#EXTINF:-1 tvg-id="${ch.tvgId}" tvg-logo="${ch.logo}" group-title="${ch.group}",${ch.name}`,ch.url);count++;}}if(!count)return showToast('No favorite channels found in saved playlists.');downloadBlob('PlayON-Favorites.m3u',lines.join('\n'),'audio/x-mpegurl');}
function exportPlaylistConfiguration(){const backup=createBackupObject();const config={format:'PlayON-Playlist-Configuration',schemaVersion:1,createdAt:backup.createdAt,playlists:backup.data.playlists.map(({content,...p})=>p),channelMetadata:backup.data.channelMetadata,serverConfigs:backup.data.serverConfigs};downloadBlob('PlayON-Playlist-Configuration.json',JSON.stringify(config,null,2),'application/json');}
async function refreshStorageInfo(){
  const playlists=readPlaylists(),favorites=readFavorites();let channelCount=0;playlists.forEach(p=>channelCount+=Number(p.channelCount)||countChannels(p.content||''));
  document.getElementById('storagePlaylistCount').textContent=playlists.length;document.getElementById('storageChannelCount').textContent=channelCount;document.getElementById('storageFavoriteCount').textContent=favorites.length;
  let bytes=0;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&k.startsWith('playon2_')){const v=localStorage.getItem(k)||'';bytes+=(k.length+v.length)*2;}}
  document.getElementById('storageDataSize').textContent=bytes<1024?`${bytes} B`:`${(bytes/1024).toFixed(1)} KB`;
  const quotaText=document.getElementById('storageQuotaText'),bar=document.getElementById('storageQuotaBar');
  if(navigator.storage&&navigator.storage.estimate){try{const e=await navigator.storage.estimate();if(e.quota&&Number.isFinite(e.usage)){const pct=Math.min(100,e.usage/e.quota*100);quotaText.textContent=`${(e.usage/1048576).toFixed(1)} MB / ${(e.quota/1048576).toFixed(0)} MB (${pct.toFixed(1)}%)`;bar.style.width=`${pct}%`;}else quotaText.textContent='Not reported by browser';}catch{quotaText.textContent='Not available';}}else quotaText.textContent='Not supported by this browser';
}
function refreshBackupPlaylistSelect(){const select=document.getElementById('individualPlaylistSelect'),old=select.value;select.replaceChildren(new Option('Select playlist',''));readPlaylists().forEach(p=>select.add(new Option(p.name,p.id)));if(readPlaylists().some(p=>p.id===old))select.value=old;}
async function clearPlayOnCache(){if(!('caches'in window)){showToast('Cache Storage is not supported by this browser.');return;}try{const keys=await caches.keys();const own=keys.filter(k=>/^playon(?:-|_)/i.test(k));await Promise.all(own.map(k=>caches.delete(k)));showToast(own.length?`${own.length} PlayON cache(s) cleared.`:'No PlayON cache entries found.');}catch{showToast('Could not clear browser cache entries.');}}
function resetAppSettings(){if(!confirm('Reset PlayON preferences to defaults? Your playlists, favorites, server configurations and Remote setup will remain unchanged.'))return;appSettings={...DEFAULT_SETTINGS};saveAppSettings();applyAppSettings();showToast('App settings restored to defaults.');}
function resetAllPlayOnData(){if(!confirm('RESET ALL PLAYON DATA? This deletes playlists, favorites, channel servers, Remote configuration and settings from this browser. This cannot be undone. Export a backup first.'))return;if(!confirm('Final confirmation: permanently delete all PlayON data on this device?'))return;const keys=[STORAGE_KEY,FAVORITES_KEY,SERVER_STORAGE_KEY,SETTINGS_KEY,LAST_CHANNEL_KEY,REMOTE_WORKER_KEY,'playon_remote_worker','playon_remote_room','playon_remote_token'];keys.forEach(k=>localStorage.removeItem(k));destroyCurrentStream();playingChannelIndex=-1;currentChannelKey='';if(remoteSocket){try{remoteSocket.close();}catch{}remoteSocket=null;}loadedChannels=[];appSettings={...DEFAULT_SETTINGS};applyAppSettings();renderPlaylists();clearChannelView();refreshStorageInfo();showToast('All PlayON data on this device was reset.');}
function rememberCurrentChannel(channel){if(!appSettings.rememberChannel||!channel)return;try{localStorage.setItem(LAST_CHANNEL_KEY,JSON.stringify({playlistId:channel.playlistId,index:channel.index,name:channel.name,at:Date.now()}));}catch{}}
function restoreLastChannelOnLaunch(){if(!appSettings.rememberChannel||!appSettings.autoPlayLaunch)return;let saved;try{saved=JSON.parse(localStorage.getItem(LAST_CHANNEL_KEY)||'null');}catch{return;}if(!saved||!saved.playlistId)return;const p=readPlaylists().find(x=>x.id===saved.playlistId);if(!p)return;openPlaylist(p.id);const index=Number(saved.index);if(Number.isInteger(index)&&loadedChannels[index]){setTimeout(()=>playSelectedChannel(index),250);}}

// Settings navigation and persisted controls.
document.querySelectorAll('[data-settings-tab]').forEach(b=>b.addEventListener('click',()=>settingsSection(b.dataset.settingsTab)));
const settingBindings={settingTheme:'theme',settingLanguage:'language',settingPlaybackMode:'playbackMode',settingFullscreen:'fullscreen',settingAspect:'aspect',settingDensity:'density',settingCardShape:'cardShape'};
Object.entries(settingBindings).forEach(([id,key])=>document.getElementById(id).addEventListener('change',e=>{appSettings[key]=e.target.value;saveAppSettings();applyAppSettings();}));
const checkBindings={settingRememberChannel:'rememberChannel',settingAutoLaunch:'autoPlayLaunch',settingAutoNext:'autoPlayNext',settingShowLogo:'showLogo',settingShowControls:'showControls'};
Object.entries(checkBindings).forEach(([id,key])=>document.getElementById(id).addEventListener('change',e=>{appSettings[key]=e.target.checked;saveAppSettings();applyAppSettings();}));
document.getElementById('settingDefaultVolume').addEventListener('input',e=>{appSettings.defaultVolume=Number(e.target.value);document.getElementById('defaultVolumeValue').textContent=`${appSettings.defaultVolume}%`;playerVideo.volume=appSettings.defaultVolume/100;document.getElementById('playerVolume').value=playerVideo.volume;saveAppSettings();});
document.querySelectorAll('[data-accent]').forEach(b=>b.addEventListener('click',()=>{appSettings.accent=b.dataset.accent;saveAppSettings();applyAppSettings();}));
document.getElementById('clearCacheButton').addEventListener('click',clearPlayOnCache);document.getElementById('clearCacheStorageButton').addEventListener('click',clearPlayOnCache);document.getElementById('resetSettingsButton').addEventListener('click',resetAppSettings);document.getElementById('resetAllDataButton').addEventListener('click',resetAllPlayOnData);
document.getElementById('generalStorageLink').addEventListener('click',()=>settingsSection('storage'));document.getElementById('refreshStorageButton').addEventListener('click',refreshStorageInfo);
document.getElementById('exportBackupButton').addEventListener('click',exportFullBackup);document.getElementById('exportAllM3UButton').addEventListener('click',exportAllM3U);document.getElementById('exportFavoritesButton').addEventListener('click',exportFavoritesM3U);document.getElementById('exportPlaylistConfigButton').addEventListener('click',exportPlaylistConfiguration);document.getElementById('exportIndividualM3UButton').addEventListener('click',()=>exportPlaylistM3U(document.getElementById('individualPlaylistSelect').value));
document.getElementById('backupFileInput').addEventListener('change',async e=>{const file=e.target.files[0];if(!file)return;try{await restoreBackupFile(file);}catch(err){document.getElementById('backupStatus').textContent=err.message;showToast(err.message);}finally{e.target.value='';}});
// Preserve existing nav routes; Settings now opens the real settings screen.
// Player preference integration; all changes remain opt-in and browser-policy aware.
const stage5PlaySelectedChannel=playSelectedChannel;
playSelectedChannel=function(index){const ch=loadedChannels[index];stage5PlaySelectedChannel(index);if(ch){rememberCurrentChannel(ch);if(appSettings.fullscreen==='manual-play'&&document.fullscreenEnabled){const screen=document.getElementById('playerScreen');if(screen&&screen.requestFullscreen)screen.requestFullscreen().catch(()=>{});}}};
if(appSettings.playbackMode==='hlsjs'){
  // Playback selection is read in tryServer below; no eager network activity is introduced.
}
playerVideo.addEventListener('volumechange',()=>{const v=document.getElementById('playerVolume');if(v&&document.activeElement!==v){v.value=playerVideo.volume;}if(!playerVideo.muted&&playerVideo.volume>0){appSettings.defaultVolume=Math.round(playerVideo.volume*100);saveAppSettings();}});
playerVideo.addEventListener('ended',()=>{if(appSettings.autoPlayNext)stepChannel(1);});
// Channel cards are rendered in bounded batches inside renderChannels().
// Stage 7 preparation: small, optional API for a future native Android WebView host.
function handlePlayONBack(){
  const overlays=[['remoteRoomModal',closeRemoteRoom],['serverModal',closeServerModal],['playlistModal',closeModal]];
  for(const [id,close] of overlays){const el=document.getElementById(id);if(el&&el.classList.contains('open')){close();return true;}}
  if(sidebar.classList.contains('open')){sidebar.classList.remove('open');return true;}
  if(document.fullscreenElement&&document.exitFullscreen){document.exitFullscreen().catch(()=>{});return true;}
  if(window.scrollY>0){window.scrollTo({top:0,behavior:'smooth'});return true;}
  return false;
}
window.PlayONBridge=Object.freeze({version:APP_VERSION,handleBack:handlePlayONBack,playChannel:index=>{if(Number.isInteger(index)&&index>=0&&index<loadedChannels.length){playSelectedChannel(index);return true;}return false;},getSnapshot:()=>({version:APP_VERSION,playlistCount:readPlaylists().length,channelCount:loadedChannels.length,currentChannel:loadedChannels[playingChannelIndex]?.name||null,playing:!playerVideo.paused})});
window.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)||event.target.matches('input,textarea,select,video'))return;const focusables=[...document.querySelectorAll('button:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])')].filter(el=>el.getClientRects().length);const current=document.activeElement;if(!focusables.length)return;if(!focusables.includes(current)){const first=event.key==='ArrowUp'||event.key==='ArrowLeft'?focusables[focusables.length-1]:focusables[0];event.preventDefault();first.focus();return;}const a=current.getBoundingClientRect();const acx=a.left+a.width/2,acy=a.top+a.height/2;const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];let best=null,bestScore=Infinity;for(const el of focusables){if(el===current)continue;const r=el.getBoundingClientRect(),dx=r.left+r.width/2-acx,dy=r.top+r.height/2-acy;const primary=dx*direction[0]+dy*direction[1];if(primary<=0)continue;const cross=Math.abs(dx*direction[1]-dy*direction[0]);const score=primary+cross*2;if(score<bestScore){best=el;bestScore=score;}}if(best){event.preventDefault();best.focus();}});
// Close active media cleanly when the page is being discarded; no background timers are kept.
window.addEventListener('pagehide',()=>{try{destroyCurrentStream();clearTimeout(toastTimer);if(remoteSocket){remoteSocket.close();remoteSocket=null;}}catch{}});
applyAppSettings();refreshBackupPlaylistSelect();
if('serviceWorker' in navigator && (location.protocol==='https:' || location.hostname==='localhost')){navigator.serviceWorker.register('./service-worker.js',{scope:'./'}).catch(()=>{});}
if(document.readyState==='complete'||document.readyState==='interactive')restoreLastChannelOnLaunch();else document.addEventListener('DOMContentLoaded',restoreLastChannelOnLaunch,{once:true});
