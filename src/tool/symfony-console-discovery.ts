export type SymfonyEnvironment = "dev" | "test" | "prod";
type DiscoveryResult = { ok: boolean; exitCode: number | null; stdout: string; stderr: string };
type DiscoveryRunner = (args: string[]) => Promise<DiscoveryResult>;

export function hasSymfonyEnvironmentArgument(args: readonly string[]): boolean {
  return args.some(arg => arg === "--env" || arg.startsWith("--env=") || /^-e(?:$|[^-])/.test(arg));
}

export async function discoverSymfonyConsole(
  run: DiscoveryRunner,
  env: SymfonyEnvironment,
  allowStandalone: boolean,
): Promise<{ commands: Set<string>; supportsEnvironment: boolean }> {
  const base = ["bin/console", "list", "--raw", "--no-ansi"];
  let result = await run([...base, `--env=${env}`]);
  let supportsEnvironment = true;
  // Standalone Symfony Console has no FrameworkBundle --env option.
  // Retry discovery only, not execution; never silently discard explicit environments.
  if (!result.ok && result.exitCode === 1 && env === "dev" && allowStandalone &&
      /The ["']--env["'] option does not exist\./.test(result.stderr + "\n" + result.stdout)) {
    result = await run(base);
    supportsEnvironment = false;
  }
  if (!result.ok) throw new Error(`COMMAND_DISCOVERY_FAILED: unable to list Symfony commands (exit ${result.exitCode}).`);
  return {
    commands: new Set(result.stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/, 1)[0]).filter(Boolean)),
    supportsEnvironment,
  };
}
