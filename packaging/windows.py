"""Build the 64-bit, per-user Windows Installer package using WiX Toolset 3.14."""
from pathlib import Path
import os
import struct
import subprocess
import uuid
import xml.etree.ElementTree as ET

TITLE = "穹音 3D 乐器工坊"
ROOT = Path(__file__).resolve().parents[1]
UPGRADE = uuid.UUID("f89a9fb5-91da-48c8-af61-da75ade95c47")


def license_rtf():
    text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    parts = [r"{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Microsoft YaHei;}}\uc1\f0\fs18 "]
    for char in text:
        if char == "\n":
            parts.append(r"\par ")
        elif char in "\\{}":
            parts.append("\\" + char)
        elif ord(char) > 127:
            for code in struct.unpack("<" + "h" * (len(char.encode("utf-16-le")) // 2), char.encode("utf-16-le")):
                parts.append(r"\u%d?" % code)
        else:
            parts.append(char)
    return "".join(parts) + "}"


def windows(work, out, stage, compile_app, smoke):
    wix = Path(os.environ["WIX"]) / "bin"
    if not (wix / "candle.exe").is_file():
        wix = wix.parent
    app = work / "app"
    stage(app / "site")
    compile_app(app / "QuYin.exe", "windows", "amd64")
    smoke(app / "QuYin.exe")
    png = (app / "site/assets/icons/icon-192.png").read_bytes()
    (work / "app.ico").write_bytes(struct.pack("<HHHBBBBHHII", 0,1,1,192,192,0,0,1,32,len(png),22) + png)
    (work / "license.rtf").write_text(license_rtf(), encoding="ascii")

    add = ET.SubElement
    xml = ET.Element("Wix", xmlns="http://schemas.microsoft.com/wix/2006/wi")
    product = add(xml, "Product", Id="*", Name=TITLE, Manufacturer="SherlockYzz", Language="2052",
                  Version="10.0.0", Codepage="936", UpgradeCode=str(UPGRADE))
    add(product, "Package", InstallerVersion="500", Compressed="yes", InstallScope="perUser",
        InstallPrivileges="limited", Platform="x64", SummaryCodepage="936")
    add(product, "MajorUpgrade", DowngradeErrorMessage="已安装更新版本的穹音，请使用现有版本。")
    add(product, "MediaTemplate", EmbedCab="yes", CompressionLevel="medium")
    add(product, "Icon", Id="QuYin.ico", SourceFile="app.ico")
    add(product, "Property", Id="ARPPRODUCTICON", Value="QuYin.ico")
    add(product, "Property", Id="ARPURLINFOABOUT", Value="https://sherlockyzz.github.io/quyin-3d-workshop/")
    add(product, "Property", Id="WIXUI_EXITDIALOGOPTIONALCHECKBOXTEXT", Value="启动穹音 3D 乐器工坊")
    add(product, "Property", Id="WIXUI_EXITDIALOGOPTIONALCHECKBOX", Value="1")
    add(product, "Property", Id="WixShellExecTarget", Value="[#Launcher]")
    add(product, "CustomAction", Id="LaunchWorkshop", BinaryKey="WixCA", DllEntry="WixShellExec",
        Impersonate="yes", Return="ignore")
    add(product, "WixVariable", Id="WixUILicenseRtf", Value="license.rtf")
    ui = add(product,"UI")
    add(ui, "UIRef", Id="WixUI_Minimal")
    add(ui, "Publish", Dialog="ExitDialog", Control="Finish", Event="DoAction",
        Value="LaunchWorkshop", Order="1").text='WIXUI_EXITDIALOGOPTIONALCHECKBOX = 1 AND NOT Installed'
    dirs = add(product, "Directory", Id="TARGETDIR", Name="SourceDir")
    add(dirs, "Directory", Id="DesktopFolder")
    add(dirs, "Directory", Id="ProgramMenuFolder")
    local = add(dirs, "Directory", Id="LocalAppDataFolder")
    install = add(local, "Directory", Id="INSTALLFOLDER", Name="QuYin3D")
    feature = add(product, "Feature", Id="Complete", Title=TITLE, Level="1")

    def fill(parent, directory):
        relative = directory.relative_to(app).as_posix()
        key = uuid.uuid5(UPGRADE, relative)
        name = "C" + key.hex
        component = add(parent, "Component", Id=name, Guid=str(key), Win64="yes")
        add(component,"RegistryValue",Root="HKCU",Key=r"Software\QuYin3D\Installed",Name=name,
            Type="integer",Value="1",KeyPath="yes")
        add(component, "RemoveFolder", Id="R" + key.hex, On="uninstall")
        add(feature, "ComponentRef", Id=name)
        for f in sorted(directory.iterdir()):
            ident = uuid.uuid5(UPGRADE, f.relative_to(app).as_posix()).hex
            if f.is_dir():
                fill(add(parent, "Directory", Id="D" + ident, Name=f.name), f)
                continue
            exe = f == app / "QuYin.exe"
            add(component, "File", Id="Launcher" if exe else "F" + ident, Source=str(f), Name=f.name)
            if exe:
                for dest in ("DesktopFolder", "ProgramMenuFolder"):
                    add(component, "Shortcut", Id=dest+"Link", Directory=dest, Name=TITLE,
                        Description="打开本机工坊，在默认浏览器中演奏", Target="[#Launcher]",
                        WorkingDirectory="INSTALLFOLDER", Icon="QuYin.ico")
    fill(install, app)
    ET.ElementTree(xml).write(work / "app.wxs", encoding="utf-8", xml_declaration=True)
    ext = ["-ext","WixUIExtension","-ext","WixUtilExtension"]
    subprocess.run([wix/"candle.exe","-nologo","-arch","x64",*ext,"app.wxs"],cwd=work,check=True)
    msi = out / "QuYin-3D-Workshop-v10.0-Windows-x64.msi"
    subprocess.run([wix/"light.exe","-nologo","-cultures:zh-CN","-spdb","-sice:ICE91",*ext,
                    "-out",msi,"app.wixobj"],cwd=work,check=True)
    print("Built",msi)
