"""Which parts the program needs are present on this computer (checked on start and shown in the sources window)."""
import glob
import os
from pathlib import Path

_WEBVIEW2_KEY = r"\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"


def webview2_runtime_version() -> str | None:
    """Version of the installed Microsoft Edge WebView2 Runtime (what draws the program's window), or None."""
    if os.name != "nt":
        return None
    try:
        import winreg

        for hive, path in (
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node" + _WEBVIEW2_KEY),
            (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE" + _WEBVIEW2_KEY),
            (winreg.HKEY_CURRENT_USER, "Software" + _WEBVIEW2_KEY),
        ):
            try:
                with winreg.OpenKey(hive, path) as key:
                    version = str(winreg.QueryValueEx(key, "pv")[0])
                    if version and version != "0.0.0.0":
                        return version
            except OSError:
                continue
    except ImportError:
        return None
    # The registry can lag behind a machine-wide install: the runtime's own folder is just as good a proof.
    for pattern in (r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe",
                    r"C:\Program Files\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe"):
        found = sorted(glob.glob(pattern))
        if found:
            return Path(found[-1]).parent.name
    return None


def _visual_cpp_runtime_loads() -> bool:
    if os.name != "nt":
        return True
    try:
        import ctypes

        ctypes.WinDLL("vcruntime140_1.dll")
        ctypes.WinDLL("msvcp140.dll")
        return True
    except OSError:
        return False


def check_components(app_root: Path) -> list[dict]:
    """[{id, label, ok, required, detail}] for everything the portable folder or the computer has to provide."""
    from .audio_decoder import AudioDecodeError, ffmpeg_executable
    from .fingerprint import fingerprint_tool

    app_root = Path(app_root)

    def shipped(name: str) -> Path:  # inside _internal in the built app, next to the exe in older builds and in the sources
        inside = app_root / "_internal" / name
        return inside if inside.exists() else app_root / name

    webview = webview2_runtime_version()
    try:
        ffmpeg_executable()
        ffmpeg_ok = True
    except AudioDecodeError:
        ffmpeg_ok = False
    model = shipped("src") / "models" / "Xenova" / "clap-htsat-unfused" / "onnx" / "model_quantized.onnx"
    waveform = next((path for path in (shipped("tools") / "audiowaveform" / "audiowaveform.exe",) if path.is_file()), None)
    tool = fingerprint_tool([shipped("tools"), shipped("tools") / "fpcalc"])
    cpp_runtime = _visual_cpp_runtime_loads()
    return [
        {"id": "webview2", "label": "Microsoft Edge WebView2 (окно программы)", "required": True, "ok": webview is not None,
         "detail": webview or "не найден: установи «WebView2 Runtime» с сайта Microsoft (Evergreen Standalone Installer)"},
        {"id": "vcruntime", "label": "Библиотеки Visual C++", "required": True, "ok": cpp_runtime,
         "detail": "найдены" if cpp_runtime else "не найдены: установи «Visual C++ Redistributable 2015–2022 (x64)»"},
        {"id": "model", "label": "Жанровая модель CLAP", "required": True, "ok": model.is_file(),
         "detail": "в папке программы" if model.is_file() else "нет файла src\\models\\Xenova\\clap-htsat-unfused: программа распакована не полностью"},
        {"id": "ffmpeg", "label": "FFmpeg (чтение аудио и конвертер)", "required": True, "ok": ffmpeg_ok,
         "detail": "встроен в программу" if ffmpeg_ok else "не найден: переустанови программу"},
        {"id": "waveform", "label": "BBC audiowaveform (волны треков)", "required": False, "ok": waveform is not None,
         "detail": "в папке tools" if waveform else "нет: волны строятся запасным способом, чуть медленнее"},
        {"id": "fingerprint", "label": "Звуковые отпечатки для AcoustID", "required": False, "ok": tool is not None,
         "detail": ("fpcalc" if tool and tool[0] == "fpcalc" else "FFmpeg с chromaprint") if tool
                   else "нужен fpcalc для macOS"},
    ]
    import sys
    if sys.platform == "darwin":
        import WebKit
        return [dict(id="webkit",label="Apple WebKit",required=True,ok=bool(WebKit.WKWebView),detail="macOS")] + components[2:]
    return components
