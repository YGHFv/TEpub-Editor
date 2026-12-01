import fs from "node:fs";
const root = new URL("../", import.meta.url);
const pkg = JSON.parse(fs.readFileSync(new URL("package.json", root), "utf8"));
const cargo = fs.readFileSync(new URL("src-tauri/Cargo.toml", root), "utf8");
const lock = fs.readFileSync(new URL("src-tauri/Cargo.lock", root), "utf8");
const packages = [
  ...lock.matchAll(/\[\[package\]\]\s+name = "([^"]+)"\s+version = "([^"]+)"/g),
];
const rustVersion = (name) => packages.find((entry) => entry[1] === name)?.[2];
const minor = (version) => version?.match(/\d+\.\d+/)?.[0];
const errors = [];

for (const [npmName, rustName] of [
  ["@tauri-apps/api", "tauri"],
  ["@tauri-apps/cli", "tauri"],
  ["@tauri-apps/plugin-dialog", "tauri-plugin-dialog"],
  ["@tauri-apps/plugin-fs", "tauri-plugin-fs"],
  ["@tauri-apps/plugin-opener", "tauri-plugin-opener"],
]) {
  const installed = JSON.parse(
    fs.readFileSync(
      new URL(`node_modules/${npmName}/package.json`, root),
      "utf8",
    ),
  ).version;
  const rust = rustVersion(rustName);
  if (minor(installed) !== minor(rust)) {
    errors.push(`${npmName} ${installed} != ${rustName} ${rust} (major/minor)`);
  } else {
    console.log(`${npmName} ${installed} ↔ ${rustName} ${rust}`);
  }
}

// Keep future package-manager updates in the same minor release family.
const rustRange = cargo.match(
  /^tauri\s*=\s*\{\s*version\s*=\s*"([^"]+)"/m,
)?.[1];
for (const range of [
  pkg.dependencies["@tauri-apps/api"],
  pkg.devDependencies["@tauri-apps/cli"],
  rustRange,
]) {
  if (!range?.startsWith("~") || minor(range) !== minor(rustVersion("tauri"))) {
    errors.push(
      `Core Tauri dependency must use the locked ~${minor(rustVersion("tauri"))}.x family; got ${range}`,
    );
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
