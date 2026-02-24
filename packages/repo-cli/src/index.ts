import { readFileSync, readdirSync, existsSync } from "node:fs"
import { join, relative } from "node:path"
import pc from "picocolors"

const ROOT = join(import.meta.dirname, "../../..")
const PACKAGES = join(ROOT, "packages")
const APPS = join(ROOT, "apps")

interface PackageJson {
  name?: string
  private?: boolean
  exports?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  main?: string
  module?: string
  types?: string
}

interface Error {
  type: string
  message: string
  file?: string
}

const errors: Error[] = []

const fileCache = new Map<string, boolean>()

function exists(file: string): boolean {
  if (!fileCache.has(file)) {
    fileCache.set(file, existsSync(file))
  }
  return fileCache.get(file)!
}

const POLICY = {
  forbidden: [
    { from: "ui", to: "services" },
    { from: "sdk", to: "app" },
    { from: "runtime", to: "app" },
  ],
}

function logError(type: string, message: string, file?: string) {
  const fileInfo = file ? ` ${relative(ROOT, file)}` : ""
  errors.push({ type, message, file })
}

function getPackages(): { path: string; json: PackageJson; name: string }[] {
  const packages = []

  const scanDir = (baseDir: string) => {
    if (!existsSync(baseDir)) return

    const dirs = readdirSync(baseDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)

    for (const dir of dirs) {
      const pkgPath = join(baseDir, dir, "package.json")
      if (!existsSync(pkgPath)) continue

      try {
        const json = JSON.parse(readFileSync(pkgPath, "utf-8"))
        const name = json.name?.replace("@neocode-ai/", "") ?? dir
        packages.push({ path: join(baseDir, dir), json, name })
      } catch {}
    }
  }

  scanDir(PACKAGES)
  scanDir(APPS)

  const consoleDir = join(APPS, "console")
  if (existsSync(consoleDir)) {
    const consoleDirs = readdirSync(consoleDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)

    for (const dir of consoleDirs) {
      const pkgPath = join(consoleDir, dir, "package.json")
      if (!existsSync(pkgPath)) continue

      try {
        const json = JSON.parse(readFileSync(pkgPath, "utf-8"))
        const name = `console-${dir}`
        packages.push({ path: join(consoleDir, dir), json, name })
      } catch {}
    }
  }

  return packages
}

const LAYERS = {
  core: ["core"],
  sdk: ["sdk"],
  ui: ["ui"],
  identity: ["identity"],
  services: ["console-core", "console-function", "console-mail", "console-resource"],
  function: ["function"],
  script: ["script"],
  plugin: ["plugin-api"],
  app: ["app", "desktop", "web", "enterprise", "console-app"],
  runtime: ["cli", "neocode"],
}

const LAYER_ORDER = ["core", "sdk", "ui", "identity", "services", "function", "script", "plugin", "app", "runtime"]

function getLayer(name: string): string | null {
  for (const [layer, names] of Object.entries(LAYERS)) {
    if (names.includes(name)) return layer
  }
  return null
}

function structuralChecks(packages: { path: string; json: PackageJson; name: string }[]) {
  for (const pkg of packages) {
    const pkgPath = pkg.path
    const srcDir = join(pkgPath, "src")
    if (existsSync(srcDir)) {
      try {
        const files = readdirSync(srcDir)
        for (const file of files) {
          if (file.includes("_") && !file.startsWith(".")) {
            logError("NAMING", `File ${file} should use kebab-case`, join(srcDir, file))
          }
        }
      } catch {}
    }
  }
}

function dependencyChecks(packages: { path: string; json: PackageJson; name: string }[]) {
  const pkgMap = new Map(packages.map((p) => [p.name, p]))

  for (const pkg of packages) {
    const deps = { ...pkg.json.dependencies, ...pkg.json.devDependencies }
    if (!deps) continue

    for (const [depName, depVersion] of Object.entries(deps)) {
      if (!depVersion.startsWith("workspace:")) continue

      const depShortName = depName.replace("@neocode-ai/", "")
      const depPkg = pkgMap.get(depShortName)
      if (!depPkg) continue

      const fromLayer = getLayer(pkg.name)
      const toLayer = getLayer(depShortName)

      if (fromLayer && toLayer) {
        const fromIdx = LAYER_ORDER.indexOf(fromLayer)
        const toIdx = LAYER_ORDER.indexOf(toLayer)

        if (fromIdx <= toIdx && fromLayer !== toLayer) {
          logError(
            "LAYER",
            `${pkg.name} (${fromLayer}) cannot depend on ${depShortName} (${toLayer})`,
            join(pkg.path, "package.json"),
          )
        }
      }
    }
  }
}

function semanticChecks(packages: { path: string; json: PackageJson; name: string }[]) {
  const pkgMap = new Map(packages.map((p) => [p.name, p]))

  for (const pkg of packages) {
    const deps = pkg.json.dependencies ?? {}

    if (pkg.name === "app:cli" || pkg.name === "sdk") {
      if (deps["@neocode-ai/app"]) {
        logError("SEMANTIC", `${pkg.name} cannot import @neocode-ai/app`, join(pkg.path, "package.json"))
      }
    }

    if (pkg.name === "ui" || pkg.name.startsWith("ui-")) {
      if (deps["@neocode-ai/console-core"] || deps["@neocode-ai/console-function"]) {
        logError("SEMANTIC", `UI system cannot import services`, join(pkg.path, "package.json"))
      }
    }

    for (const [depName] of Object.entries(deps)) {
      if (depName.startsWith("@neocode-ai/console-")) {
        if (pkg.name === "app") {
          logError("SEMANTIC", `app cannot import console services directly`, join(pkg.path, "package.json"))
        }
      }
    }
  }
}

function contractChecks(packages: { path: string; json: PackageJson; name: string }[]) {
  for (const pkg of packages) {
    if (pkg.json.private) continue

    if (!pkg.json.exports) {
      logError("CONTRACT", `Missing exports field`, join(pkg.path, "package.json"))
    }

    if (pkg.json.exports) {
      for (const [exp, target] of Object.entries(pkg.json.exports)) {
        if (exp === ".") continue
        if (exp.includes("*")) continue

        const fullPath = join(pkg.path, target.replace("./", "/"))
        if (!exists(fullPath)) {
          logError("CONTRACT", `Export ${exp} points to missing file: ${target}`, join(pkg.path, "package.json"))
        }
      }
    }
  }
}

function detectCycles(packages: { name: string; json: PackageJson }[]) {
  const graph = new Map<string, string[]>()

  for (const pkg of packages) {
    const deps = {
      ...pkg.json.dependencies,
      ...pkg.json.devDependencies,
    }

    graph.set(pkg.name, [])

    for (const dep of Object.keys(deps ?? {})) {
      if (dep.startsWith("@neocode-ai/")) {
        graph.get(pkg.name)!.push(dep.replace("@neocode-ai/", ""))
      }
    }
  }

  const visited = new Set<string>()
  const stack = new Set<string>()

  function visit(node: string) {
    if (stack.has(node)) {
      logError("CYCLE", `Circular dependency detected at ${node}`)
      return
    }
    if (visited.has(node)) return

    visited.add(node)
    stack.add(node)

    for (const dep of graph.get(node) ?? []) {
      visit(dep)
    }

    stack.delete(node)
  }

  for (const node of graph.keys()) {
    visit(node)
  }
}

function enforceBoundaryRules(packages: { path: string; json: PackageJson; name: string }[]) {
  const pkgMap = new Map(packages.map((p) => [p.name, p]))

  for (const pkg of packages) {
    const deps = { ...pkg.json.dependencies, ...pkg.json.devDependencies }
    if (!deps) continue

    const fromLayer = getLayer(pkg.name)
    if (!fromLayer) continue

    for (const depName of Object.keys(deps)) {
      if (!depName.startsWith("@neocode-ai/")) continue

      const depShortName = depName.replace("@neocode-ai/", "")
      const toLayer = getLayer(depShortName)
      if (!toLayer) continue

      for (const rule of POLICY.forbidden) {
        if (fromLayer === rule.from && toLayer === rule.to) {
          logError("BOUNDARY", `${pkg.name} cannot depend on ${depShortName}`, join(pkg.path, "package.json"))
        }
      }
    }
  }
}

function validateTsconfig(pkgPath: string) {
  const tsconfig = join(pkgPath, "tsconfig.json")
  if (!exists(tsconfig)) return

  try {
    const json = JSON.parse(readFileSync(tsconfig, "utf-8"))
    const paths = json.compilerOptions?.paths ?? {}

    for (const [alias, targets] of Object.entries(paths)) {
      for (const target of targets as string[]) {
        const resolved = join(pkgPath, target)
        if (!exists(resolved)) {
          logError("TSCONFIG", `Invalid path alias ${alias} -> ${target}`, tsconfig)
        }
      }
    }
  } catch {}
}

function validateNaming(packages: { name: string; path: string }[]) {
  for (const pkg of packages) {
    if (!pkg.name.match(/^[a-z0-9-]+$/)) {
      logError("NAMING", `Package name must be kebab-case: ${pkg.name}`, join(pkg.path, "package.json"))
    }
  }
}

function detectOrphans(packages: { name: string; json: PackageJson; path: string }[]) {
  const used = new Set<string>()

  for (const pkg of packages) {
    const deps = {
      ...pkg.json.dependencies,
      ...pkg.json.devDependencies,
    }

    for (const dep of Object.keys(deps ?? {})) {
      if (dep.startsWith("@neocode-ai/")) {
        used.add(dep.replace("@neocode-ai/", ""))
      }
    }
  }

  for (const pkg of packages) {
    if (!used.has(pkg.name) && pkg.name !== "app") {
      logError("ORPHAN", `Package ${pkg.name} is not used by any other package`, join(pkg.path, "package.json"))
    }
  }
}

function validateBuild(pkgPath: string) {
  const dist = join(pkgPath, "dist")
  if (!exists(dist)) {
    logError("BUILD", "Missing dist/ output folder", pkgPath)
  }
}

function validateEntryPoints(pkg: { path: string; json: PackageJson; name: string }) {
  if (pkg.json.main) {
    const mainFile = join(pkg.path, pkg.json.main)
    if (!exists(mainFile)) {
      logError("ENTRY", `main field points to missing file`, join(pkg.path, "package.json"))
    }
  }
  if (pkg.json.module) {
    const moduleFile = join(pkg.path, pkg.json.module)
    if (!exists(moduleFile)) {
      logError("ENTRY", `module field points to missing file`, join(pkg.path, "package.json"))
    }
  }
  if (pkg.json.types) {
    const typesFile = join(pkg.path, pkg.json.types)
    if (!exists(typesFile)) {
      logError("ENTRY", `types field points to missing file`, join(pkg.path, "package.json"))
    }
  }
}

function main() {
  const packages = getPackages()

  structuralChecks(packages)
  dependencyChecks(packages)
  semanticChecks(packages)
  contractChecks(packages)

  detectCycles(packages)
  enforceBoundaryRules(packages)

  for (const pkg of packages) {
    validateTsconfig(pkg.path)
    validateEntryPoints(pkg)
  }

  validateNaming(packages)

  detectOrphans(packages)

  const jsonMode = process.argv.includes("--json")
  if (jsonMode) {
    console.log(JSON.stringify(errors, null, 2))
    if (errors.length > 0) process.exit(1)
    return
  }

  if (errors.length > 0) {
    console.log(pc.red(`${errors.length} error(s) found:\n`))
    for (const err of errors) {
      const type = pc.bold(pc.red(`[${err.type}]`))
      const file = err.file ? pc.gray(`(${err.file})`) : ""
      console.log(`${type} ${err.message} ${file}`)
    }
    process.exit(1)
  }

  console.log(pc.green("All checks passed!"))
}

main()
