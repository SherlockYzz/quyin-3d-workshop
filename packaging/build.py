"""Build the self-contained browser edition on Windows or macOS, without private files."""
from pathlib import Path
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "packaging"
TITLE = "穹音 3D 乐器工坊"
VERSION = "10.0"
BASENAME = "QuYin-3D-Workshop-v" + VERSION
SITE = "http://127.0.0.1:19010/"


def run(*args, **kwargs):
    subprocess.run(list(map(str, args)), check=True, **kwargs)


def stage(site):
    site.mkdir(parents=True)
    paths = subprocess.check_output(["git", "ls-files", "-z", "--", "assets", "js", "css", "workers", "vendor",
                                     "sw.js", "index.html", "manifest.webmanifest", "LICENSE"], cwd=ROOT)
    for name in paths.decode().split("\0"):
        if not name:
            continue
        target = site / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, target)
    assert len(list(site.rglob("*.mp3"))) == 264 and len(list(site.rglob("*.mid"))) == 21
    assert len(list(site.rglob("*.glb"))) == 14
    page = site / "index.html"
    html = page.read_text(encoding="utf-8")
    assert "V" + VERSION in html
    page.write_text(html.replace("</head>", '<script defer src="./desktop.js"></script>\n</head>'), encoding="utf-8")
    shutil.copyfile(PACK / "desktop.js", site / "desktop.js")
    goroot = Path(subprocess.check_output(["go", "env", "GOROOT"], text=True).strip())
    shutil.copyfile(goroot / "LICENSE", site / "Go-LICENSE.txt")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    (site / "Credits.md").write_text(readme[readme.index("## 七、"):], encoding="utf-8")
    (site / "使用说明.txt").write_text(
        f"{TITLE} V{VERSION}\n打开应用后，工坊会在默认浏览器运行。演奏、内置曲库和浏览器识谱模型已打包。\n"
        "如浏览器没有自动打开，可访问 " + SITE + " 。关闭所有工坊页面后本地服务会自动退出。\n"
        "曲库存放在所用浏览器中。更换浏览器或从在线版迁移时，请从工作台的曲库导出并恢复 .quyin 文件。\n"
        "请参阅 LICENSE、Credits.md 和 vendor 目录中的第三方声明。\n", encoding="utf-8-sig")


def compile_app(target, platform, arch):
    opts = "-s -w" + (" -H=windowsgui" if platform == "windows" else "")
    run("go", "build", "-trimpath", "-buildvcs=false", "-ldflags", opts, "-o", target,
        "launcher.go", "platform_" + platform + ".go", cwd=PACK,
        env=dict(os.environ, GOOS=platform, GOARCH=arch, CGO_ENABLED="0"))


def smoke(exe):
    # Do not accept an already running installation as proof that this package works.
    p = subprocess.Popen([str(exe), "--serve"])
    try:
        for _ in range(100):
            assert p.poll() is None, "Desktop port 19010 is in use or the launcher failed"
            try:
                with urllib.request.urlopen(SITE + "api/desktop/ping", timeout=1) as r:
                    assert r.read() == b"QuYin-workshop-desktop-v10"
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("Launcher failed to start")
        def get(url):
            with urllib.request.urlopen(SITE + url, timeout=10) as r:
                return r.read()
        assert b"desktop.js" in get("") and b"V10.0" in get("")
        assert get("js/app.js") and get("desktop.js") and get("js/ui/workbench.js")
        assert json.loads(get("api/transcribe/capabilities"))["available"] is False
        assert get("assets/samples/drums/rr/38.mp3")
        assert get("vendor/basic-pitch/nmp.onnx")
        assert p.poll() is None
        print("Verified packaged app, launcher, samples and AI model")
    finally:
        if p.poll() is None:
            p.terminate()
        p.wait(timeout=10)


def mac(work, out):
    image = work / "volume"
    contents = image / (TITLE + ".app") / "Contents"
    resources = contents / "Resources"
    binary = contents / "MacOS" / "QuYin"
    binary.parent.mkdir(parents=True)
    stage(resources / "site")
    icons = work / "app.iconset"
    icons.mkdir()
    for n in (16, 32, 128, 256, 512):
        for scale in (1,2):
            run("sips", "-z", n*scale, n*scale, ROOT / "assets/icons/icon-512.png", "--out",
                icons / (f"icon_{n}x{n}" + ("@2x" if scale == 2 else "") + ".png"))
    run("iconutil", "-c", "icns", icons, "-o", resources / "AppIcon.icns")
    info = dict(CFBundleName=TITLE, CFBundleDisplayName=TITLE, CFBundleIdentifier="io.github.sherlockyzz.quyin",
                CFBundleExecutable="QuYin", CFBundleIconFile="AppIcon", CFBundlePackageType="APPL",
                CFBundleVersion="10.0.0", CFBundleShortVersionString=VERSION, LSUIElement=True,
                LSMinimumSystemVersion="13.0", CFBundleDevelopmentRegion="zh_CN")
    (contents / "Info.plist").write_bytes(plistlib.dumps(info))
    for arch in ("arm64","amd64"):
        compile_app(work / arch,"darwin",arch)
    run("lipo", "-create", work / "arm64", work / "amd64", "-output", binary)
    run("lipo",binary,"-verify_arch","arm64","x86_64")
    run("xcrun","vtool","-show-build",binary)
    run("codesign", "--force", "--sign", "-", "--timestamp=none", contents.parent)
    run("codesign", "--verify", "--deep", "--strict", contents.parent)
    (image / "Applications").symlink_to("/Applications")
    (image / "安装说明.txt").write_text(
        "将「穹音 3D 乐器工坊」拖到 Applications（应用程序）文件夹，然后弹出此磁盘映像。\n"
        "在「应用程序」中打开穹音，默认浏览器会自动进入工坊，无需另装 Python。\n"
        "此发行包未获 Apple 公证。如系统阻止打开，请使用在线版，无需更改安全设置。\n"
        "https://sherlockyzz.github.io/quyin-3d-workshop/\n",encoding="utf-8")
    dmg = out / (BASENAME + "-macOS-Universal.dmg")
    run("hdiutil","create","-volname",TITLE,"-srcfolder",image,"-fs","HFS+","-format","UDZO",dmg)
    run("hdiutil","verify",dmg)
    mount = work / "mount"
    run("hdiutil","attach",dmg,"-readonly","-nobrowse","-mountpoint",mount)
    try:
        installed = work / "Applications" / contents.parent.name
        installed.parent.mkdir()
        assert os.readlink(mount / "Applications")=="/Applications"
        run("ditto",mount / installed.name,installed)
        run("codesign","--verify","--deep","--strict",installed)
        smoke(installed / "Contents/MacOS/QuYin")
    finally:
        run("hdiutil","detach",mount)


if __name__ == "__main__":
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="quyin-package-") as path:
        if sys.platform == "darwin":
            mac(Path(path),out)
        elif sys.platform == "win32":
            from windows import windows
            windows(Path(path),out,stage,compile_app,smoke)
        else:
            sys.exit("Use Windows or macOS")
