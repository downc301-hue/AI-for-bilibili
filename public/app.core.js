(function(){
function confirmDialog(title,msg,okText,cancelText,danger){
  return new Promise(function(resolve){
    var mask=document.getElementById('confirm-mask');
    if(!mask){resolve(false);return}
    mask.querySelector('[data-f="title"]').textContent=title||'确认';
    mask.querySelector('[data-f="msg"]').textContent=msg||'';
    var okBtn=mask.querySelector('#confirm-ok');
    var cancelBtn=mask.querySelector('#confirm-cancel');
    okBtn.textContent=okText||'确定';
    cancelBtn.textContent=cancelText||'取消';
    okBtn.style.background=danger?'#ff4d4f':'';
    function close(v){mask.style.display='none';okBtn.onclick=null;cancelBtn.onclick=null;resolve(v)}
    okBtn.onclick=function(){close(true)};
    cancelBtn.onclick=function(){close(false)};
    mask.style.display='flex';
  });
}

window.confirmDialog=confirmDialog;

document.querySelectorAll('.tab').forEach(function(t){t.onclick=function(){
  document.querySelectorAll('.tab').forEach(function(x){x.classList.remove('active')});
  document.querySelectorAll('.pane').forEach(function(x){x.classList.remove('active')});
  t.classList.add('active');
  var pane=document.getElementById('pane-'+t.dataset.tab);
  if(pane)pane.classList.add('active');
  if(t.dataset.tab==='diary'&&typeof loadDiary==='function')loadDiary();
  if(t.dataset.tab==='overview'&&typeof renderDashboard==='function')renderDashboard();
  if(t.dataset.tab==='config'&&typeof loadConfig==='function')loadConfig();
  if(t.dataset.tab==='creds'&&typeof loadAccounts==='function')loadAccounts();
}});

function runLogAppend(log, text){
  var raw=log.dataset.raw||'';
  raw+=text+'\n';
  log.dataset.raw=raw;
  var states=getFilterStates('run-filter-bar');
  var visible=raw.split('\n').filter(function(l){return l.trim()===''||states[runLogLineCategory(l)]!==false}).join('\n');
  log.textContent=visible;
  log.scrollTop=log.scrollHeight;
}

var btnRun=document.getElementById('btn-run');if(btnRun)btnRun.onclick=async function(){
  var btn=document.getElementById('btn-run');
  var log=document.getElementById('run-log');
  var status=document.getElementById('run-status');
  btn.disabled=true;btn.textContent='运行中...';
  status.className='tag online';status.textContent='运行中';
  log.textContent='';log.dataset.raw='';
  var es=new EventSource('/run');
  var started=false;
  es.onmessage=function(e){
    var d=JSON.parse(e.data);
    if(d.type==='start'){started=true;runLogAppend(log,'分身开始醒来...')}
    else if(d.type==='stdout'){runLogAppend(log,d.text);log.classList.add('streaming')}
    else if(d.type==='stderr'){runLogAppend(log,'[错误] '+d.text)}
    else if(d.type==='done'){
      log.classList.remove('streaming');
      runLogAppend(log,'\n完成，退出码: '+d.code+' 于 '+new Date(d.time).toLocaleTimeString());
      status.className=d.code===0?'tag online':'tag offline';
      status.textContent=d.code===0?'完成 (码0)':'退出码 '+d.code;
      btn.disabled=false;btn.textContent='唤醒分身';
      es.close();
    }
  };
  es.onerror=function(){if(!started){runLogAppend(log,'连接失败，检查服务端口');btn.disabled=false;btn.textContent='唤醒分身';es.close()}};
};

async function renderDashboard(){
  var d=await fetch('/api/dashboard').then(function(r){return r.json()});
  if(!d)return;

  var tok=d.todayTokens||0,bud=d.budget||50000,pct=Math.min(100,Math.round(tok/bud*100));
  var bar=document.querySelector('#stat-tokens-bar');
  bar.className='bar'+(pct>95?' crit':pct>80?' warn':'');
  bar.querySelector('div').style.width=pct+'%';
  document.getElementById('stat-tokens-value').textContent=tok.toLocaleString()+' / '+bud.toLocaleString();
  var st=document.getElementById('stat-tokens');
  st.classList.remove('ok','warn','err');
  st.classList.add(tok>bud?'warn':'ok');

  var doubaoSt=document.getElementById('stat-doubao');
  doubaoSt.classList.remove('ok','err');
  doubaoSt.classList.add(d.creds?.doubaoApiKey?'ok':'err');
  doubaoSt.querySelector('.value').textContent=d.creds?.doubaoApiKey?'已配置':'未配置';

  var biliSt=document.getElementById('stat-bili-api');
  if(biliSt){biliSt.classList.remove('ok','err');biliSt.classList.add(d.creds?.sessdata?'ok':'err');biliSt.querySelector('.value').textContent=d.creds?.sessdata?'Cookie OK':'请登录'}

  var descEl=document.getElementById('sb-user-desc');
  if(descEl){
    descEl.textContent=d.noComment?'B站小号 · 养号中':'B站小号 · 正常模式';
  }

  var userSt=document.getElementById('stat-user');
  userSt.classList.remove('ok','err');
  userSt.classList.add(d.bili?.ownerMid?'ok':'err');
  userSt.querySelector('.value').textContent=d.bili?.ownerName||'未设置';

  if(d.latestDiary){
    var card=document.getElementById('latest-diary-card');
    card.style.display='block';
    document.getElementById('latest-diary-title').innerHTML='<span class="iconfont icon-check-in"></span>最新日记 · '+(d.latestDiary.date||'');
    var body=document.getElementById('latest-diary-body');
    var html='<div class="diary-event evt-thought" style="cursor:pointer" onclick="this.classList.toggle(\'expanded\')"><div class="evt-body"><div class="evt-note">'+(d.latestDiary.summary||'...')+'</div></div></div>';
    (d.latestDiary.events||[]).forEach(function(ev){
      var t=ev.target||'';
      var targetHtml='';
      if(t){var href='#';if(/^BV/i.test(t))href='https://www.bilibili.com/video/'+t;else if(/^cv/i.test(t))href='https://www.bilibili.com/read/'+t;else if(/^\d+$/.test(t))href='https://www.bilibili.com/video/av'+t;else if(/^https?:\/\//i.test(t))href=t;targetHtml='<a class="evt-target" href="'+href+'" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">'+t+'</a>';}
      var sh=evtStatusHtml(ev);
      html+='<div class="diary-event evt-'+(ev.kind||'event')+'" style="cursor:pointer" onclick="this.classList.toggle(\'expanded\')"><div class="evt-body"><div class="evt-head"><span class="evt-time">'+(ev.time||'')+'</span>'+targetHtml+'</div><div class="evt-note">'+(ev.note||'')+sh+'</div></div></div>';
    });
    body.innerHTML=html;
  }

  var btnRun=document.getElementById('btn-run');
  var runStatus=document.getElementById('run-status');
  if(btnRun&&runStatus){
    var st=d.agentStatus||'idle';
    if(st==='running'){
      btnRun.disabled=true;btnRun.textContent='运行中...';
      runStatus.className='tag online';runStatus.textContent='运行中';
    }else if(st==='done'){
      btnRun.disabled=false;btnRun.textContent='现在就唤醒';
      runStatus.className='tag online';runStatus.textContent='本轮已完成';
    }else if(st==='forced'){
      btnRun.disabled=false;btnRun.textContent='现在就唤醒';
      runStatus.className='tag offline';runStatus.textContent='达上限收工';
    }else if(st==='aborted'){
      btnRun.disabled=false;btnRun.textContent='现在就唤醒';
      runStatus.className='tag offline';runStatus.textContent='已中止';
    }else{
      btnRun.disabled=false;btnRun.textContent='现在就唤醒';
      runStatus.className='tag offline';runStatus.textContent='待运行';
    }
  }
}

renderDashboard();
if(typeof loadAtMe==='function')loadAtMe();

async function loadConfig(){
  try{
    var c=await fetch('/config').then(function(r){return r.json()});
    if(c.persona){
      var p=c.persona;
      var el=document.getElementById('cf-name');if(el)el.value=p.name||'';
      el=document.getElementById('cf-tags');if(el)el.value=(p.tags||[]).join(', ');
      el=document.getElementById('cf-like');if(el)el.value=((c.preferences||{}).like||[]).join(', ');
      el=document.getElementById('cf-dislike');if(el)el.value=((c.preferences||{}).dislike||[]).join(', ');
      el=document.getElementById('cf-budget');if(el)el.value=(c.budget?.dailyTokens||50000);
      el=document.getElementById('cf-owner-name');if(el)el.value=(c.bili||{}).ownerName||'';
      el=document.getElementById('cf-owner-mid');if(el)el.value=(c.bili||{}).ownerMid||'';
      var creds=c._creds||{};
      var be=document.getElementById('cred-endpoint');if(be)be.value=creds.endpointId||'';
      var bs=document.getElementById('bili-status');if(bs){bs.textContent=creds.biliCookieSet?'Cookie 已配置':'未配置';bs.className='tag '+(creds.biliCookieSet?'online':'offline')}
    }
    var fw=await fetch('/api/fw-config').then(function(r){return r.json()}).catch(function(){return {}});
    var fwEl=document.getElementById('fw-enabled');if(fwEl)fwEl.checked=!!fw.enabled;
    fwEl=document.getElementById('fw-interval');if(fwEl)fwEl.value=fw.interval||300;
    fwEl=document.getElementById('fw-ol');if(fwEl)fwEl.checked=!!fw.onlyWhitelist;
    fwEl=document.getElementById('fw-nc');if(fwEl)fwEl.checked=!!fw.noComment;
    fwEl=document.getElementById('fw-wl');if(fwEl)fwEl.value=(fw.whitelist||[]).join(', ');
    fwEl=document.getElementById('fw-bl');if(fwEl)fwEl.value=(fw.blacklist||[]).join(', ');
    fwEl=document.getElementById('fw-templates');if(fwEl)fwEl.value=(fw.templates||[]).join('\n');
    var csR=await fetch('/api/comments/status').then(function(r){return r.json()}).catch(function(){return {enabled:true}});
    var csEl=document.getElementById('cs-enabled');
    if(csEl){csEl.checked=csR.enabled!==false;updateCsHint(csR)}
    var fwStatus=document.getElementById('fw-status');
    if(fwStatus){
      var run=fw.running;var en=fw.enabled;
      fwStatus.textContent=en?(run?'运行中':'已启用但未启动'):'未启用';
      fwStatus.className='tag '+(en&&run?'online':'offline');
    }
  }catch(e){console.log('config load err',e)}
}
loadConfig();

var btnSaveP=document.getElementById('btn-save-persona');if(btnSaveP)btnSaveP.onclick=async function(){
  var p={};
  var n=document.getElementById('cf-name').value.trim();if(n)p.name=n;
  var t=document.getElementById('cf-tags').value.trim();if(t)p.tags=t.split(/[,，、\s]+/).filter(Boolean);
  var body={persona:p,preferences:{}};
  var l=document.getElementById('cf-like').value.trim();if(l)body.preferences.like=l.split(/[,，、\s]+/).filter(Boolean);
  var d=document.getElementById('cf-dislike').value.trim();if(d)body.preferences.dislike=d.split(/[,，、\s]+/).filter(Boolean);
  await fetch('/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  alert('人设已保存');
};
var btnSaveBud=document.getElementById('btn-save-budget');if(btnSaveBud)btnSaveBud.onclick=async function(){
  var body={budget:{dailyTokens:parseInt(document.getElementById('cf-budget').value)||50000}};
  await fetch('/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  alert('预算已保存');
  renderDashboard();
};
var btnSaveC=document.getElementById('btn-save-owner');if(btnSaveC)btnSaveC.onclick=async function(){
  var body={bili:{}};
  var n=document.getElementById('cf-owner-name').value.trim();if(n)body.bili.ownerName=n;
  var m=document.getElementById('cf-owner-mid').value.trim();if(m)body.bili.ownerMid=m;
  await fetch('/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  alert('已保存');renderDashboard();
};

var diaryAutoCb=document.getElementById('diary-auto-cb');
var diaryAutoTag=document.getElementById('diary-auto-tag');
if(diaryAutoCb){
  (async function(){
    var cfg=await fetch('/config').then(function(r){return r.json()});
    var auto=cfg.diary?cfg.diary.auto!==false:true;
    diaryAutoCb.checked=auto;
    if(diaryAutoTag){
      diaryAutoTag.textContent=auto?'自动日记：开':'自动日记：关';
      diaryAutoTag.className='tag '+(auto?'online':'offline');
    }
  })();
  diaryAutoCb.onchange=async function(){
    var body={diary:{auto:diaryAutoCb.checked}};
    await fetch('/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(diaryAutoTag){
      diaryAutoTag.textContent=diaryAutoCb.checked?'自动日记：开':'自动日记：关';
      diaryAutoTag.className='tag '+(diaryAutoCb.checked?'online':'offline');
    }
    toast('自动日记已'+(diaryAutoCb.checked?'开启':'关闭'),'ok');
  };
}
var btnGenDiary=document.getElementById('btn-gen-diary');
if(btnGenDiary){
  btnGenDiary.onclick=async function(){
    btnGenDiary.disabled=true;btnGenDiary.textContent='正在生成...';
    var resultDiv=document.getElementById('diary-gen-result');
    try{
      var r=await fetch('/api/generate-diary',{method:'POST'}).then(function(r){return r.json()});
      if(r.ok){
        btnGenDiary.textContent='✨ 生成完成！';
        resultDiv.style.display='block';
        resultDiv.style.color='#52c41a';
        resultDiv.textContent='已写入 '+r.count+' 条日记事件。'+(r.note||'');
        toast('日记生成成功 ✓','ok');
        setTimeout(function(){btnGenDiary.disabled=false;btnGenDiary.textContent='✨ 生成今日日记总结';loadDiary();},2000);
      }else{
        throw new Error(r.error||'生成失败');
      }
    }catch(e){
      btnGenDiary.disabled=false;btnGenDiary.textContent='✨ 生成今日日记总结';
      resultDiv.style.display='block';resultDiv.style.color='#ff4d4f';resultDiv.textContent=e.message;
      toast('生成失败：'+e.message,'error');
    }
  };
}

var btnSaveFW=document.getElementById('btn-save-fw');if(btnSaveFW)btnSaveFW.onclick=async function(){
  var body={
    enabled:document.getElementById('fw-enabled').checked,
    interval:document.getElementById('fw-interval').value,
    onlyWhitelist:document.getElementById('fw-ol').checked,
    noComment:document.getElementById('fw-nc').checked,
    whitelist:document.getElementById('fw-wl').value,
    blacklist:document.getElementById('fw-bl').value,
    templates:document.getElementById('fw-templates').value,
  };
  await fetch('/follow-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  alert('关注守望已保存并重启');location.reload();
};
window.testFollowFetch=async function(){
  var r=await fetch('/follow-test').then(function(r){return r.json()});
  var items=r.items||[];
  var msg='';
  if(items.length>0){
    msg='API OK! '+items.length+' feeds:\n';
    items.slice(0,5).forEach(function(i){msg+='  '+i.pub+' '+i.up+'('+i.mid+') '+i.title+' BV='+i.bvid+'\n'});
  }else{
    msg='API returned: '+(r.error||'empty, cookie expired?');
  }
  alert(msg);
};
var d=document.getElementById('btn-save-doubao');if(d)d.onclick=async function(){
  var k=document.getElementById('cred-doubao-key').value;
  var e=document.getElementById('cred-endpoint').value;
  if(!k&&!e){alert('请至少填一项');return}
  await fetch('/creds',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({doubaoApiKey:k,doubaoEndpointId:e})});
  alert('豆包凭据已保存');location.reload();
};
var bi=document.getElementById('btn-save-bili');if(bi)bi.onclick=async function(){
  var cookie=document.getElementById('cred-bili-cookie').value;
  if(!cookie.trim()){alert('请粘贴 Cookie');return}
  await fetch('/creds',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({biliCookie:cookie})});
  alert('B站 Cookie 已保存');location.reload();
};

function diaryEvtCategory(ev){
  if(ev.kind==='comment')return 'comment';
  if(ev.kind==='tool_call'){
    if(ev.tool==='archive')return 'archive';
    if(ev.tool==='danmu')return 'danmu';
    return 'tool';
  }
  if(ev.kind==='thought'||ev.kind==='feeling')return 'thought';
  return 'other';
}

function runLogLineCategory(text){
  var t=String(text||'').toLowerCase();
  if(t.includes('[comment]')||t.includes('guar')||t.includes('评论')||t.includes('replying'))return 'comment';
  if(t.includes('[archiver]')||t.includes('三连')||t.includes('archive'))return 'archive';
  if(t.includes('[danmu]')||t.includes('弹幕')||t.includes('danmu'))return 'danmu';
  if(t.includes('[follow-sync]')||t.includes('[feed]')||t.includes('fetching feed')||t.includes('follow'))return 'tool';
  if(t.includes('thought')||t.includes('想法'))return 'thought';
  return 'other';
}

function getFilterStates(barId){
  var bar=document.getElementById(barId);
  if(!bar)return {comment:true,archive:true,danmu:true,tool:true,thought:true,other:true};
  var states={};
  bar.querySelectorAll('input[type=checkbox]').forEach(function(cb){states[cb.value]=cb.checked});
  return states;
}

function evtStatusHtml(ev){
  if(ev.kind!=='comment')return '';
  if(ev.phase==='intent')return '';
  var BS='background:#ff4d4f;color:#fff';
  if(ev.quotaBlocked)return '<span style="background:#722ed1;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">⛔ 限额拦截</span>';
  // 复核结论比发送时的初判更新、更可信（匿名列表刷新有延迟，发送时可能误判 shadow）
  if(ev.recheck&&ev.recheck.visible===true)return '<span style="background:#52c41a;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px" title="匿名复核确认公开可见（发送时误判已更正）">✓ 复核可见</span>';
  if(ev.fakeSuccess)return '<span style="background:#ff4d4f;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">⚠️ 风控吞了</span>';
  if(ev.verifiedState!=null){
    if(ev.verifiedState===0)return '<span style="background:#52c41a;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">✓ 公开可见</span>';
    return '<span style="background:#ff4d4f;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">⚠️ 风控吞了</span>';
  }
  // 诚实原则：verifiedState==null = 从未做过公开验证，不能声称"公开可见"
  // （2026-11-02 实锤案例：火箭军视频那条 verifiedState:null 的评论，匿名视角根本不存在）
  if(ev.success===true)return '<span style="background:#fa8c16;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">已发送·未验证</span>';
  // exit 12 = 浏览器传输不可用，主动跳过（没点发布、不计熔断），不是发送失败
  if(ev.skipped)return '<span style="background:#8c8c8c;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px" title="浏览器不可用/评论框未加载，本次跳过未发送">⏭️ 已跳过</span>';
  if(ev.success===false)return '<span style="background:#888;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">❌ 发送失败</span>';
  if(ev.exitCode!=null&&ev.exitCode!==0)return '<span style="background:#ff4d4f;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">⚠️ 风控吞了</span>';
  return '<span style="background:#999;color:#fff;padding:1px 6px;border-radius:10px;font-size:11px;margin-left:6px">· 待验证</span>';
}

async function loadDiary(){
  var list=document.getElementById('diary-list');
  if(!list)return;
  list.innerHTML='<p class="mini">加载中...</p>';
  try{
    var KIND_LABEL={wake:'醒来',thought:'想法',feeling:'心情',action:'动作',comment:'评论',summary:'总结',event:'事件',tool_call:'工具调用'};
    var filterStates=getFilterStates('diary-filter-bar');
    var diary=await fetch('/diary').then(function(r){return r.json()});
    if(!Array.isArray(diary)||diary.length===0){list.innerHTML='<p class="mini">还没有日记，唤醒分身一次就会有了~</p>';return}
    list.innerHTML=diary.slice().reverse().map(function(d){
      var evts=(d.events||[]).filter(function(ev){return filterStates[diaryEvtCategory(ev)]!==false}).map(function(ev){
        var cls='evt-'+(ev.kind||'event');
        var label=KIND_LABEL[ev.kind]||ev.kind||'事件';
        var targetHtml='';
        if(ev.target){
          var t=ev.target;
          var href='#';
          if(/^BV/i.test(t))href='https://www.bilibili.com/video/'+t;
          else if(/^cv/i.test(t))href='https://www.bilibili.com/read/'+t;
          else if(/^\d+$/.test(t))href='https://www.bilibili.com/video/av'+t;
          else if(/^https?:\/\//i.test(t))href=t;
          targetHtml='<a class="evt-target" href="'+href+'" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">'+t+'</a>';
        }
        var statusHtml=evtStatusHtml(ev);
        return '<div class="diary-event '+cls+'" style="cursor:pointer" onclick="this.classList.toggle(\'expanded\')">'+
          '<span class="evt-tag">'+label+'</span>'+
          '<div class="evt-body">'+
            '<div class="evt-head">'+
              '<span class="evt-time">'+(ev.time||'')+'</span>'+
              targetHtml+
            '</div>'+
            '<div class="evt-note">'+(ev.note||'')+statusHtml+'</div>'+
          '</div>'+
        '</div>';
      });
      if(!evts.length)return '';
      return '<div class="diary-day">'+
        '<div class="diary-date">'+d.date+' <span class="mini">'+(d.summary||'')+'</span></div>'+
        evts+
      '</div>';
    }).join('')||'<p class="mini">当前筛选条件下没有事件</p>';
  }catch(e){
    list.innerHTML='<p class="mini" style="color:#ff4d4f">加载失败：'+e.message+'</p>';
  }
}
loadDiary();

var diaryFilterBar=document.getElementById('diary-filter-bar');
if(diaryFilterBar){
  diaryFilterBar.addEventListener('change',function(){loadDiary()});
}

var runFilterBar=document.getElementById('run-filter-bar');
if(runFilterBar){
  runFilterBar.addEventListener('change',function(){
    var log=document.getElementById('run-log');
    if(!log)return;
    var states=getFilterStates('run-filter-bar');
    var lines=log.dataset.raw?log.dataset.raw.split('\n'):log.textContent.split('\n');
    log.dataset.raw=lines.join('\n');
    log.textContent=lines.filter(function(l){return l.trim()===''||states[runLogLineCategory(l)]!==false}).join('\n');
  });
}

var btnRunDaily=document.getElementById('btn-run-daily');if(btnRunDaily)btnRunDaily.onclick=async function(){
  await fetch('/run-daily',{method:'POST'});
  alert('已触发日常唤醒');
};

// --- 导出到全局 ---
window.loadDiary = loadDiary;
window.renderDashboard = renderDashboard;
window.loadConfig = loadConfig;
window.evtStatusHtml = evtStatusHtml;

// --- 评论总开关 ---
function updateCsHint(status){
  var hint=document.getElementById('cs-hint');
  if(!hint)return;
  if(status.enabled===false){
    var blockedList=[];
    if(status.guards){
      for(var aid in status.guards){
        if(status.guards[aid].blocked)blockedList.push(aid);
      }
    }
    hint.innerHTML='<span style="color:#ff4d4f;font-weight:600">🔒 已关闭！所有账号立即停发评论。熔断账号：'+(blockedList.length?blockedList.join(', '):'全部')+'</span>';
  }else{
    hint.textContent='当前正常发言。关闭 = 最高优先级，所有账号立即停发评论并触发熔断，直到下一个自然日或手动重新激活';
  }
}

var csEl=document.getElementById('cs-enabled');
if(csEl){
  csEl.addEventListener('change',async function(){
    var enable=csEl.checked;
    var hint=document.getElementById('cs-hint');
    if(!enable&&!confirm('确定关闭评论？这会触发所有账号熔断（测试风控模式）。\n\n需要重新打开评论并清除熔断吗？')){
      csEl.checked=true;return;
    }
    if(enable){
      if(!confirm('重新激活评论将清除今日所有熔断标记。确定？')){
        csEl.checked=false;return;
      }
    }
    hint.innerHTML='⏳ 切换中...';
    try{
      var r=await fetch('/api/comments/toggle',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({enabled:enable})
      }).then(function(r){return r.json()});
      var s=await fetch('/api/comments/status').then(function(r){return r.json()});
      updateCsHint(s);
      toast(enable?'✓ 评论已激活，熔断已清除':'🔒 评论已关闭，所有账号已触发熔断');
    }catch(e){
      hint.textContent='切换失败: '+e.message;
    }
  });
}

var csReset=document.getElementById('cs-reset');
if(csReset){
  csReset.addEventListener('click',async function(){
    if(!confirm('只重置熔断标记（不改变总开关）。确定？'))return;
    try{
      var r=await fetch('/api/comments/reset-guard',{method:'POST'}).then(function(r){return r.json()});
      var s=await fetch('/api/comments/status').then(function(r){return r.json()});
      updateCsHint(s);
      toast('✓ 已重置 '+r.resetCount+' 个账号的熔断');
    }catch(e){toast('重置失败: '+e.message,'error')}
  });
}
})();