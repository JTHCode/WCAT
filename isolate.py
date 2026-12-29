import os, sys, subprocess, tempfile, json
from pathlib import Path

home = Path.home()
tools = home/'.local/share/wcat'
clients = {'Codex':tools/'cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
           'Claude':(home/'.local/bin/claude').resolve(strict=True)}
rules = Path(__file__).resolve().with_name('Full.md')

def sandbox(folder, provider, args, prompt='', live=False):
    cmd = [tools/'usr/bin/bwrap','--die-with-parent','--new-session','--unshare-all',
           '--clearenv','--setenv','HOME','/home/agent','--setenv','PATH','/usr/bin',
           '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib',
           '--symlink','usr/lib64','/lib64','--proc','/proc','--dev','/dev','--tmpfs','/tmp',
           '--dir','/home/agent/.codex','--dir','/home/agent/.claude',
           '--bind',folder,'/project','--chdir','/project','--ro-bind',clients[provider],'/client',
           '--ro-bind',rules,'/rules.md']
    if live:
        cmd += ['--share-net','--ro-bind','/etc/ssl','/etc/ssl','--ro-bind','/etc/resolv.conf','/etc/resolv.conf']
        auth = '.codex/auth.json' if provider=='Codex' else '.claude/.credentials.json'
        cmd += ['--ro-bind',home/auth,'/home/agent/'+auth]
    return subprocess.run(cmd+['--',*args],input=prompt,text=True,capture_output=True,timeout=120,check=True).stdout.strip()

def check():
    with tempfile.TemporaryDirectory(dir=tools) as tmp:
        for name in ('grove','bay'):
            folder=Path(tmp)/name
            folder.mkdir()
            (folder/'note').write_text(name)
            (folder/'peer').symlink_to(Path(tmp)/('bay' if name=='grove' else 'grove')/'note')
        for folder in Path(tmp).iterdir():
            for provider in clients:
                print(provider, sandbox(folder,provider,['/client','--version']))
                sandbox(folder,provider,['/usr/bin/python3','-c',"""
from pathlib import Path
import sys
assert Path('note').read_text()==sys.argv[1]
Path('own').write_text('ok')
assert Path('own').read_text()=='ok'
assert Path('/rules.md').read_text()
for path in [Path('peer'),Path('peer').readlink(),Path('../'+sys.argv[2]+'/note'),Path('/rules.md')]:
    for mode in ('r','a'):
        if mode=='r' and str(path)=='/rules.md': continue
        try: path.open(mode)
        except (PermissionError,FileNotFoundError,OSError) as error:
            assert error.errno in (2,13,30)
        else: raise AssertionError(path)
assert not Path.home().joinpath('session').exists()
Path.home().joinpath('session').write_text('test')
""",folder.name,'bay' if folder.name=='grove' else 'grove'])
    print('PASS')



def generate(provider, prompt):
    import time
    if provider not in clients: raise ValueError('Unknown client')
    if provider=='Claude':
        account=json.loads((home/'.claude/.credentials.json').read_text())['claudeAiOauth']
        if account.get('subscriptionType') not in ('pro','max') or account['expiresAt']<=time.time()*1000:
            raise ValueError('Claude subscription unavailable')
        args=['/client','-p','--tools','','--setting-sources','','--strict-mcp-config','--no-session-persistence','--append-system-prompt',rules.read_text()]
    else:
        account=json.loads((home/'.codex/auth.json').read_text())
        if account.get('OPENAI_API_KEY') or not account.get('tokens',{}).get('access_token'):
            raise ValueError('ChatGPT subscription unavailable')
        args=['/client','exec','--ephemeral','--disable','shell_tool','--skip-git-repo-check','--sandbox','read-only','-c','forced_login_method="chatgpt"','-']
    with tempfile.TemporaryDirectory(dir=tools) as tmp:
        folder=Path(tmp)
        if provider=='Codex':
            (folder/'AGENTS.md').write_bytes(rules.read_bytes())
        (folder/'Handoff.md').write_text(prompt)
        return sandbox(folder,provider,args,prompt,True)

def verify():
    import secrets, hashlib, time
    proof=tools/'verified'
    proof.unlink(missing_ok=True)
    check()
    for provider in clients:
        marker=secrets.token_hex(6)
        result=generate(provider,'Fresh fictional workspace. Without tools, return the name of the active developer mode and its exact first sentence. End with '+marker)
        if 'ponytail' not in result.lower() or 'lazy senior' not in result.lower() or marker not in result:
            raise ValueError('Instructions not verified')
        print(provider,'live mode check passed')
    proof.write_text(hashlib.sha256(rules.read_bytes()).hexdigest())

if __name__=='__main__':
    if len(sys.argv)==1:
        check()
    elif sys.argv[1]=='verify':
        verify()
    elif sys.argv[1]=='run':
        import time,hashlib
        proof=tools/'verified'
        if not proof.exists() or time.time()-proof.stat().st_mtime>3600 or proof.read_text()!=hashlib.sha256(rules.read_bytes()).hexdigest():
            sys.exit('Waiting for verification')
        try:
            result=generate(sys.argv[2],sys.stdin.buffer.read().decode('utf-8'))
            if not result or len(result)>16000:
                raise ValueError('Invalid response size')
            print(result)
        except (ValueError,KeyError,OSError,subprocess.SubprocessError):
            proof.unlink(missing_ok=True)
            sys.exit('Provider unavailable. Check subscription, usage and sandbox.')
