import {mkdirSync,readFileSync,writeFileSync,lstatSync,existsSync,renameSync,mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'

export const root=process.argv.includes('--test')?mkdtempSync(join(tmpdir(),'wcat-')):join(process.env.LOCALAPPDATA || process.env.HOME,'WCAT','Vaults')
export function vault(site){
  assert(Number.isSafeInteger(site) && site>0)
  const dir=join(root,String(site))
  mkdirSync(dir,{recursive:true})
  for(const path of [root,dir])assert(!lstatSync(path).isSymbolicLink())
  return dir
}
export function knowledge(site,role){
  const dir=vault(site)
  const shared=['Audience','Brand','Architecture','Topics','Editorial rules','Findings','Sources']
  const own=role==='Orchestrator'?'Strategist':role
  const names=role?[...shared,own]:[...shared,'Strategist','Developer','Analyst','Reviewer']
  return names.map(name=>{
    const path=join(dir,name+'.md')
    if(!existsSync(path))writeFileSync(path,'# '+name+'\n',{flag:'wx'})
    const stat=lstatSync(path)
    assert(stat.isFile() && stat.nlink===1 && stat.size<=32000)
    const text=readFileSync(path,'utf8')
    return name==='Sources' && text==='# Sources\n'?'':text
  }).filter(Boolean).join('\n')
}
export function handoff(task,events,compact=false){
  const next=['Owner authorization','Draft','Independent review','Owner approval','Measure results','Closed'][task.stage]
  if(compact){
    const lastDraft=events.findLastIndex(e=>e.action==='Submit draft')
    events=events.filter((e,i)=>i>=lastDraft || !['Submit draft','Release started','Restore started'].includes(e.action))
  }
  const note=['# '+task.title,'Revision '+task.version,'Next: '+next,...events.map(e=>'## '+e.action+' · '+e.at+' UTC\n'+e.revision)].join('\n\n')
  if(compact)return note
  generated(task.site,'Task-'+task.id+'.md',note)
  if(task.draft)generated(task.site,'Draft-'+task.id+'.md',task.draft)
  return note
}
function generated(site,name,note){
  const folder=join(vault(site),'Generated')
  mkdirSync(folder,{recursive:true})
  assert(!lstatSync(folder).isSymbolicLink())
  const path=join(folder,name)
  if(existsSync(path)){
    const stat=lstatSync(path)
    assert(stat.isFile() && stat.nlink===1)
    if(stat.size===Buffer.byteLength(note) && readFileSync(path,'utf8')===note)return note
  }
  const temp=path+'.'+crypto.randomUUID()
  writeFileSync(temp,note,{flag:'wx'})
  renameSync(temp,path)
  return note
}
export function compare(before,after){
  const old=before.split('\n'), fresh=after.split('\n')
  let start=0
  while(start<old.length && old[start]===fresh[start])start++
  while(old.length>start && fresh.length>start && old.at(-1)===fresh.at(-1)){
    old.pop()
    fresh.pop()
  }
  return [...old.slice(start).map(line=>'- '+line),...fresh.slice(start).map(line=>'+ '+line)].join('\n')
}
