import http from 'node:http'
import assert from 'node:assert/strict'

export function page(text){
  const safe=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  return '<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>WCAT local preview</title><style>main{margin:8vh auto;padding:5%;max-width:640px;font:20px/1.6 Georgia;white-space:pre-wrap}</style><main>'+safe+'</main><a href="status">Service status</a>'
}
export function publishing(db,checkReview){
  const host=()=> '127.0.0.1:'+server.address().port
  const url=id=> 'http://'+host()+'/'+id+'/'
  const one=(sql,...values)=>db.prepare(sql).get(...values)
  const run=(sql,...values)=>db.prepare(sql).run(...values)
  // Preserve the original single-target release history on upgrade.
  if(one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='orchard'")){
    db.exec('BEGIN; DROP INDEX IF EXISTS one_orchard; ALTER TABLE orchard RENAME TO releases; ALTER TABLE releases ADD COLUMN baseline INTEGER DEFAULT 100; COMMIT')
  }
  db.exec(`CREATE TABLE IF NOT EXISTS releases(
    task INTEGER PRIMARY KEY REFERENCES tasks, live TEXT, previous TEXT, state TEXT, serial INTEGER DEFAULT 0,
    approved TEXT, signed INTEGER, released INTEGER, reminder TEXT, low INTEGER DEFAULT 0, investigation INTEGER, baseline INTEGER)`)
  if(!db.prepare('PRAGMA table_info(releases)').all().some(c=>c.name==='week')){
    db.exec('ALTER TABLE releases ADD COLUMN week TEXT')
  }
  const current=id=>one('SELECT * FROM releases JOIN tasks ON tasks.id=releases.task WHERE task=?',id)
  function due(id){
    const r=current(id)
    return r.state==='Verified' && r.released===r.version && r.stage===4 && r.reminder
  }
  const event=(id,action,revision)=>run('INSERT INTO events(task,action,revision) VALUES(?,?,?)',id,action,revision)
  function create({site,id,version}){
    assert(one('SELECT id FROM tasks WHERE id=? AND site=? AND version=? AND stage=3',id,site,version))
    run("INSERT INTO releases(task,live,state) VALUES(?,?,'Ready')",id,'')
    return site
  }
  function snapshot(id){
    const r=current(id)
    if(!r)return
    const {task,state,serial,live,released,reminder,low,investigation,baseline,previous}=r
    return {week:r.week,task,state,serial,live,released,reminder,low,investigation,baseline,url:server.listening?url(id):null,canRestore:previous!==null}
  }
  function schedule(day=new Date().toLocaleDateString('sv-SE')){
    const scheduled=db.prepare("SELECT task,due FROM releases JOIN tasks ON tasks.id=task WHERE state='Verified' AND stage=4 AND released=version AND reminder IS NULL AND due<=?").all(day)
    for(const {task,due} of scheduled){
      const status=due<day?'Missed — reconfirm relevance':'Due — review evidence'
      if(run('UPDATE releases SET reminder=? WHERE task=? AND reminder IS NULL',status,task).changes)event(task,status,due)
    }
  }
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self' http://127.0.0.1:4387")
    const route=/^\/(\d+)\/(preview|status)?$/.exec(req.url)
    if(req.headers.host!==host() || req.method!=='GET' || !route)return res.writeHead(404).end()
    const r=current(Number(route[1]))
    if(!r)return res.writeHead(404).end()
    if(route[2]==='status')return res.end('<h1>WCAT local service available</h1>')
    res.end(page(route[2]==='preview'?r.draft:r.live))
  })
  async function verify(id,text){
    const options={redirect:'error',signal:AbortSignal.timeout(4000)}
    const response=await fetch(url(id),options)
    assert(response.status===200 && await response.text()===page(text))
    const statusPage=await fetch(url(id)+'status',options)
    assert(statusPage.status===200 && (await statusPage.text()).includes('WCAT local service available'))
  }
  let running=false
  async function release({site,id,version,serial,action,value,week}){
    const r=current(id)
    assert(server.listening)
    assert(!running && r && r.site===site && r.task===id && version===r.version && serial===r.serial)
    if(action==='Sample'){
      assert(r.state==='Verified' && r.stage===4 && r.version===r.released && !r.investigation && Number.isSafeInteger(value) && value>=0)
      const date=new Date(week)
      if(typeof week!=='string' || !/^\d{4}-\d\d-\d\d$/.test(week) || !Number.isFinite(+date) ||
         !date.toISOString().startsWith(week) || date.getUTCDay()!==0 || week>new Date().toLocaleDateString('sv-SE') || week<=r.week)
        throw Error('Invalid reporting week. Choose a Sunday after the previous sample, no later than today.')
      const consecutive=r.week && date-new Date(r.week)===7*86400000
      const low=value<r.baseline*0.75?(consecutive?r.low+1:1):0
      db.exec('SAVEPOINT sample')
      try{
        run('UPDATE releases SET week=?,low=?,serial=serial+1 WHERE task=?',week,low,id)
        event(id,'Simulated weekly visits',week+' · '+value)
        if(low>=2){
          const investigation=run('INSERT INTO tasks(site,title) VALUES(?,?)',site,'Investigate sustained decline: check tracking, seasonality, site edits and competitors before changing content.').lastInsertRowid
          event(investigation,'brief','Two consecutive weeks below 75% of baseline. Weekly baseline: '+r.baseline)
          run('UPDATE releases SET investigation=? WHERE task=?',investigation,id)
          event(id,'Performance alert','Investigation #'+investigation)
        }
        db.exec('RELEASE sample')
      }catch(error){
        db.exec('ROLLBACK TO sample; RELEASE sample')
        throw error
      }
      return site
    }
    const restore=action==='Restore'
    if(restore)assert(r.previous!==null)
    else if(action==='Recheck'){
      assert(r.state==='Blocked' && r.previous===null)
      await verify(id,r.live)
      assert(current(id).serial===serial)
      run("UPDATE releases SET state='Ready',serial=serial+1 WHERE task=?",id)
      event(id,'Rechecked','Baseline verified')
      return site
    }
    else{
      assert(action==='Publish' && r.stage===4 && ['Ready','Restored','Verified'].includes(r.state))
      assert(r.approved===r.draft && r.released!==version)
      assert(r.signed===version)
      checkReview(site,id)
    }
    running=true
    try{
      if(!restore){
        await verify(id,r.live)
        checkReview(site,id)
        const latest=current(id)
        assert(latest.version===version && latest.stage===4 && latest.draft===r.draft && latest.live===r.live)
      }
      const target=restore?r.previous:r.draft
      run("UPDATE releases SET live=?,previous=?,state='Checking',serial=serial+1,released=?,reminder=NULL,low=0,week=NULL,investigation=NULL WHERE task=?",target,restore?null:target===r.live?r.previous:r.live,restore?null:version,id)
      event(id,restore?'Restore started':'Release started','v'+version+' · '+url(id)+'\nPrior page:\n'+r.live+'\nReplacement:\n'+target)
      await verify(id,target)
      run('UPDATE releases SET state=? WHERE task=?',restore?'Restored':'Verified',id)
      event(id,restore?'Rollback verified':'Release verified','HTTP 200 · exact page and status link checked')
      if(!restore)schedule()
    }catch(error){
      if(error.message.startsWith('Editorial context'))throw error
      run("UPDATE releases SET state='Blocked' WHERE task=?",id)
      event(id,'Verification alert','Releases paused. Check the page and restore the last verified copy if available.')
    }finally{running=false}
    return site
  }
  run("UPDATE releases SET state='Blocked' WHERE state='Checking'")
  server.on('error',()=>console.error('Local release server unavailable on port 4398. Releases disabled.'))
  return {due,create,server,release,schedule,snapshot,current,verify}
}
