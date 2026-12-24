'use strict';
// electron-builder afterPack hook (Windows only).
//
// Why this exists: we build the NSIS installer on Linux, where
// electron-builder's normal exe resource editing (rcedit) needs wine.
// signAndEditExecutable is therefore false in package.json, and this hook
// stamps the app icon + version info onto the exe with resedit (pure JS,
// cross-platform) instead. Without it the installed app/shortcuts would
// show the default Electron icon.
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const ResEdit = require('resedit');
  const exeName = `${context.packager.appInfo.productName}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  const iconPath = path.join(context.packager.projectDir, 'assets', 'icon.ico');
  const version = context.packager.appInfo.version.split('.').map((n) => parseInt(n, 10) || 0);
  while (version.length < 4) version.push(0);

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries, 1, 1033, iconFile.icons.map((i) => i.data));
  const versionInfos = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (versionInfos[0]) {
    versionInfos[0].setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        ProductName: 'Cook with Ableton',
        FileDescription: 'Cook with Ableton',
        CompanyName: 'Piyush',
        OriginalFilename: exeName,
        InternalName: 'Cook with Ableton',
      });
    versionInfos[0].setFileVersion(...version.slice(0, 4));
    versionInfos[0].setProductVersion(...version.slice(0, 4));
    versionInfos[0].outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • afterPack: stamped icon + version ${version.join('.')} onto ${exeName} (resedit)`);
};
