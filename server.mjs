import {publishing} from './release.mjs'
import {knowledge,handoff,vault,compare} from './workflow.mjs'
import {request,invoke} from './roles.mjs'
import {createHash} from 'node:crypto'
import http from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'

const testing = process.argv.includes('--test')
const db = new DatabaseSync(testing ? ':memory:' : join(process.env.LOCALAPPDATA || process.env.HOME,'WCAT-local.sqlite'))
db.exec(`CREATE TABLE IF NOT EXISTS sites(id INTEGER PRIMARY KEY, name TEXT UNIQUE, goal TEXT);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, site INTEGER REFERENCES sites, title TEXT, stage INTEGER DEFAULT 0, draft TEXT DEFAULT '', due TEXT DEFAULT '', version INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS events(task INTEGER REFERENCES tasks, at TEXT DEFAULT CURRENT_TIMESTAMP, action TEXT, revision TEXT);`)
db.exec(`CREATE TABLE IF NOT EXISTS messages(site INTEGER REFERENCES sites, question TEXT, answer TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS permissions(site INTEGER PRIMARY KEY REFERENCES sites, allowed TEXT);
CREATE TABLE IF NOT EXISTS proposals(id INTEGER PRIMARY KEY, site INTEGER REFERENCES sites, scope TEXT, description TEXT, status TEXT DEFAULT 'Pending');
CREATE TABLE IF NOT EXISTS queue(task INTEGER PRIMARY KEY REFERENCES tasks, priority INTEGER, author TEXT);
CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY, task INTEGER REFERENCES tasks, role TEXT, provider TEXT, status TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP, output TEXT DEFAULT '');`)
const run = (sql,...args)=>db.prepare(sql).run(...args)
const all = (sql,...args)=>db.prepare(sql).all(...args)
const labels=['Reader, market and language','Goal, baseline and success measure','Evidence and limitations','Time zone, cadence and approval owner','Permitted tools and exclusions','Brand voice']
db.exec(`CREATE TABLE IF NOT EXISTS profile(site INTEGER REFERENCES sites,field TEXT,value TEXT,PRIMARY KEY(site,field));
CREATE TABLE IF NOT EXISTS reviews(task INTEGER PRIMARY KEY REFERENCES tasks,context TEXT);`)
if(!all('PRAGMA table_info(proposals)').some(c=>c.name==='field')){
  db.exec('BEGIN; ALTER TABLE proposals ADD COLUMN field TEXT; ALTER TABLE proposals ADD COLUMN prior TEXT; COMMIT')
}
function fields(site){
  return Object.fromEntries(all('SELECT field,value FROM profile WHERE site=?',site).map(r=>[r.field,r.value]))
}
function describe(project,profile=fields(project.id)){
  return [project.goal,...labels.filter(k=>profile[k]).map(k=>k+': '+profile[k])].filter(Boolean).join('\n')
}
// Preserve unstructured legacy text verbatim. Split only complete, recognizable onboarding forms.
for(const project of all("SELECT * FROM sites WHERE goal<>'' AND NOT EXISTS(SELECT 1 FROM profile WHERE site=sites.id)")){
  const lines=project.goal.split('\n')
  if(lines.length===5 && lines.every((l,i)=>l.startsWith(labels[i]+': '))){
    db.exec('BEGIN')
    lines.forEach((l,i)=>run('INSERT INTO profile VALUES(?,?,?)',project.id,labels[i],l.slice(labels[i].length+2)))
    run("UPDATE sites SET goal='' WHERE id=?",project.id)
    db.exec('COMMIT')
  }
}
function context(site){
  const project=all('SELECT * FROM sites WHERE id=?',site)[0]
  return createHash('sha256').update(JSON.stringify([describe(project),knowledge(site)])).digest('hex')
}
function checkReview(site,id){
  if(all('SELECT context FROM reviews WHERE task=?',id)[0]?.context!==context(site))
    throw new Error('Editorial context changed or review predates upgrade. Request changes and review again.')
}
function message(error){
  if(error instanceof Error && /^(Team paused|Editorial context|Proposal is outdated|Context too large|Provider paused|Invalid reporting week)/.test(error.message))return error.message
  return 'Check inputs, project permissions, duplicate names or stale revisions. Reload before retrying.'
}
function clean(value){
  assert(typeof value==='string' && value.trim() && value.length<=16000)
  return value.trim()
}
function change({action,site,id,version,value,due,scope,profile,field,priority,provider,access,outcome,baseline,period}){
  if(action==='site'){
    assert(clean(value).length<=80)
    const result=run('INSERT INTO sites(name,goal) VALUES(?,?)',clean(value),profile?'':clean(due))
    if(profile){
      assert(Array.isArray(profile) && profile.length===5)
      profile.forEach((v,i)=>{
        assert(clean(v).length<=1200)
        run('INSERT INTO profile VALUES(?,?,?)',result.lastInsertRowid,labels[i],clean(v))
      })
    }
    const allowed=access??'Neither'
    assert(['Neither','Both','Claude','Codex'].includes(allowed))
    run('INSERT INTO permissions VALUES(?,?)',result.lastInsertRowid,allowed)
    return result.lastInsertRowid
  }
  const project=all('SELECT * FROM sites WHERE id=?',site)[0]
  assert(project)
  project.goal=describe(project)
  if(action==='Ask strategist'){
    const waiting=all('SELECT title,stage,due FROM tasks LEFT JOIN queue ON tasks.id=queue.task WHERE site=? AND stage<5 ORDER BY coalesce(priority,2),tasks.id DESC',site)
    const question=clean(value)
    const next=['Authorize a brief','Prepare a draft','Review the draft','Approve the reviewed revision','Check results']
    const list=waiting.filter(t=>!t.due || t.due<=new Date().toLocaleDateString('sv-SE'))
    const answer=/goal|audience/i.test(question)?project.goal:
      /upcoming|due/i.test(question)?waiting.filter(t=>t.due).map(t=>t.due+' '+t.title).join('\n')||'No follow-ups scheduled.':
      /next|status|backlog/i.test(question)?list.map(t=>next[t.stage]+' — '+t.title).join('\n')||'No pending work.':
      'Local commands: goal, next, upcoming. Live strategy requires verified provider access.'
    run('INSERT INTO messages VALUES(?,?,?,CURRENT_TIMESTAMP)',site,question,answer)
    return site
  }
  if(action==='Propose'){
    assert(['Project','Framework'].includes(scope))
    if(scope==='Project')assert(labels.includes(field) && clean(value).length<=1200)
    else field=null
    run('INSERT INTO proposals(site,scope,description,field,prior) VALUES(?,?,?,?,?)',site,scope,clean(value),field,fields(site)[field]??'')
    return site
  }
  if(['Accept proposal','Decline proposal'].includes(action)){
    const proposal=all("SELECT * FROM proposals WHERE id=? AND site=? AND status='Pending'",id,site)[0]
    assert(proposal)
    if(action==='Accept proposal' && proposal.scope==='Project'){
      const {field,prior,description}=proposal
      if(!labels.includes(field) || (fields(site)[field]??'')!==prior)throw Error('Proposal is outdated. Submit a new comparison.')
      run('INSERT INTO profile VALUES(?,?,?) ON CONFLICT(site,field) DO UPDATE SET value=excluded.value',site,field,description)
      run("UPDATE proposals SET status='Superseded' WHERE site=? AND field=? AND status='Pending' AND id<>?",site,field,id)
    }
    run('UPDATE proposals SET status=? WHERE id=?',action==='Decline proposal'?'Declined':'Approved',id)
    return site
  }
  if(action==='brief'){
    id=run('INSERT INTO tasks(site,title) VALUES(?,?)',site,clean(value)).lastInsertRowid
  }else{
    const task=all('SELECT * FROM tasks WHERE site=? AND id=? AND version=?',site,id,version)[0]
    assert(task)
    let {stage,draft}=task
    if(action==='Rank'){
      assert(stage===0 && [1,2,3].includes(Number(priority)))
      run('INSERT INTO queue(task,priority) VALUES(?,?) ON CONFLICT(task) DO UPDATE SET priority=excluded.priority',id,Number(priority))
      value=String(priority)
    }else if(action==='Authorize brief' && stage===0) stage=1
    else if(action==='Submit draft' && stage===1){
      run('INSERT INTO queue(task,author) VALUES(?,?) ON CONFLICT(task) DO UPDATE SET author=excluded.author',id,provider||'Owner')
      draft=clean(value)
      stage=2
    }else if(action==='Request changes' && [2,3,4].includes(stage)){
      value=clean(value)
      stage=1
    }else if(['Pass review','Owner review'].includes(action) && stage===2){
      const author=all('SELECT author FROM queue WHERE task=?',id)[0]?.author
      if(action==='Owner review')assert(!provider && ['Claude','Codex'].includes(author))
      else assert(!author || author==='Owner' || provider && provider!==author)
      run('INSERT OR REPLACE INTO reviews VALUES(?,?)',id,context(site))
      value=clean(value)
      stage=3
    }else if(action==='Approve revision' && stage===3){
      checkReview(site,id)
      assert(/^\d{4}-\d\d-\d\d$/.test(due) && new Date(due).toISOString().startsWith(due))
      if(lab.current(id)){
        assert(due>=new Date().toLocaleDateString('sv-SE'))
        const visits=Number(clean(baseline))
        assert(Number.isSafeInteger(visits) && visits>0)
        value=['Intended result: '+clean(outcome),'Baseline weekly visits: '+visits,'Comparison period: '+clean(period),'Recheck: '+due].join('\n')
        run('UPDATE releases SET approved=?,signed=?,baseline=? WHERE task=?',draft,version+1,visits,id)
      }else value=due
      stage=4
    }else if(action==='Record findings' && stage===4){
      if(lab.current(id))assert(lab.due(id))
      value=clean(value)
      stage=5
    }else throw Error()
    run('UPDATE tasks SET stage=?,draft=?,due=?,version=version+1 WHERE id=?',stage,draft,stage===4?due:'',id)
  }
  run('INSERT INTO events(task,action,revision) VALUES(?,?,?)',id,action,value||due||'')
  return site
}
function save(input){
  db.exec('BEGIN IMMEDIATE')
  try{
    const result=change(input)
    db.exec('COMMIT')
    return result
  }catch(error){
    db.exec('ROLLBACK')
    throw error
  }
}
const lab=publishing(db,checkReview)
function snapshot(site){
  const sites=all('SELECT id,name FROM sites ORDER BY id')
  if(!sites.length)return {sites,tasks:[],events:[],messages:[],proposals:[],jobs:[]}
  site??=sites[0].id
  const project=sites.find(p=>p.id===site)
  assert(project)
  project.profile=fields(site)
  project.goal=describe(all('SELECT * FROM sites WHERE id=?',site)[0],project.profile)
  const tasks=all('SELECT tasks.*,priority,author FROM tasks LEFT JOIN queue ON task=tasks.id WHERE tasks.site=? ORDER BY coalesce(priority,2),tasks.id DESC',site)
  const events=all('SELECT * FROM events WHERE task IN (SELECT id FROM tasks WHERE site=?) ORDER BY rowid DESC',site)
  project.access=all('SELECT allowed FROM permissions WHERE site=?',site)[0]?.allowed||'Confirm each run'
  project.path=vault(site)
  knowledge(site)
  for(const task of tasks){
    const history=events.filter(e=>e.task===task.id)
    const drafts=history.filter(e=>e.action==='Submit draft')
    task.lab=lab.snapshot(task.id)
    task.diff=drafts.length>1?compare(drafts[1].revision,drafts[0].revision):''
    handoff(task,history.reverse())
  }
  return {site,sites,tasks,events,messages:all('SELECT * FROM messages WHERE site=? ORDER BY rowid DESC',site),proposals:all('SELECT * FROM proposals WHERE site=? ORDER BY id DESC',site),jobs:all('SELECT * FROM jobs WHERE task IN (SELECT id FROM tasks WHERE site=?) ORDER BY id DESC',site)}
}
async function launch({site,id,version,provider,included,search}){
  const task=all('SELECT tasks.*,author FROM tasks LEFT JOIN queue ON task=tasks.id WHERE tasks.site=? AND tasks.id=? AND version=?',site,id,version)[0]
  assert(task && ['Claude','Codex'].includes(provider))
  const role=['Strategist','Developer','Reviewer',null,'Analyst'][task.stage]
  assert(role && (role!=='Reviewer'||provider!==task.author))
  if(role==='Analyst' && lab.current(id)){
    assert(lab.due(id))
  }
  assert(included===true)
  assert(!all("SELECT id FROM jobs WHERE status='Running'").length)
  const job=run('INSERT INTO jobs(task,role,provider,status) VALUES(?,?,?,?)',id,role,provider,'Running').lastInsertRowid
  let status='Waiting for verified access. Check plan, sign-in and isolation before retrying.'
  let output=''
  try{
    const project=all('SELECT * FROM sites WHERE id=?',site)[0]
    project.goal=describe(project)
    const notes=knowledge(site)
    const history=all('SELECT * FROM events WHERE task=? ORDER BY rowid',id)
    const backlog=all('SELECT title FROM tasks WHERE site=? AND stage=0',site).map(t=>t.title)
    output=clean(await request(role,provider,project,task,history,backlog,search))
    const current=all('SELECT version FROM tasks WHERE site=? AND id=?',site,id)[0]
    if(current.version!==version || knowledge(site)!==notes || describe(all('SELECT * FROM sites WHERE id=?',site)[0])!==project.goal){
      status='Outdated result discarded'
      output=''
    }else{
      if(role==='Reviewer' && !/^(PASS|REVISE)\r?\n\s*\S/.test(output))throw Error('Team paused. Review needs PASS or REVISE on its own line and reasons.')
      const action=['Strategy note','Submit draft',output.startsWith('PASS')?'Pass review':'Request changes',null,'Analysis note'][task.stage]
      if(task.stage===0 || task.stage===4){
        run('INSERT INTO events(task,action,revision) VALUES(?,?,?)',id,action,output)
      }else save({site,id,version,action,value:output,provider})
      status=action+' · input v'+version
    }
  }catch(error){
    status=message(error)
    output=''
  }
  run('UPDATE jobs SET status=?,output=? WHERE id=?',status,output,job)
  return site
}
async function plan(input,project){
  const {site,provider,search}=input
  const question=clean(input.value)
  const source=input.source?clean(input.source):null
  const baseline=context(site)
  const pending=()=>all('SELECT title,version FROM tasks WHERE site=? AND stage<5 ORDER BY id',site).map(t=>JSON.stringify(t))
  const backlog=pending()
  function check(){
    if(baseline!==context(site)||JSON.stringify(backlog)!==JSON.stringify(pending()))throw Error('Editorial context changed. Plan again.')
  }
  const research=clean(await request('Research',provider,project,{question},source?[{source}]:[],backlog,search))
  check()
  const result=clean(await request('Plan',provider,project,{question},[{research}],backlog))
  check()
  const decision=/^(BRIEF|WAIT)\r?\n([\s\S]+)$/.exec(result)
  if(!decision)throw Error('Team paused. Expected BRIEF or WAIT and supporting reasons.')
  const body=clean(decision[2])
  db.exec('BEGIN IMMEDIATE')
  try{
    let answer='Wait · '+body
    if(decision[1]==='BRIEF'){
      const id=run('INSERT INTO tasks(site,title) VALUES(?,?)',site,body.split('\n')[0].slice(0,140)).lastInsertRowid
      if(source)run("INSERT INTO events(task,action,revision) VALUES(?,'Original page copy',?)",id,source)
      for(const [action,revision] of [['Owner request',question],['Research',research],['Strategy note',body]]){
        run('INSERT INTO events(task,action,revision) VALUES(?,?,?)',id,action,revision)
      }
      for(const [role,output] of [['Analyst',research],['Orchestrator',body]]){
        run('INSERT INTO jobs(task,role,provider,status,output) VALUES(?,?,?,?,?)',id,role,provider,'Planning complete',output)
      }
      answer='Brief #'+id+' · Needs authorization\n'+body
    }
    run('INSERT INTO messages VALUES(?,?,?,CURRENT_TIMESTAMP)',site,question,answer+'\n\nResearch · '+research)
    db.exec('COMMIT')
  }catch(error){
    db.exec('ROLLBACK')
    throw error
  }
  return site
}

// Only the owner can initiate this bounded batch. Model output never names an action or recipient.
async function coordinate(input,allowed){
  const {site,id,version,provider,search}=input
  const read=()=>all('SELECT tasks.*,author FROM tasks LEFT JOIN queue ON tasks.id=queue.task WHERE site=? AND tasks.id=?',site,id)[0]
  let task=read()
  assert(task && task.version===version)
  if(input.action==='Authorize and run'){
    save({action:'Authorize brief',site,id,version})
    task=read()
  }
  assert([1,2].includes(task.stage))
  const author=['Codex','Claude'].includes(task.author)?task.author:provider
  const peer=author==='Codex'?'Claude':'Codex'
  const initial=context(site)
  const stop=answer=>{
    run('INSERT INTO messages VALUES(?,?,?,CURRENT_TIMESTAMP)',site,'Assignment #'+id,answer)
    return site
  }
  let drafts=0
  while(true){
    const writing=task.stage===1
    if(writing && ++drafts>3)return stop('Revision limit reached. Inspect the review before continuing.')
    const client=writing || task.author==='Owner'?author:peer
    if(!allowed.includes(client))return stop('Independent owner review required. No permitted second provider.')
    const before=task.version
    await launch({site,id,version:before,provider:client,included:true,search})
    const next=read()
    if(!next || next.version!==before+1 || initial!==context(site))return stop('Team paused. Check activity and the latest revision.')
    task=next
    if(task.stage===3)return stop('Revision '+task.version+' passed review. Inspect the draft and evidence before sign-off.')
    if(writing?task.stage!==2:task.stage!==1)return stop('Task changed. Check the latest revision.')
  }
}
let busy=false
async function dispatch(input){
  if(busy)throw Error('Team paused. Wait for the active provider run to finish.')
  if(input.action==='Open lab')return lab.create(input)
  if(['Publish','Restore','Sample','Recheck'].includes(input.action))return lab.release(input)
  if(!['Run role','Verify clients','Consult','Plan assignment','Authorize and run','Continue team'].includes(input.action)){
    assert(!('provider' in input))
    return save(input)
  }
  assert(input.included===true && (input.search===undefined || typeof input.search==='boolean'))
  const access=all('SELECT allowed FROM permissions WHERE site=?',input.site)[0]
  assert(['Codex','Claude'].includes(input.provider))
  if(access)assert(['Both',input.provider].includes(access.allowed))
  busy=true
  try{
    if(input.action==='Run role')return await launch(input)
    const {site,provider,value}=input
    const project=all('SELECT * FROM sites WHERE id=?',site)[0]
    assert(project)
    project.goal=describe(project)
    if(input.action==='Plan assignment')return await plan(input,project)
    if(['Authorize and run','Continue team'].includes(input.action)){
      const allowed=access?.allowed==='Both'?[provider,provider==='Codex'?'Claude':'Codex']:[provider]
      return await coordinate(input,allowed)
    }
    if(input.action==='Verify clients'){
      await invoke(['verify',provider])
    }else{
      const question=clean(value)
      const history=all('SELECT question,answer FROM messages WHERE site=? ORDER BY rowid DESC LIMIT 5',site).reverse()
      const backlog=all('SELECT title,stage,due,priority FROM tasks LEFT JOIN queue ON task=tasks.id WHERE site=? ORDER BY coalesce(priority,2),tasks.id DESC',site)
      const answer=clean(await request('Conversation',provider,project,{question},history,backlog.map(t=>JSON.stringify(t))))
      run('INSERT INTO messages VALUES(?,?,?,CURRENT_TIMESTAMP)',site,question,provider+' · '+answer)
    }
    return site
  }finally{
    busy=false
  }
}
async function rehearsal(){
  await new Promise(resolve=>lab.server.listen(0,'127.0.0.1',resolve))
  try{
    const site=save({action:'site',value:crypto.randomUUID(),due:'HTTP verification',access:'Neither'})
    save({action:'brief',site,value:crypto.randomUUID()})
    const id=all('SELECT id FROM tasks WHERE site=?',site)[0].id
    const task={site,id}
    await assert.rejects(()=>dispatch({...task,version:1,action:'Open lab'}))
    save({...task,version:1,action:'Authorize brief'})
    save({...task,version:2,action:'Submit draft',value:crypto.randomUUID()})
    save({...task,version:3,action:'Pass review',value:'Checked'})
    await dispatch({...task,version:4,action:'Open lab'})
    const {version,draft,live}=lab.current(id)
    const input={site,id,version,serial:0,action:'Publish'}
    await assert.rejects(()=>dispatch(input))
    save({...input,action:'Approve revision',due:'2099-12-01',outcome:'More visits',baseline:'100',period:'Weekly'})
    input.version++
    await assert.rejects(()=>dispatch({...input,site:1}))
    await assert.rejects(()=>dispatch({...input,version}))
    run('UPDATE tasks SET draft=? WHERE id=?','Tampered',id)
    await assert.rejects(()=>dispatch(input))
    run('UPDATE tasks SET draft=? WHERE id=?',draft,id)
    const editorial=join(vault(site),'Editorial rules.md')
    const original=readFileSync(editorial,'utf8')
    writeFileSync(editorial,'New policy')
    await assert.rejects(()=>dispatch(input),/Editorial context/)
    writeFileSync(editorial,original)
    await dispatch(input)
    assert.equal(lab.current(id).state,'Verified')
    await assert.rejects(()=>dispatch(input))
    lab.schedule('2099-12-02')
    lab.schedule('2099-12-03')
    assert.equal(all("SELECT * FROM events WHERE task=? AND action LIKE 'Missed%'",id).length,1)
    for(const [serial,value] of [60,90,70,60].entries()){
      if(serial===1)await assert.rejects(()=>dispatch({...input,action:'Sample',serial:2,week:'2020-01-05',value:0}),/Invalid reporting week/)
      await dispatch({...input,action:'Sample',serial:serial+1,value,week:['2020-01-05','2020-01-12','2020-01-19','2020-01-26'][serial]})
    }
    assert(lab.current(id).investigation)
    assert.equal(all('SELECT * FROM tasks WHERE site=?',site).length,2)
    await assert.rejects(()=>dispatch({...input,action:'Sample',serial:5,value:40}))
    await dispatch({...input,serial:5,action:'Restore'})
    await lab.verify(id,live)
    assert.equal(lab.current(id).state,'Restored')
    const breakDirections=req=>{
      if(lab.current(id).state==='Checking' && req.url==='/'+id+'/status')req.url='/missing'
    }
    lab.server.prependListener('request',breakDirections)
    await dispatch({...input,serial:6})
    assert.equal(lab.current(id).state,'Blocked')
    lab.server.off('request',breakDirections)
    assert.equal(lab.current(id).live,draft)
    await assert.rejects(()=>dispatch({...input,serial:7}))
    await dispatch({...input,serial:7,action:'Restore'})
    await lab.verify(id,live)
    assert.equal(lab.current(id).state,'Restored')
    save({...input,action:'Request changes',value:'Revise before reapproval'})
    await assert.rejects(()=>dispatch({...input,version:input.version+1,serial:8}))
    save({...task,version:6,action:'Submit draft',value:'Second'})
    save({...task,version:7,action:'Pass review',value:'Reviewed'})
    save({...task,version:8,action:'Approve revision',due:'2099-12-31',outcome:'More',baseline:'200',period:'Weekly'})
    run("UPDATE releases SET state='Verified',released=5,reminder='Old' WHERE task=?",id)
    assert.throws(()=>save({...task,version:9,action:'Record findings',value:'Premature'}))
    await assert.rejects(()=>dispatch({...task,action:'Verify clients',provider:'Codex',included:true}))
    console.log('HTTP release, missed follow-up, decline, rollback and failure pause passed')
  }finally{lab.server.close()}
}
if(testing){
  assert.equal(snapshot().sites.length,0)
  const makeSite=()=>save({action:'site',value:crypto.randomUUID(),due:crypto.randomUUID(),access:'Both'})
  makeSite()
  makeSite()
  const brief=site=>save({action:'brief',site,value:crypto.randomUUID()})
  brief(1)
  save({action:'Authorize brief',site:1,id:1,version:1})
  save({action:'Submit draft',site:1,id:1,version:2,value:crypto.randomUUID()})
  brief(1)
  brief(2)
  const review={action:'Pass review',site:1,id:1,version:3,value:'Checked'}
  await assert.rejects(()=>dispatch({...review,provider:'Claude'}))
  await assert.rejects(()=>dispatch({action:'Run role',site:1,id:1,version:3,provider:'Codex'}))
  assert.throws(()=>save({...review,site:2}))
  assert.throws(()=>save({...review,action:'Approve revision'}))
  save(review)
  assert.throws(()=>save(review))
  save({...review,action:'Request changes',version:4})
  assert.throws(()=>save({...review,action:'Approve revision',version:5,due:'2027-01-01'}))
  assert(snapshot(1).tasks.every(t=>t.site===1))
  await assert.rejects(()=>launch({site:2,id:1,version:5,provider:'Claude'}))
  save({site:1,action:'Propose',scope:'Framework',value:'Update test'})
  save({site:1,id:1,action:'Accept proposal'})
  assert.throws(()=>save({site:1,id:1,action:'Accept proposal'}))
  assert(compare('a\nb','a\nc')==='- b\n+ c')
  assert(snapshot(2).events.every(e=>e.task===3))
  const restricted=save({action:'site',value:'Local only',due:'No external tools',access:'Neither'})
  await assert.rejects(()=>dispatch({site:restricted,action:'Consult',value:'goal',provider:'Claude',included:true}))
  save({action:'Submit draft',site:1,id:1,version:5,value:'Alternate text',provider:'Codex'})
  assert.throws(()=>save({...review,version:6}))
  assert.throws(()=>save({...review,version:6,provider:'Codex'}))
  save({...review,version:6,provider:'Claude'})
  save({...review,version:7,action:'Approve revision',due:'2028-02-01'})
  save({...review,version:8,action:'Request changes'})
  assert.throws(()=>save({...review,version:9,action:'Approve revision',due:'2028-02-01'}))
  save({site:2,action:'Propose',scope:'Project',field:'Brand voice',value:'First goal'})
  save({site:2,action:'Propose',scope:'Project',field:'Brand voice',value:'Second goal'})
  save({site:2,action:'Accept proposal',id:3})
  assert.throws(()=>save({site:2,action:'Accept proposal',id:2}))
  const site=save({action:'site',value:'Field test',profile:['Readers','Goal','Evidence','Weekly','Tools'],access:'Codex'})
  save({site,action:'brief',value:'One'})
  const id=snapshot(site).tasks[0].id
  save({site,id,version:1,action:'Authorize brief'})
  save({site,id,version:2,action:'Submit draft',provider:'Codex',value:'Draft'})
  await dispatch({site,id,version:3,action:'Owner review',value:'Checked sources'})
  save({site,action:'Propose',scope:'Project',field:'Brand voice',value:'Formal'})
  save({site,action:'Accept proposal',id:snapshot(site).proposals[0].id})
  const updated=snapshot(site)
  assert.deepEqual(Object.values(updated.sites.find(s=>s.id===site).profile).sort(),['Readers','Goal','Evidence','Weekly','Tools','Formal'].sort())
  assert.equal(updated.tasks[0].stage,3)
  assert.throws(()=>save({site,id,version:4,action:'Approve revision',due:'2099-01-01'}),/Editorial context/)
  await assert.rejects(()=>dispatch({site,action:'Verify clients',provider:'Claude',included:true}))
  await rehearsal()
  console.log('Isolation, stale review and approval gates passed')
}else{
  run("UPDATE jobs SET status='Interrupted — review before retrying' WHERE status='Running'")
  lab.server.listen(4398,'127.0.0.1')
  lab.schedule()
  setInterval(()=>lab.schedule(),60000)
  const origin='http://127.0.0.1:4387'
  http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    try{
      assert(req.headers.host==='127.0.0.1:4387')
      if(req.method==='GET' && req.url==='/'){
        res.setHeader('Content-Type','text/html; charset=utf-8')
        return res.end(readFileSync('index.html'))
      }
      const url=new URL(req.url,origin)
      assert(url.pathname==='/data')
      let site=url.searchParams.has('site')?Number(url.searchParams.get('site')):undefined
      if(req.method==='POST'){
        assert(req.headers.origin===origin && req.headers['content-type']==='application/json')
        let body=''
        req.setEncoding('utf8')
        for await(const part of req){body+=part;assert(body.length<100000)}
        const input=JSON.parse(body)
        assert(input && typeof input.action==='string')
        if(input.action!=='site')assert(Number.isSafeInteger(input.site))
        if(input.id!==undefined)assert(Number.isSafeInteger(input.id))
        if(input.version!==undefined)assert(Number.isSafeInteger(input.version))
        site=await dispatch(input)
      }else assert(req.method==='GET')
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify(snapshot(site)))
    }catch(error){
      res.writeHead(message(error).startsWith('Provider paused')?503:400).end(message(error))}
  }).listen(4387,'127.0.0.1',()=>console.log(origin))
}
