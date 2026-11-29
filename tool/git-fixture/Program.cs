using System.Diagnostics;
var argsList = Environment.GetCommandLineArgs().Skip(1).ToArray();
if (argsList.Any(a => a.StartsWith("safe.directory=", StringComparison.OrdinalIgnoreCase) && a.Length > "safe.directory=".Length))
{ Console.Error.WriteLine("FIXTURE_TRUST_GRANT_FORBIDDEN"); return 96; }
int i = 0;
while (i < argsList.Length)
{
    if (argsList[i] == "--no-optional-locks") { i++; continue; }
    if (argsList[i] == "-c" && i + 1 < argsList.Length) { i += 2; continue; }
    break;
}
var rest = argsList.Skip(i).ToArray();
var mode = Path.GetFileNameWithoutExtension(Environment.ProcessPath ?? "").Replace("git-fixture-", "");
var upstream = rest.Length >= 2 && rest[0] == "rev-parse" && rest[1] == "--abbrev-ref";
if (rest.FirstOrDefault() == "push") { Console.Error.WriteLine("FIXTURE_PUSH_FORBIDDEN"); return 99; }
if (mode == "status" && rest.FirstOrDefault() == "status") { Console.Error.WriteLine("status inspection denied"); return 37; }
if (mode == "missing-upstream" && upstream) { Console.Error.WriteLine("fatal: upstream branch 'refs/heads/fix/test' not stored as a remote-tracking branch"); return 128; }
if (mode == "upstream" && upstream) { Console.Error.WriteLine("upstream inspection failed"); return 38; }
if (mode == "ownership") { Console.Error.WriteLine("fatal: detected dubious ownership in repository"); return 128; }
var git = Environment.GetEnvironmentVariable("GIT_EXECUTABLE");
if (string.IsNullOrWhiteSpace(git) || !Path.IsPathFullyQualified(git)) { Console.Error.WriteLine("Missing absolute GIT_EXECUTABLE"); return 125; }
var start = new ProcessStartInfo(git) { UseShellExecute = false };
start.ArgumentList.Add("-c"); start.ArgumentList.Add("safe.directory=");
foreach (var arg in argsList) start.ArgumentList.Add(arg);
using var child = Process.Start(start) ?? throw new InvalidOperationException("Git process did not start");
await child.WaitForExitAsync();
return child.ExitCode;
