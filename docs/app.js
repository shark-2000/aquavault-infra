"use strict";
const ROOT = "https://api.github.com/repos/shark-2000/aquavault-infra";
const WORKFLOW = ROOT + "/actions/workflows/460740559";
const WEB = "https://github.com/shark-2000/aquavault-infra/actions/runs/";
const WAIT = 15 * 60 * 1000;
const $ = id => document.getElementById(id);
const fmt = new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"numeric",minute:"2-digit",hour12:true});
let data = null, workflow = null, workflowChecked = 0, lastSync = 0, busy = false, active = null, jobCache = new Map();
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
async function api(url) {
  const r=await fetch(url,{headers:{Accept:"application/vnd.github+json"},cache:"no-cache",signal:AbortSignal.timeout(12000)});
  if(!r.ok){const e=new Error(r.status===403||r.status===429?"GitHub API rate limit reached. Showing the last available data.": "GitHub API returned HTTP "+r.status+".");e.status=r.status;throw e;}return r.json();
}
async function loadOutcome(runs) {
  const run=runs.find(r=>r.status==="completed"&&["success","failure","timed_out"].includes(r.conclusion)&&r.event!=="schedule");
  if(!run){set("outcome","No attempt yet","muted");set("outcome-detail","No completed provisioning run found.");return;}
  let jobs=jobCache.get(run.id);
  if(!jobs){jobs=(await api(ROOT+"/actions/runs/"+run.id+"/jobs")).jobs;jobCache.set(run.id,jobs);}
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
  set("interval",med===null?"—":Math.floor(med/60000)+"m "+Math.round(med%60000/1000)+"s");
  set("enabled",workflow? workflow.state==="active"?"Active":"Disabled":"Unknown",workflow?.state==="active"?"number good":"number muted");
  const tbody=$("history");tbody.replaceChildren();
  for(const run of runs.slice(0,15)){
    const tr=document.createElement("tr");
    const id=document.createElement("td"),a=document.createElement("a");a.href=WEB+Number(run.id);a.textContent="#"+run.run_number;id.append(a);tr.append(id);
    for(const value of [trigger(run),date(run.created_at)]){const td=document.createElement("td");td.textContent=value;tr.append(td);}
    const td=document.createElement("td"),pill=document.createElement("span"),dot=document.createElement("span");pill.className="pill "+tone(run);dot.className="dot "+tone(run);pill.append(dot,document.createTextNode(label(run)));td.append(pill);tr.append(td);tbody.append(tr);
  }
  if(!runs.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=4;td.textContent="No workflow runs yet.";tr.append(td);tbody.append(tr);}
  tick();
}
function tick() {
  if(active?.status==="waiting"&&trigger(active)==="Native chain"){
    const start=Date.parse(active.run_started_at||active.created_at),due=start+WAIT,left=due-Date.now();
    if(!Number.isFinite(due))return;
    set("countdown",left>0?duration(left):"Due now","number mono");
    set("next-time","Estimated "+date(due)+" IST");
    $("progress").style.width=Math.max(0,Math.min(100,(Date.now()-start)/WAIT*100))+"%";
    set("timing",left>0?"Native wait timer in progress":"Wait timer elapsed; awaiting GitHub");
  }else{
    $("progress").style.width=active?.status==="in_progress"?"100%":"0%";
    set("countdown",active?.status==="in_progress"?"Running":workflow?.state!=="active"?"—":"Pending","number mono");
    set("next-time",active?"Next attempt depends on current run.":"No delayed run currently observed.");
    set("timing",active?"GitHub is processing this run.":"15-minute native wait timer");
  }
  if(lastSync)set("updated","Synced "+date(lastSync)+" IST");
}
async function refresh() {
  if(busy)return;busy=true;$("refresh").disabled=true;
  try{
    data=await api(WORKFLOW+"/runs?per_page=30");
    lastSync=Date.now();render();
    if(!workflow||Date.now()-workflowChecked>600000){workflow=await api(WORKFLOW);workflowChecked=Date.now();}
    render();await loadOutcome(data.workflow_runs||[]);
    $("live-dot").className="dot good";set("live","Connected");$("error").className="error";
  }catch(e){$("live-dot").className="dot warn";set("live",data?"Showing last available data":"Unable to load data");set("error",e.message||"Connection failed.");$("error").className="error visible";}
  finally{busy=false;$("refresh").disabled=false;}
}
$("refresh").addEventListener("click",refresh);
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&Date.now()-lastSync>120000)refresh();});
setInterval(()=>{if(!document.hidden)refresh();},120000);
setInterval(tick,1000);
refresh();
