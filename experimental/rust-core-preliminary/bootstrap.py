"""Official pinned rustup bootstrap; all mutable installation paths stay here."""
import hashlib, json, os, pathlib, subprocess, time, urllib.request
P = pathlib.Path(__file__).resolve().parent
for d in ['downloads', '.tmp', '.cargo', '.rustup']:
    (P/d).mkdir(exist_ok=True)
env = dict(os.environ, RUSTUP_HOME=str(P/'.rustup'), CARGO_HOME=str(P/'.cargo'), TMPDIR=str(P/'.tmp'), CARGO_TARGET_DIR=str(P/'target'))
base = 'https://static.rust-lang.org/rustup/archive/1.28.1/x86_64-unknown-linux-gnu/rustup-init'
def get(url):
    with urllib.request.urlopen(url, timeout=90) as r: return r.read()
started = time.time()
data = get(base)
expected = get(base+'.sha256').decode().split()[0]
actual = hashlib.sha256(data).hexdigest()
assert expected == actual, (expected, actual)
exe = P/'downloads/rustup-init'
exe.write_bytes(data); exe.chmod(0o700)
r = subprocess.run([str(exe), '-y', '--no-modify-path', '--profile', 'minimal', '--default-toolchain', '1.85.1', '--default-host', 'x86_64-unknown-linux-gnu'], env=env)
record = dict(url=base, sha256=actual, checksum_url=base+'.sha256', toolchain='1.85.1-x86_64-unknown-linux-gnu', exitCode=r.returncode, seconds=round(time.time()-started, 3))
(P/'downloads/install.json').write_text(json.dumps(record, indent=2)+'\n')
print(json.dumps(record), flush=True)
raise SystemExit(r.returncode)
