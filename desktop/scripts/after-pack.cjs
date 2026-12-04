/*
 * electron-builder afterPack hook: puts the bundled RPG Tools server (desktop/app-server, made by
 * prepare-server.mjs) into the packaged app's resources folder. electron-builder's own extraResources copy leaves
 * out every node_modules folder, which the server needs, so this copies it whole instead.
 */
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const source = path.join(__dirname, "..", "app-server");
  if (!fs.existsSync(path.join(source, "server.js"))) throw Error("desktop/app-server is missing. Run desktop/scripts/prepare-server.mjs first.");
  const resources = context.electronPlatformName === "darwin"
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : path.join(context.appOutDir, "resources");
  const dest = path.join(resources, "app-server");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(source, dest, { recursive: true, verbatimSymlinks: true });
};
