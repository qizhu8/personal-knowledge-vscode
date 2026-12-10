"""Run isolated commands and persist exact argv, duration, output and exit status."""
import json, os, pathlib, subprocess, sys, time
P = pathlib.Path(__file__).resolve().parent
(P/'runs').mkdir(exist_ok=True)
for d in ['.tmp', '.cargo', '.rustup']:
    (P/d).mkdir(exist_ok=True)
env = dict(os.environ, RUSTUP_HOME=str(P/'.rustup'), CARGO_HOME=str(P/'.cargo'), TMPDIR=str(P/'.tmp'), CARGO_TARGET_DIR=str(P/'target'), CARGO_INCREMENTAL='0')
env['PATH'] = str(P/'.cargo/bin') + os.pathsep + env['PATH']
argv = sys.argv[1:]
start = time.time()
r = subprocess.run(argv, cwd=P, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
record = dict(argv=argv, exitCode=r.returncode, seconds=round(time.time()-start,3), output=r.stdout)
name = str(time.time_ns())
(P/'runs'/ (name+'.json')).write_text(json.dumps(record, indent=2)+'\n')
print(json.dumps(record, indent=2), flush=True)
raise SystemExit(r.returncode)
