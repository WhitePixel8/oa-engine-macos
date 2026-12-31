import sys,os,shutil,py_compile,plistlib,subprocess,json
from pathlib import Path
root=Path(__file__).resolve().parent
os.chdir(root)
from installer.mac_assets import audit, pack
for script in ('mac_prepare.py','mac_webkit.py'):
    subprocess.run([sys.executable,script,'src','webbundle.py'],check=True)
pack()
dest=root.parent/os.getenv('OA_OUT','dist')/'O.A. Engine.app'/'Contents'
if dest.exists(): raise SystemExit('Use a new empty OA_OUT for each build')
res=dest/'Resources'
mac=dest/'MacOS'
app=res/'app'
mac.mkdir(parents=True,exist_ok=True)
app.mkdir(parents=True,exist_ok=True)
version=json.loads(Path('package.json').read_text())['version']
(dest/'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleName='O.A. Engine',CFBundleDisplayName='O.A. Engine',CFBundleExecutable='OAEngine',CFBundleIdentifier='org.oaengine.mac',CFBundlePackageType='APPL',CFBundleVersion=os.getenv("OA_BUILD_NUMBER","109.28"),CFBundleShortVersionString=version,CFBundleIconFile='oa.icns',NSHighResolutionCapable=True,NSAppTransportSecurity={'NSAllowsLocalNetworking':True})))
subprocess.run(['sips','-s','format','icns','src/oa.ico','--out',str(res/'oa.icns')],check=False)
def copy(a,b,*exclude):
    shutil.copytree(a,b,symlinks=True,dirs_exist_ok=True,ignore=shutil.ignore_patterns('__pycache__','._*','.DS_Store','*.dll','*.exe','*.jar','.git',*exclude))
runtime=res/'runtime'
(runtime/'bin').mkdir(parents=True,exist_ok=True)
shutil.copy2(Path(sys.base_prefix)/'bin/python3.12',runtime/'bin/python3.12')
copy(Path(sys.base_prefix)/'lib',runtime/'lib','site-packages','*.tbd.in')
copy(Path(sys.prefix)/'lib/python3.12/site-packages',runtime/'lib/python3.12/site-packages','PyInstaller','_pyinstaller_hooks_contrib','altgraph','macholib')
for name in ['src/vendor','src/models','ai-models']:
    copy(name,app/name,'vocal-separation','pytorch_model.bin','export_onnx.py','src')
if not (app/'ai-models/apollo/LICENSE').is_file(): raise FileNotFoundError('Missing Apollo license')
shutil.copy2('analysis/cue_sequence.npz',app/'analysis-cue.npz')
for source in ['mac_library.py','app_paths.py','server.py','desktop_app.py','webbundle.py','updater.py',*Path('analysis').glob('*.py'),*(Path('payment')/(name+'.py') for name in
    '__init__ agent author_model catalog_client config ed25519 genre_database genre_example license mac_store secure shipped'.split())]:
    source=Path(source)
    if source.name.startswith(('test_', 'admin.')) or str(source)=='payment/server.py':continue
    target=app/source.with_suffix('.pyc')
    target.parent.mkdir(exist_ok=True,parents=True)
    py_compile.compile(str(source),str(target),str(source),doraise=True,optimize=2)
(app/'analysis-cue.npz').replace(app/'analysis/cue_sequence.npz')
launch=mac/'OAEngine'
launch.write_text("""#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/../Resources"
case "$PWD" in
 /Volumes/OADev/*) export OA_MAC_HOME="${OA_MAC_HOME:-/Volumes/OADev/release-data}" ;;
esac
if [ -n "${OA_MAC_HOME:-}" ]; then
 export HOME="$OA_MAC_HOME/home" TMPDIR="$OA_MAC_HOME/tmp/" XDG_CACHE_HOME="$OA_MAC_HOME/cache"
 mkdir -p "$HOME" "$TMPDIR" "$XDG_CACHE_HOME"
fi
unset PYTHONHOME PYTHONPATH PYTHONSTARTUP OA_OPEN_BROWSER
/usr/bin/codesign --verify "$PWD/../.."
export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
exec "$PWD/runtime/bin/python3.12" -B -s "$PWD/app/desktop_app.pyc" "$@"
""")
launch.chmod(0o755)

audit(dest)
