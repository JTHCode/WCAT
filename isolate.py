import sys, subprocess, tempfile, json, shutil, hashlib, time
from pathlib import Path

home = Path.home()
tools = home/'.local/share/wcat'
clients = {'Codex':tools/'cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
           'Claude':home/'.local/bin/claude'}
for name,path in clients.items():
    clients[name] = path.resolve() if path.is_file() else Path(shutil.which(name.lower()) or path).resolve()
bwrap = tools/'usr/bin/bwrap'
if not bwrap.is_file():
    bwrap = Path(shutil.which('bwrap') or bwrap)
rules = Path(__file__).resolve().with_name('Full.md')

def sandbox(folder, provider, args, prompt='', live=False):
    cmd = [bwrap,'--die-with-parent','--new-session','--unshare-all',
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

def check(providers):
    with tempfile.TemporaryDirectory(dir=tools) as tmp:
        for name in ('grove','bay'):
            folder=Path(tmp)/name
            folder.mkdir()
            (folder/'note').write_text(name)
            (folder/'peer').symlink_to(Path(tmp)/('bay' if name=='grove' else 'grove')/'note')
        for folder in Path(tmp).iterdir():
            for provider in providers:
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



def generate(provider, prompt, search=False):
    if provider not in clients: raise ValueError('Unknown client')
    if provider=='Claude':
        account=json.loads((home/'.claude/.credentials.json').read_text())['claudeAiOauth']
        if not account.get('accessToken') or account.get('subscriptionType') not in ('pro','max') or account['expiresAt']<=time.time()*1000:
            raise ValueError('Claude subscription unavailable')
        args=['/client','-p','--tools','WebSearch' if search else '','--setting-sources','','--strict-mcp-config','--no-session-persistence','--append-system-prompt',rules.read_text()]
        if search: args.extend(['--allowedTools','WebSearch'])
    else:
        account=json.loads((home/'.codex/auth.json').read_text())
        if account.get('auth_mode')!='chatgpt' or account.get('OPENAI_API_KEY') or not account.get('tokens',{}).get('access_token'):
            raise ValueError('ChatGPT subscription unavailable')
        args=['/client','exec','--ephemeral','--disable','shell_tool','--disable','apps','-c','web_search="live"' if search else 'web_search="disabled"','--skip-git-repo-check','--sandbox','read-only','-c','forced_login_method="chatgpt"','-']
    with tempfile.TemporaryDirectory(dir=tools) as tmp:
        folder=Path(tmp)
        if provider=='Codex':
            (folder/'AGENTS.md').write_bytes(rules.read_bytes())
        (folder/'Handoff.md').write_text(prompt)
        return sandbox(folder,provider,args,prompt,True)

def verify(provider,proof):
    import secrets
    check([provider])
    marker=secrets.token_hex(6)
    result=generate(provider,'Fresh fictional workspace. Without tools, return the name of the active developer mode and its exact first sentence. End with '+marker)
    if 'ponytail' not in result.lower() or 'lazy senior' not in result.lower() or marker not in result:
        sys.exit('Instructions not verified')
    proof.write_text(hashlib.sha256(rules.read_bytes()).hexdigest())
    print(provider,'live mode check passed')

if __name__=='__main__':
    tools.mkdir(parents=True,exist_ok=True,mode=0o700)
    if len(sys.argv)==1 or sys.argv[1]=='check':
        selected=sys.argv[2:] or list(clients)
        if any(name not in clients or not clients[name].is_file() for name in selected) or not bwrap.is_file():
            sys.exit('Missing client or Bubblewrap')
        check(selected)
        sys.exit()
    action,provider=sys.argv[1:]
    if provider not in clients or action not in ('verify','run','search'):
        sys.exit('Invalid request')
    proof=tools/('verified-'+provider)
    if action=='verify':
        proof.unlink(missing_ok=True)
    elif not proof.exists() or time.time()-proof.stat().st_mtime>3600 or proof.read_text()!=hashlib.sha256(rules.read_bytes()).hexdigest():
        sys.exit('Waiting for verification')
    if not clients[provider].is_file() or not bwrap.is_file():
        sys.exit('Missing client or Bubblewrap')
    try:
        if action=='verify':
            verify(provider,proof)
        else:
            result=generate(provider,sys.stdin.buffer.read().decode('utf-8'),action=='search')
            if not result or len(result)>16000:
                proof.unlink(missing_ok=True)
                sys.exit('Invalid response size')
            print(result)
    except (ValueError,KeyError,TypeError,AttributeError,FileNotFoundError):
        proof.unlink(missing_ok=True)
        sys.exit('Check subscription sign-in and expiry')
    except (OSError,subprocess.SubprocessError):
        proof.unlink(missing_ok=True)
        sys.exit('Client or sandbox failed')
