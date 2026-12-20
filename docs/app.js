"use strict";
const ROOT = "https://api.github.com/repos/shark-2000/aquavault-infra";
const WORKFLOW = ROOT + "/actions/workflows/460740559";
const WEB = "https://github.com/shark-2000/aquavault-infra/actions/runs/";
const WAIT = 15 * 60 * 1000;
const REFRESH = 5 * 60 * 1000;
const WORKFLOW_TTL = 30 * 60 * 1000;
const CACHE_KEY = "aquavault-oci-dashboard-v2";
const ATTEMPT_KEY = CACHE_KEY + "-attempt";
const MIN_ATTEMPT = 30000;
const $ = id => document.getElementById(id);
const fmt = new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"numeric",minute:"2-digit",hour12:true});
let data = null, workflow = null, workflowChecked = 0, lastSync = 0, busy = false, active = null, jobCache = new Map(), blockedUntil = 0, retryLevel = 0, rateLimited = false;
let lastAttempt = 0;
function label(run) {
  if (run.status !== "completed") return {waiting:"Waiting",queued:"Queued",pending:"Pending",in_progress:"Running",requested:"Requested"}[run.status] || run.status;
  return {success:"Completed",failure:"Failed",cancelled:"Cancelled",skipped:"Skipped",timed_out:"Timed out",action_required:"Action required"}[run.conclusion] || run.conclusion || "Completed";
}
function tone(run) { return run.status !== "completed" ? "warn" : run.conclusion === "success" ? "good" : ["failure","timed_out","action_required"].includes(run.conclusion) ? "bad" : ""; }
function trigger(run) { return run.event === "schedule" ? "GitHub cron" : run.display_title?.includes("native-chain") ? "Native chain" : "Manual"; }
function set(id,value,cls) { const el=$(id);el.textContent=value;if(cls!==undefined)el.className=cls; }
function date(value) {const t=new Date(value);return Number.isNaN(+t)?"—":fmt.format(t);}
function duration(ms) {const s=Math.max(0,Math.ceil(ms/1000));return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");}
function median(values) {if(!values.length)return null;const a=[...values].sort((a,b)=>a-b);const m=Math.floor(a.length/2);return a.length%2?a[m]:(a[m-1]+a[m])/2;}
function readStorage(key) {try{return localStorage.getItem(key);}catch{return null;}}
function writeStorage(key,value) {try{localStorage.setItem(key,value);}catch{}}
function saveCache() {
  writeStorage(CACHE_KEY, JSON.stringify({data,workflow,workflowChecked,lastSync,jobs:[...jobCache].slice(-4),blockedUntil,retryLevel}));
}
function restoreCache() {
  try {
    const c=JSON.parse(readStorage(CACHE_KEY)||"null");
    if(!c)return;
    if(c.lastSync>lastSync||(!data&&c.data)){data=c.data;lastSync=c.lastSync||0;}
    if(c.workflowChecked>=workflowChecked){workflow=c.workflow;workflowChecked=c.workflowChecked||0;}
    for(const [id,jobs] of c.jobs||[])jobCache.set(id,jobs);
    blockedUntil=Math.max(blockedUntil,Number(c.blockedUntil)||0);
    retryLevel=Math.max(retryLevel,Number(c.retryLevel)||0);
  }catch{}
}
function rateError() {
  const e=new Error("GitHub rate limit · automatic refresh resumes "+date(blockedUntil)+" IST.");
  e.rateLimited=true;return e;
}
function retryAt(response) {
  const now=Date.now(), h=response.headers;
  const reset=Number(h.get("x-ratelimit-reset"))*1000;
  const retryHeader=h.get("retry-after");
  const after=retryHeader==null?0:(/^\d+$/.test(retryHeader)?now+Number(retryHeader)*1000:Date.parse(retryHeader));
  const primary=h.get("x-ratelimit-remaining")==="0";
  const candidates=[now+60000,Number.isFinite(after)?after:0,primary&&Number.isFinite(reset)?reset:0];
  if(!primary&&!retryHeader)candidates.push(now+Math.min(60,5*2**retryLevel)*60000);
  return Math.max(...candidates)+1000;
}
async function api(url) {
  if(Date.now()<blockedUntil)throw rateError();
  const r=await fetch(url,{headers:{Accept:"application/vnd.github+json"},cache:"no-cache",signal:AbortSignal.timeout(12000)});
  if(!r.ok){
    let message="";try{message=(await r.json()).message||"";}catch{}
    if(r.status===429||(r.status===403&&(r.headers.get("x-ratelimit-remaining")==="0"||r.headers.has("retry-after")||/rate limit|abuse detection/i.test(message)))){
      blockedUntil=retryAt(r);retryLevel=Math.min(4,retryLevel+1);saveCache();throw rateError();
    }
    throw new Error("GitHub API returned HTTP "+r.status+".");
  }
  retryLevel=0;
  if(r.headers.get("x-ratelimit-remaining")==="0")blockedUntil=retryAt(r);
  return r.json();
}
function outcomeRun(runs) {return runs.find(r=>r.status==="completed"&&["success","failure","timed_out"].includes(r.conclusion)&&r.event!=="schedule");}
function renderOutcome(runs) {
  const run=outcomeRun(runs);
  if(!run){set("outcome","No attempt yet","muted");set("outcome-detail","No completed provisioning run found.");return;}
  const jobs=jobCache.get(run.id);
  if(!jobs){set("outcome","Not confirmed","muted");set("outcome-detail","Run #"+run.run_number+" · awaiting job details.");return;}
  const job=jobs.find(j=>j.name==="retry");
  const step=name=>job?.steps?.find(s=>s.name===name)?.conclusion;
  if(step("Disable workflow after VM is running")==="success"){
    set("outcome","VM running","good");set("outcome-detail","Run #"+run.run_number+" confirmed RUNNING and disabled retries.");
  }else if(step("Queue next native retry")==="success"){
    set("outcome","Retry required","warn");set("outcome-detail","Run #"+run.run_number+" queued a follow-up; exact OCI response is in its logs.");
  }else if(run.conclusion==="failure"||run.conclusion==="timed_out"){
    set("outcome","Needs attention","bad");set("outcome-detail","Run #"+run.run_number+" failed or timed out. Check its logs.");
  }else {
    set("outcome","Not confirmed","muted");set("outcome-detail","Run #"+run.run_number+" finished; inspect its job logs for the OCI result.");
  }
}
async function loadOutcome(runs) {
  const run=outcomeRun(runs);
  if(run&&!jobCache.has(run.id)){
    const result=await api(ROOT+"/actions/runs/"+run.id+"/jobs");
    jobCache.set(run.id,result.jobs||[]);
    while(jobCache.size>4)jobCache.delete(jobCache.keys().next().value);
    saveCache();
  }
  renderOutcome(runs);
}
function render() {
  if(!data)return;
  const runs=data.workflow_runs || [];
  active=runs.find(r=>r.status!=="completed"&&r.event!=="schedule");
  const latest=active||runs.find(r=>r.event!=="schedule")||runs[0];
  set("current",latest?"#"+latest.run_number+" · "+label(latest):"No runs",latest?tone(latest):"muted");
  set("current-detail",latest?trigger(latest)+" · "+date(latest.created_at):"No workflow executions found.");
  set("total",String(data.total_count));
  const native=runs.filter(r=>trigger(r)==="Native chain"&&r.conclusion!=="cancelled").map(r=>Date.parse(r.created_at)).filter(Number.isFinite).sort((a,b)=>b-a);
  const med=median(native.slice(1).map((t,i)=>native[i]-t));
  const seconds=Math.round((med||0)/1000);set("interval",med===null?"—":Math.floor(seconds/60)+"m "+seconds%60+"s");
  set("enabled",workflow? workflow.state==="active"?"Active":"Disabled":"Unknown",workflow?.state==="active"?"number good":"number muted");
  const tbody=$("history");tbody.replaceChildren();
  for(const run of runs.slice(0,15)){
    const tr=document.createElement("tr");
    const id=document.createElement("td"),a=document.createElement("a");a.href=WEB+Number(run.id);a.textContent="#"+run.run_number;id.append(a);tr.append(id);
    for(const value of [trigger(run),date(run.created_at)]){const td=document.createElement("td");td.textContent=value;tr.append(td);}
    const td=document.createElement("td"),pill=document.createElement("span"),dot=document.createElement("span");pill.className="pill "+tone(run);dot.className="dot "+tone(run);pill.append(dot,document.createTextNode(label(run)));td.append(pill);tr.append(td);tbody.append(tr);
  }
  if(!runs.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=4;td.textContent="No workflow runs yet.";tr.append(td);tbody.append(tr);}
  renderOutcome(runs);
  tick();
}
function tick() {
  if(active?.status==="waiting"&&trigger(active)==="Native chain"){
    const start=Date.parse(active.run_started_at||active.created_at),due=start+WAIT,left=due-Date.now();
    if(!Number.isFinite(due))return;
    set("countdown",left>0?duration(left):"Due now","number mono");
    set("next-time","Estimated "+date(due)+" IST");
    $("progress").style.width=Math.max(0,Math.min(100,(Date.now()-start)/WAIT*100))+"%";
    set("timing",left>0?"Native wait timer in progress":Date.now()-lastSync>REFRESH?"Timer elapsed; status not verified":"Wait timer elapsed; awaiting GitHub");
  }else{
    $("progress").style.width=active?.status==="in_progress"?"100%":"0%";
    set("countdown",active?.status==="in_progress"?"Running":workflow?.state!=="active"?"—":"Pending","number mono");
    set("next-time",active?"Next attempt depends on current run.":"No delayed run currently observed.");
    set("timing",active?"GitHub is processing this run.":"15-minute native wait timer");
  }
  if(lastSync)set("updated","Synced "+date(lastSync)+" IST");
}
function showState(mode,message="") {
  $("live-dot").className="dot "+(mode==="Connected"?"good":"warn");
  set("live",mode);set("error",message);$("error").className=message?"error visible":"error";
}
function showBlocked() {
  rateLimited=true;
  showState(data?"Cached data":"Waiting for GitHub",rateError().message);
  $("refresh").disabled=true;
}
async function refresh(force=false) {
  if(busy)return;
  restoreCache();
  if(data)render();
  if(Date.now()<blockedUntil){showBlocked();return;}
  rateLimited=false;
  const now=Date.now(),sharedAttempt=Number(readStorage(ATTEMPT_KEY))||0;
  if(now-Math.max(sharedAttempt,lastAttempt)<MIN_ATTEMPT){
    showState(data?"Cached data":"Waiting to refresh");return;
  }
  if(!force&&data&&now-lastSync<REFRESH){
    showState("Connected");return;
  }
  busy=true;lastAttempt=now;writeStorage(ATTEMPT_KEY,String(now));$("refresh").disabled=true;
  try{
    const oldOutcome=outcomeRun(data?.workflow_runs||[])?.id;
    data=await api(WORKFLOW+"/runs?per_page=30");
    lastSync=Date.now();saveCache();render();
    const runs=data.workflow_runs||[],newOutcome=outcomeRun(runs)?.id;
    const hasActive=runs.some(r=>r.status!=="completed"&&r.event!=="schedule");
    if(!workflow||Date.now()-workflowChecked>WORKFLOW_TTL||(!hasActive&&newOutcome!==oldOutcome)){
      workflow=await api(WORKFLOW);workflowChecked=Date.now();saveCache();render();
    }
    await loadOutcome(runs);
    if(Date.now()<blockedUntil){saveCache();showBlocked();}
    else {blockedUntil=0;retryLevel=0;saveCache();showState("Connected");}
  }catch(e){
    if(e.rateLimited){saveCache();showBlocked();}
    else showState(data?"Cached data":"Unable to load data",e.message||"Connection failed.");
  }
  finally{busy=false;$("refresh").disabled=Date.now()<blockedUntil;}
}
$("refresh").addEventListener("click",()=>refresh(true));
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
window.addEventListener("storage",event=>{
  if(event.key===CACHE_KEY&&!busy){restoreCache();if(data)render();if(Date.now()<blockedUntil)showBlocked();else if(data)showState("Connected");}
});
setInterval(()=>{if(!document.hidden&&Date.now()-lastSync>=REFRESH&&Date.now()>=blockedUntil)refresh();},30000);
setInterval(()=>{
  tick();
  if(rateLimited&&Date.now()>=blockedUntil){rateLimited=false;$("refresh").disabled=false;if(!document.hidden)refresh();}
},1000);
restoreCache();
if(data)render();
refresh();
