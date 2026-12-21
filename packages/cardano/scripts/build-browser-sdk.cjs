/* Build a real software-only SDK facade from public ESM package exports. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createRequire } = require("module");
const esbuild = require("esbuild");
const root = path.resolve(__dirname, "..");
const repo = path.resolve(root, "../..");
const out = path.join(root, "build");
const sodium = [];
const rel = (p) => path.relative(repo, p).split(path.sep).join("/");
const hash = (p) =>
  crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const sodiumPlugin = {
  name: "installed-sodium-public-require-export",
  setup(build) {
    build.onResolve({ filter: /^libsodium-wrappers(?:-sumo)?$/ }, (args) => {
      const scopedRequire = createRequire(
        args.importer || path.join(root, "package.json")
      );
      const resolved = scopedRequire.resolve(args.path);
      let dir = path.dirname(resolved),
        metadata;
      while (dir !== path.dirname(dir)) {
        const file = path.join(dir, "package.json");
        if (fs.existsSync(file)) {
          const candidate = JSON.parse(fs.readFileSync(file));
          if (candidate.name === args.path) {
            metadata = candidate;
            break;
          }
        }
        dir = path.dirname(dir);
      }
      if (!metadata)
        throw new Error("Cannot identify importer-scoped Sodium package");
      sodium.push({
        importer: rel(args.importer),
        package: args.path,
        version: metadata.version,
        resolved: rel(resolved),
        condition: "official public require export",
      });
      return { path: resolved };
    });
  },
};
const facadeBoundary = {
  name: "authored-browser-facade-chunk",
  setup(build) {
    build.onResolve({ filter: /^\.\/sdk-software-facade$/ }, () => ({
      path: "./sdk-software-facade.mjs",
      external: true,
    }));
  },
};
// Resolve builtins to installed public browser polyfills before bundling so
// CommonJS callable exports (notably stream) retain their original shape and
// no unsupported dynamic require survives into the ESM software artifact.
const platformImports = {
  name: "real-browser-platform-polyfills",
  setup(build) {
    const packages = {
      buffer: "buffer/",
      crypto: "crypto-browserify",
      stream: "stream-browserify",
    };
    build.onResolve({ filter: /^(buffer|crypto|stream)$/ }, (args) => ({
      path: require.resolve(packages[args.path]),
    }));
  },
};
const excludedHardware = [
  "@cardano-sdk/hardware-ledger",
  "@cardano-sdk/hardware-trezor",
];
const emurgoNode = "@emurgo/cardano-message-signing-nodejs";
const forbidden =
  /(?:hardware-ledger|hardware-trezor|node-hid|bindings|hw-transport-node|^node:|^(?:fs|path|os|worker_threads|child_process|net|tls)$)/;
function audit(meta, allowed) {
  for (const [file, output] of Object.entries(meta.outputs)) {
    for (const edge of output.imports) {
      if (
        forbidden.test(edge.path) ||
        (edge.external && !allowed.includes(edge.path))
      )
        throw new Error(
          `Unsupported browser residual import ${edge.path} in ${file}`
        );
    }
    for (const [input, info] of Object.entries(output.inputs)) {
      if (
        info.bytesInOutput > 0 &&
        /hardware-(?:ledger|trezor)|node-hid|(?:^|\/)bindings\/|hw-transport-node/.test(
          input
        )
      )
        throw new Error(
          `Hardware implementation survived software DCE: ${input}`
        );
    }
  }
}
fs.mkdirSync(out, { recursive: true });
const common = {
  absWorkingDir: repo,
  bundle: true,
  platform: "browser",
  define: { global: "globalThis" },
  format: "esm",
  target: "es2020",
  treeShaking: true,
  legalComments: "inline",
  metafile: true,
  external: [emurgoNode, ...excludedHardware],
  mainFields: ["browser", "module", "main"],
};
async function main() {
  const facade = await esbuild.build({
    ...common,
    plugins: [sodiumPlugin, platformImports],
    entryPoints: [path.join(root, "src/sdk-software-facade.ts")],
    outfile: path.join(out, "sdk-software-facade.mjs"),
  });
  audit(facade.metafile, [emurgoNode]);
  const loader = await esbuild.build({
    ...common,
    plugins: [sodiumPlugin, platformImports, facadeBoundary],
    entryPoints: [path.join(root, "src/sdk-browser-loader.ts")],
    outfile: path.join(out, "sdk-browser-loader.mjs"),
  });
  audit(loader.metafile, ["./sdk-software-facade.mjs", emurgoNode]);
  // esbuild retains only legal comments; webpack's magic-comment parser rejects
  // the leading !. Restore this authored hint after emission, before hashing.
  const loaderFile = path.join(out, "sdk-browser-loader.mjs");
  const loaderSource = fs.readFileSync(loaderFile, "utf8");
  const eagerHint = '/*! webpackMode: "eager" */';
  if (loaderSource.split(eagerHint).length !== 2)
    throw new Error("Missing unique MV3 eager SDK hint");
  fs.writeFileSync(
    loaderFile,
    loaderSource.replace(eagerHint, '/* webpackMode: "eager" */')
  );

  const inputs = [
    ...new Set([
      ...Object.keys(facade.metafile.inputs),
      ...Object.keys(loader.metafile.inputs),
    ]),
  ].sort();
  const outputs = [
    ...Object.keys(facade.metafile.outputs),
    ...Object.keys(loader.metafile.outputs),
  ];
  const manifest = {
    format: 1,
    sodium,
    forbiddenResidualImports: [],
    inputs: Object.fromEntries(
      inputs.map((p) => [
        p,
        p.startsWith("(disabled):")
          ? {
              vendorBrowserCondition:
                "disabled by installed package browser mapping",
            }
          : hash(path.resolve(repo, p)),
      ])
    ),
    outputs: Object.fromEntries(
      outputs.map((p) => [
        p,
        p.startsWith("(disabled):")
          ? {
              vendorBrowserCondition:
                "disabled by installed package browser mapping",
            }
          : hash(path.resolve(repo, p)),
      ])
    ),
    facade: facade.metafile,
    loader: loader.metafile,
  };
  fs.writeFileSync(
    path.join(out, "sdk-browser-manifest.json"),
    JSON.stringify(manifest, null, 2)
  );
  console.log("Built audited real browser SDK facade and async loader");
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
