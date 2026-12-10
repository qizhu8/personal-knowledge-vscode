const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

async function run() {
  const directory = process.env.PKM_BROWSER_DEVELOPMENT_DIRECTORY;
  const nonce = process.env.PKM_BROWSER_DEVELOPMENT_NONCE;
  if (!directory || !nonce || !/^[a-f0-9]{64}$/.test(nonce))
    throw new Error("Launch this host through npm run dev:browser.");
  const extension = vscode.extensions.getExtension("uone.personal-knowledge");
  if (!extension) throw new Error("The PKM source extension was not discovered.");
  await extension.activate();
  const actual = require(path.join(extension.extensionPath, "dist/knowledge/filestore")).getStorePath();
  if (fs.realpathSync(actual) !== fs.realpathSync(path.join(directory, "knowledge")))
    throw new Error("The development host did not select its isolated knowledge root.");
  const command = input => vscode.commands.executeCommand("_personalKnowledge.browserDevelopment", { ...input, nonce });
  const connection = await command({ action: "start" });
  const write = (name, value) => {
    const target = path.join(directory, name);
    fs.writeFileSync(target + ".tmp", JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(target + ".tmp", target);
  };
  write("connection.json", { ...connection, pid: process.pid, extensionPath: extension.extensionPath });
  if (process.env.PKM_BROWSER_DEVELOPMENT_OPEN === "1") {
    await vscode.env.clipboard.writeText(connection.token);
    await vscode.env.openExternal(vscode.Uri.parse(connection.origin + "/pkm/"));
  }
  await new Promise((resolve, reject) => {
    let handling = false;
    const timer = setInterval(async () => {
      if (handling || !fs.existsSync(path.join(directory, "request.json"))) return;
      handling = true;
      try {
        const request = JSON.parse(fs.readFileSync(path.join(directory, "request.json"), "utf8"));
        fs.unlinkSync(path.join(directory, "request.json"));
        if (typeof request.id !== "string" || !/^[a-f0-9-]{36}$/.test(request.id) || request.nonce !== nonce)
          throw new Error("Invalid private development control request.");
        try {
          const result = await command(request);
          write("response.json", { id: request.id, result });
          if (result?.stopped) { clearInterval(timer); resolve(); }
        } catch (error) {
          write("response.json", { id: request.id, error: error instanceof Error ? error.message : String(error) });
        }
      } catch (error) { clearInterval(timer); reject(error); }
      finally { handling = false; }
    }, 100);
  });
}

module.exports = { run };
