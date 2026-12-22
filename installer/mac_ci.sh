#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
test "$(uname -sm)" = "Darwin arm64"
work=$(mktemp -d "${TMPDIR%/}/oa-ci.XXXXXXXX")
export OA_MAC_HOME="$work/profile" LOCALAPPDATA="$work/profile" OA_PAYMENT_DIR="$work/profile/payment"
export TMPDIR="$work/tmp/" OA_OUT="$work/payload" PYTHONDONTWRITEBYTECODE=1 COPYFILE_DISABLE=1
export OA_ESBUILD="${OA_ESBUILD:-$work/tools/esbuild}"
mkdir -p "$TMPDIR" "$OA_PAYMENT_DIR" "$work/tests" release
trap 'rm -rf "$work"' EXIT
version=$(node -p "require('./package.json').version")
[[ "$version" =~ ^[0-9]+(\.[0-9]+){1,3}$ ]]
grep -Fq "APP_VERSION = \"$version\"" server.py
# Client-only test profile. No account server or owner configuration is included.
printf '%s\n' '{"enforce":false,"server_url":"https://example.invalid"}' > "$OA_PAYMENT_DIR/app-config.json"
node --test tests/*.test.js
tar -cf - --exclude=shipped.py --exclude=webbundle.py --exclude=app-config.json analysis payment tests app_paths.py server.py updater.py desktop_app.py mac_library.py installer | tar xf - -C "$work/tests"
ln -s "$PWD/tools" "$work/tests/tools"
ln -s "$PWD/src" "$work/tests/src"
ln -s "$PWD/ai-models" "$work/tests/ai-models"
(
  cd "$work/tests"
  export PYTHONPATH=tests
python -m unittest -v test_mac_privacy test_metal_dsp test_analysis test_audio_converter test_audio_decoder test_audio_waveform_endpoint test_auto_cue test_browser_search test_catalog_sources test_catalogue_reuse test_convert_http test_convert_replace test_desktop_import_endpoint test_dj_base test_dj_base_tags test_environment_check test_genre_catalogue_match test_genre_exchange test_genre_learning test_genre_names test_genre_offline test_genre_sources test_key_health test_local_audio test_new_sources test_scanner_engine test_spectrum test_system_resources test_track_mastering test_update_notice test_updater test_waveform_generator test_web_bundle
)
python build_mac.py
app="$OA_OUT/O.A. Engine.app"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --verbose "$app"
"$app/Contents/MacOS/OAEngine" --verify-resources
python -IB installer/check_first_launch.py "$app"
python -IB installer/check_spectrum_png.py "$app"
ln -s /Applications "$OA_OUT/Applications"
cp installer/README-macOS.txt "$OA_OUT/README.txt"
image="OA-Engine-$version-macOS-arm64.dmg"
hdiutil create -srcfolder "$OA_OUT" -fs APFS -format UDZO -volname "OA Engine $version" "$work/$image"
hdiutil verify "$work/$image"
hdiutil attach -readonly -nobrowse -plist "$work/$image" > "$work/volume.plist"
volume=$(python -c 'import plistlib,sys; print(next(v["mount-point"] for v in plistlib.load(open(sys.argv[1],"rb"))["system-entities"] if v.get("mount-point")))' "$work/volume.plist")
trap 'hdiutil detach "$volume" && rm -rf "$work"' EXIT
codesign --verify --verbose "$volume/O.A. Engine.app"
hdiutil detach "$volume"
trap 'rm -rf "$work"' EXIT
mv "$work/$image" release/
(cd release && shasum -a 256 "$image" > "$image.sha256")
