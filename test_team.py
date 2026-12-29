"""Offline Linux / WSL integration test. Run with the WCAT server stopped."""
import json, os, subprocess, tempfile
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

# Both fake clients run through the real Bubblewrap launcher, with invented credentials.
client = r'''#!/usr/bin/python3
import sys
from pathlib import Path
args=sys.argv
if '--version' in args:
    print('Test client')
    sys.exit()
codex='exec' in args
rules=Path('AGENTS.md').read_text() if codex else args[args.index('--append-system-prompt')+1]
assert 'Ponytail' in rules
p=sys.stdin.read()
if p.startswith('Fresh fictional'):
    print('Ponytail lazy senior '+p.split()[-1])
    sys.exit()
role=p.split('.')[0].split()[-1]
assert 'OtherSiteSecret' not in p
for name in ('Developer','Reviewer','Analyst','Orchestrator'):
    assert ('Private'+name in p)==(role==name)
web='WebSearch' in args or 'web_search="live"' in args
assert web==(role in ('Analyst','Reviewer') and 'public test' in p)
if role=='Analyst':
    print('Research reference 735')
elif role=='Orchestrator':
    assert 'Research reference 735' in p
    print('WAIT\nInsufficient evidence' if 'unproven' in p else 'BRIEF\nGarden guide\nExplain drainage.')
elif role=='Developer':
    assert 'Original page example' in p
    assert codex and 'Research reference 735' in p and 'worked example' in p
    print('Revised drainage' if 'Include drainage' in p else 'First attempt')
else:
    assert role=='Reviewer' and not codex and 'Local draft checks' in p and 'WCAT local preview' in p
    if 'malformed' in p: print('PASS without reasons')
    elif 'endless' in p or 'Revised drainage' not in p: print('REVISE\nInclude drainage')
    else: print('PASS\nDrainage confirmed')
'''

def fixtures(home):
    for name in ['codex','claude']:
        path=home/name
        path.write_text(client)
        path.chmod(0o700)
    for name,data in [
        ('.codex/auth.json',dict(auth_mode='chatgpt',tokens=dict(access_token='fixture'))),
        ('.claude/.credentials.json',dict(claudeAiOauth=dict(subscriptionType='pro',accessToken='fixture',expiresAt=9999999999999)))]:
        (home/name).parent.mkdir()
        (home/name).write_text(json.dumps(data))

def test(home):
    def post(action,**fields):
        body=json.dumps(dict(action=action,site=1,**fields)).encode()
        req=Request(url+'/data',body,{'Origin':url,'Content-Type':'application/json'})
        with urlopen(req,timeout=30) as res:
            return json.load(res)
    post('site',value='Fern',due='Gardening',access='Both')
    post('site',value='OtherSiteSecret',due='Other',access='Neither')
    for role in ['Orchestrator','Analyst','Developer','Reviewer']:
        file='Strategist' if role=='Orchestrator' else role
        (home/'WCAT/Vaults/1'/(file+'.md')).write_text('Private'+role)
    for provider in ['Codex','Claude']:
        post('Verify clients',provider=provider,included=True)
    def batch(action,**fields):
        return post(action,provider='Codex',included=True,**fields)
    assert not batch('Plan assignment',value='unproven')['tasks']
    for case in ['public test','endless','malformed']:
        task=batch('Plan assignment',value=case,source='Original page example',search=case=='public test')['tasks'][0]
        assert task['stage']==0
        result=batch('Authorize and run',id=task['id'],version=1,search=case=='public test')
        task=result['tasks'][0]
        jobs=[j for j in result['jobs'] if j['task']==task['id']]
        if case=='public test':
            assert task['stage']==3 and task['draft']=='Revised drainage',jobs
            assert [j['provider'] for j in reversed(jobs[:4])]==['Codex','Claude']*2
        else:
            assert task['stage']==(1 if case=='endless' else 2),jobs
            assert len(jobs)==(8 if case=='endless' else 4)
            try:
                post('Approve revision',id=task['id'],version=task['version'],due='2099-01-01')
            except HTTPError as e:
                assert e.code==400
            else:
                raise AssertionError('Unreviewed draft approved')
    print('PASS: wait, delegation, selective memory, search permissions, revisions, handoff, escalation and sign-off gates')

if __name__=='__main__':
    url='http://127.0.0.1:4387'
    with tempfile.TemporaryDirectory() as tmp:
        fixtures(Path(tmp))
        server=subprocess.Popen(['node','server.mjs'],stdout=subprocess.PIPE,text=True,
            env=dict(PATH=tmp+':'+os.environ['PATH'],HOME=tmp,LOCALAPPDATA=tmp))
        try:
            assert server.stdout.readline().strip()==url
            test(Path(tmp))
        finally:
            server.terminate()
            server.wait()
